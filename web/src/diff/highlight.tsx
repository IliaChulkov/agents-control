import { Fragment, useEffect, useState, type ReactNode } from 'react';
import type { DiffLine } from '../../../shared/types.ts';
import type { Seg } from './wordDiff.ts';

export const HIGHLIGHT_MAX_LINES = 3000;

export interface Tok {
  t: string;
  c: string | null;
}

export type Highlighter = (lang: string, code: string) => Tok[][] | null;

const EXT: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  jsonc: 'json',
  css: 'css',
  scss: 'css',
  less: 'css',
  html: 'xml',
  htm: 'xml',
  xml: 'xml',
  svg: 'xml',
  vue: 'xml',
  md: 'markdown',
  markdown: 'markdown',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  py: 'python',
  kt: 'kotlin',
  kts: 'kotlin',
  java: 'java',
  go: 'go',
  yml: 'yaml',
  yaml: 'yaml',
  sql: 'sql',
};

export function langOf(path: string): string | null {
  const name = path.split('/').pop() ?? '';
  const dot = name.lastIndexOf('.');
  if (dot < 0) return null;
  return EXT[name.slice(dot + 1).toLowerCase()] ?? null;
}

const GROUP: Record<string, string> = {
  keyword: 'kw',
  doctag: 'kw',
  string: 'str',
  regexp: 'str',
  char: 'str',
  comment: 'com',
  quote: 'com',
  number: 'num',
  literal: 'num',
  symbol: 'num',
  bullet: 'num',
  title: 'fn',
  function: 'fn',
  section: 'fn',
  type: 'type',
  class: 'type',
  built_in: 'type',
  attr: 'attr',
  attribute: 'attr',
  property: 'attr',
  variable: 'attr',
  tag: 'tag',
  name: 'tag',
  'selector-tag': 'tag',
  'selector-id': 'tag',
  'selector-class': 'tag',
  'selector-attr': 'tag',
  'selector-pseudo': 'tag',
  meta: 'meta',
  'meta-keyword': 'meta',
  link: 'meta',
};

const ENTITY: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'", '&#39;': "'" };
const unescape = (s: string) => s.replace(/&(?:amp|lt|gt|quot|#x27|#39);/g, (m) => ENTITY[m]);

function groupOf(classes: string): string | null {
  const first = classes.split(/\s+/).find((c) => c.startsWith('hljs-'));
  return first ? (GROUP[first.slice(5)] ?? null) : null;
}

function splitLines(html: string): Tok[][] {
  const lines: Tok[][] = [[]];
  const stack: (string | null)[] = [];
  const current = () => {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i]) return stack[i];
    return null;
  };
  const push = (t: string) => {
    const line = lines[lines.length - 1];
    const c = current();
    const last = line[line.length - 1];
    if (last && last.c === c) last.t += t;
    else line.push({ t, c });
  };
  for (const m of html.matchAll(/<span class="([^"]*)">|<\/span>|[^<]+/g)) {
    if (m[1] != null) stack.push(groupOf(m[1]));
    else if (m[0] === '</span>') stack.pop();
    else {
      const parts = unescape(m[0]).split('\n');
      parts.forEach((p, i) => {
        if (i > 0) lines.push([]);
        if (p) push(p);
      });
    }
  }
  return lines;
}

type HljsCore = typeof import('highlight.js/lib/core').default;

let loading: Promise<Highlighter> | null = null;

export function loadHighlighter(): Promise<Highlighter> {
  loading ??= (async () => {
    const [core, ts, js, json, css, xml, md, sh, py, kt, java, go, yaml, sql] = await Promise.all([
      import('highlight.js/lib/core'),
      import('highlight.js/lib/languages/typescript'),
      import('highlight.js/lib/languages/javascript'),
      import('highlight.js/lib/languages/json'),
      import('highlight.js/lib/languages/css'),
      import('highlight.js/lib/languages/xml'),
      import('highlight.js/lib/languages/markdown'),
      import('highlight.js/lib/languages/bash'),
      import('highlight.js/lib/languages/python'),
      import('highlight.js/lib/languages/kotlin'),
      import('highlight.js/lib/languages/java'),
      import('highlight.js/lib/languages/go'),
      import('highlight.js/lib/languages/yaml'),
      import('highlight.js/lib/languages/sql'),
    ]);
    const hljs: HljsCore = core.default;
    hljs.registerLanguage('typescript', ts.default);
    hljs.registerLanguage('javascript', js.default);
    hljs.registerLanguage('json', json.default);
    hljs.registerLanguage('css', css.default);
    hljs.registerLanguage('xml', xml.default);
    hljs.registerLanguage('markdown', md.default);
    hljs.registerLanguage('bash', sh.default);
    hljs.registerLanguage('python', py.default);
    hljs.registerLanguage('kotlin', kt.default);
    hljs.registerLanguage('java', java.default);
    hljs.registerLanguage('go', go.default);
    hljs.registerLanguage('yaml', yaml.default);
    hljs.registerLanguage('sql', sql.default);
    return (lang, code) => {
      try {
        return splitLines(hljs.highlight(code, { language: lang, ignoreIllegals: true }).value);
      } catch {
        return null;
      }
    };
  })();
  return loading;
}

export function useHighlighter(enabled: boolean): Highlighter | null {
  const [hl, setHl] = useState<Highlighter | null>(null);
  useEffect(() => {
    if (!enabled || hl) return;
    let dead = false;
    loadHighlighter().then(
      (h) => !dead && setHl(() => h),
      () => undefined,
    );
    return () => {
      dead = true;
    };
  }, [enabled, hl]);
  return enabled ? hl : null;
}

export function highlightHunk(hl: Highlighter, lang: string, lines: DiffLine[]): (Tok[] | null)[] {
  const out: (Tok[] | null)[] = new Array(lines.length).fill(null);
  const run = (keep: (l: DiffLine) => boolean) => {
    const idx = lines.map((_, i) => i).filter((i) => keep(lines[i]));
    if (!idx.length) return;
    const res = hl(lang, idx.map((i) => lines[i].text).join('\n'));
    if (!res || res.length !== idx.length) return;
    idx.forEach((i, n) => {
      if (res[n].map((t) => t.t).join('') === lines[i].text) out[i] = res[n];
    });
  };
  run((l) => l.type !== 'add');
  run((l) => l.type !== 'del');
  return out;
}

export function renderCode(text: string, toks: Tok[] | null | undefined, segs: Seg[] | undefined): ReactNode {
  if (!toks && !segs) return text;
  const base: Tok[] = toks ?? [{ t: text, c: null }];
  if (!segs) return base.map((k, i) => (k.c ? <span key={i} className={`hl-${k.c}`}>{k.t}</span> : k.t));
  const pieces: { t: string; c: string | null; w: boolean }[] = [];
  let ti = 0;
  let to = 0;
  for (const s of segs) {
    let left = s.text.length;
    while (left > 0 && ti < base.length) {
      const tok = base[ti];
      const take = Math.min(left, tok.t.length - to);
      pieces.push({ t: tok.t.slice(to, to + take), c: tok.c, w: s.changed });
      to += take;
      left -= take;
      if (to >= tok.t.length) {
        ti++;
        to = 0;
      }
    }
  }
  const out: ReactNode[] = [];
  let i = 0;
  while (i < pieces.length) {
    const w = pieces[i].w;
    const group: ReactNode[] = [];
    const k0 = i;
    while (i < pieces.length && pieces[i].w === w) {
      const p = pieces[i];
      group.push(p.c ? <span key={i} className={`hl-${p.c}`}>{p.t}</span> : p.t);
      i++;
    }
    out.push(w ? <span key={k0} className="dv-w">{group}</span> : <Fragment key={k0}>{group}</Fragment>);
  }
  return out;
}
