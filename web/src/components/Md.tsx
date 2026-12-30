import { t } from '../i18n.ts';
import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { PATH_PLAIN_SOURCE, parsePathRef } from '../../../shared/paths.ts';
import { ContentLink } from './ContentLink.tsx';
import { Icon } from './Icon.tsx';
import { isTouch } from '../viewport.ts';
import { useDarkTheme } from '../theme.ts';

export const OpenPathContext = createContext<((path: string, line: number | null) => void) | null>(null);

const INLINE = new RegExp(
  '(!\\[[^\\]\\n]*\\]\\((?:<[^>\\n]+>|[^)\\s]+)\\)|`[^`\\n]+`|\\*\\*[^*\\n]+\\*\\*|~~[^~\\n]+~~|(?<![\\w*])\\*(?![\\s*])[^*\\n]+?(?<!\\s)\\*(?![\\w*])|\\[[^\\]\\n]+\\]\\((?:https?:\\/\\/|\\/votes\\/)[^)\\s]+\\)|(?:https?:\\/\\/|(?<![\\w/])\\/votes\\/)[^\\s<>()]*[^\\s<>().,;:!?]|' + PATH_PLAIN_SOURCE + ')',
  'g',
);

function PathRef({ text, code }: { text: string; code: boolean }) {
  const open = useContext(OpenPathContext);
  const ref = parsePathRef(text);
  if (!open || !ref) return code ? <code>{text}</code> : <>{text}</>;
  const Tag = code ? 'code' : 'span';
  return (
    <Tag
      className="md-path"
      title={t('⌘+клик: открыть в редакторе')}
      onClick={(e) => {
        if (!e.metaKey && !e.ctrlKey) return;
        e.preventDefault();
        open(ref.path, ref.line);
      }}
    >
      {text}
    </Tag>
  );
}

export function imageSrc(raw: string): string | null {
  let src = raw.startsWith('<') && raw.endsWith('>') ? raw.slice(1, -1) : raw;
  if (src.startsWith('/api/')) return src;
  try {
    src = decodeURIComponent(src);
  } catch {
    return null;
  }
  if (src.startsWith('/') || src.startsWith('~/')) return `/api/local-image?path=${encodeURIComponent(src)}`;
  return null;
}

function inline(line: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const m of line.matchAll(INLINE)) {
    const idx = m.index ?? 0;
    const tok = m[0];
    if (idx > last) out.push(line.slice(last, idx));
    const key = i++;
    if (tok.startsWith('![')) {
      const img = /^!\[([^\]]*)\]\((.+)\)$/.exec(tok);
      const src = img ? imageSrc(img[2]) : null;
      const remote = img && /^https?:\/\//.test(img[2]) ? img[2] : null;
      out.push(
        img && src ? (
          <a key={key} className="md-img" href={src} target="_blank" rel="noopener noreferrer">
            <img src={src} alt={img[1]} title={img[1] || undefined} loading="lazy" />
          </a>
        ) : remote ? (
          <ContentLink key={key} href={remote}>
            {img?.[1] || remote}
          </ContentLink>
        ) : (
          tok
        ),
      );
    } else if (tok.startsWith('`')) {
      out.push(<PathRef key={key} text={tok.slice(1, -1)} code />);
    } else if (tok.startsWith('**')) {
      out.push(<mark key={key} className="md-mark">{inline(tok.slice(2, -2))}</mark>);
    } else if (tok.startsWith('~~')) {
      out.push(<s key={key}>{inline(tok.slice(2, -2))}</s>);
    } else if (tok.startsWith('*')) {
      out.push(<i key={key}>{inline(tok.slice(1, -1))}</i>);
    } else if (tok.startsWith('[')) {
      const link = /^\[([^\]]+)\]\((.+)\)$/.exec(tok);
      out.push(link ? <ContentLink key={key} href={link[2]}>{link[1]}</ContentLink> : tok);
    } else if (/^https?:\/\//.test(tok) || tok.startsWith('/votes/')) {
      out.push(<ContentLink key={key} href={tok}>{tok}</ContentLink>);
    } else {
      out.push(<PathRef key={key} text={tok} code={false} />);
    }
    last = idx + tok.length;
  }
  if (last < line.length) out.push(line.slice(last));
  return out;
}

export function CopyButton({ text, className }: { text: string; className?: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const t = window.setTimeout(() => setDone(false), 1500);
    return () => window.clearTimeout(t);
  }, [done]);
  return (
    <button
      type="button"
      className={['md-copy', className, done ? 'is-done' : ''].filter(Boolean).join(' ')}
      title={done ? t('Скопировано') : t('Скопировать')}
      aria-label={t('Скопировать')}
      onClick={() => {
        navigator.clipboard?.writeText(text).then(
          () => setDone(true),
          () => undefined,
        );
      }}
    >
      <Icon name={done ? 'check' : 'copy'} />
    </button>
  );
}

function Code({ code, children }: { code: string; children: ReactNode }) {
  return (
    <div className="md-code">
      {children}
      <CopyButton text={code} />
    </div>
  );
}

function Diff({ code }: { code: string }) {
  return (
    <pre className="md-diff">
      <code>
        {code.split('\n').map((line, i) => {
          const cls = line.startsWith('@@') ? 'd-hunk' : line.startsWith('+') && !line.startsWith('+++') ? 'd-add' : line.startsWith('-') && !line.startsWith('---') ? 'd-del' : undefined;
          return (
            <span key={i} className={cls ? `d-line ${cls}` : 'd-line'}>
              {line || ' '}
            </span>
          );
        })}
      </code>
    </pre>
  );
}

function svgUrl(src: string): string {
  const el = new DOMParser().parseFromString(src, 'text/html').body.querySelector('svg');
  const maxWidth = el?.getAttribute('width') === '100%' ? /max-width:\s*([\d.]+)px/.exec(el.getAttribute('style') ?? '')?.[1] : undefined;
  if (el && maxWidth) el.setAttribute('width', maxWidth);
  const svg = el ? new XMLSerializer().serializeToString(el) : src;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function Figure({ svg, className }: { svg: string; className?: string }) {
  const url = useMemo(() => svgUrl(svg), [svg]);
  const open = () => {
    const w = window.open('', '_blank');
    if (!w) return;
    const img = w.document.createElement('img');
    img.src = url;
    img.style.maxWidth = '100%';
    w.document.title = t('Схема');
    w.document.body.append(img);
  };
  return (
    <a
      className={className ? `md-img md-figure ${className}` : 'md-img md-figure'}
      href={url}
      onClick={(e) => {
        e.preventDefault();
        open();
      }}
    >
      <img src={url} alt="" />
    </a>
  );
}

function Svg({ code }: { code: string }) {
  const src = code.trim();
  if (!/^<svg[\s>]/i.test(src)) {
    return (
      <pre>
        <code>{code}</code>
      </pre>
    );
  }
  return <Figure svg={src} />;
}

type MermaidApi = typeof import('mermaid').default;
let mermaidReady: Promise<MermaidApi> | null = null;
let mermaidTheme: string | null = null;

async function loadMermaid(dark: boolean): Promise<MermaidApi> {
  mermaidReady ??= import('mermaid').then((m) => m.default);
  const mermaid = await mermaidReady;
  const theme = dark ? 'dark' : 'default';
  if (theme !== mermaidTheme) {
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme, fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif' });
    mermaidTheme = theme;
  }
  return mermaid;
}

let mermaidQueue: Promise<unknown> = Promise.resolve();

function Mermaid({ code }: { code: string }) {
  const id = `mmd-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const dark = useDarkTheme();
  useEffect(() => {
    let live = true;
    const job = mermaidQueue.then(async () => {
      const mermaid = await loadMermaid(dark);
      if (!(await mermaid.parse(code, { suppressErrors: true }))) throw new Error('bad diagram');
      return (await mermaid.render(id, code)).svg;
    });
    mermaidQueue = job.catch(() => undefined);
    job.then(
      (out) => {
        if (!live) return;
        setSvg(out);
        setFailed(false);
      },
      () => {
        if (!live) return;
        setSvg(null);
        setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [code, id, dark]);
  if (svg) return <Figure svg={svg} className="md-mermaid" />;
  return (
    <pre className={failed ? 'md-mermaid-src is-err' : 'md-mermaid-src'} title={failed ? t('Схема не разобралась, показан исходник') : undefined}>
      <code>{code}</code>
    </pre>
  );
}

function Block({ lang, code, quotable }: { lang: string; code: string; quotable: boolean }) {
  if (lang === 'mermaid') return <Mermaid code={code} />;
  if (lang === 'svg') return <Svg code={code} />;
  if (lang === 'diff' || lang === 'patch')
    return (
      <Code code={code}>
        <Diff code={code} />
      </Code>
    );
  return (
    <Code code={code}>
      <pre>
        <code>{quotable ? code.split('\n').map((line, i) => <span className="md-line" key={i}>{line || ' '}</span>) : code}</code>
      </pre>
    </Code>
  );
}

const FENCE = /^[ \t]*```([^\n`]*)\n([\s\S]*?)(?:\n[ \t]*```[ \t]*$|(?![\s\S]))/gm;
const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const LIST = /^(\s*)([-*+•]|\d{1,3}[.)])\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function cells(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let code = false;
  const body = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '\\' && body[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (ch === '`') {
      code = !code;
      cur += ch;
    } else if (ch === '|' && !code) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function isTable(lines: string[], i: number): boolean {
  return lines[i].includes('|') && i + 1 < lines.length && lines[i + 1].includes('|') && TABLE_SEP.test(lines[i + 1]);
}

function startsBlock(lines: string[], i: number): boolean {
  const line = lines[i];
  return HEADING.test(line) || RULE.test(line) || LIST.test(line) || QUOTE.test(line) || isTable(lines, i);
}

type Item = { level: number; marker: string; text: string };

function inlineLines(text: string, quotable: boolean) {
  if (!quotable) return inline(text);
  return text.split('\n').map((line, i) => <span className="md-line" key={i}>{inline(line)}</span>);
}

function List({ items, quotable }: { items: Item[]; quotable: boolean }) {
  return (
    <div className="md-list">
      {items.map((it, n) => (
        <div key={n} className="md-li" style={it.level ? { paddingLeft: it.level * 18 } : undefined}>
          <span className="md-bullet">{it.marker}</span>
          <div className="md-li-body">{inlineLines(it.text, quotable)}</div>
        </div>
      ))}
    </div>
  );
}

function blocks(text: string, quotable: boolean): ReactNode[] {
  const lines = text.split('\n');
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const key = out.length;
    if (!line.trim()) {
      i++;
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      out.push(
        <div key={key} className={`md-h md-h${Math.min(h[1].length, 4)}`}>
          {inline(h[2])}
        </div>,
      );
      i++;
      continue;
    }
    if (RULE.test(line)) {
      out.push(<hr key={key} className="md-hr" />);
      i++;
      continue;
    }
    if (isTable(lines, i)) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      out.push(
        <div key={key} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                {head.map((c, n) => (
                  <th key={n}>{inline(c)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, rn) => (
                <tr key={rn}>
                  {head.map((_, n) => (
                    <td key={n}>{inline(r[n] ?? '')}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) inner.push(QUOTE.exec(lines[i++])![1]);
      out.push(
        <blockquote key={key} className="md-quote">
          {blocks(inner.join('\n'), quotable)}
        </blockquote>,
      );
      continue;
    }
    if (LIST.test(line)) {
      const items: Item[] = [];
      const indents: number[] = [];
      while (i < lines.length) {
        const m = LIST.exec(lines[i]);
        if (m) {
          const indent = m[1].replace(/\t/g, '    ').length;
          while (indents.length && indents[indents.length - 1] > indent) indents.pop();
          if (!indents.length || indents[indents.length - 1] < indent) indents.push(indent);
          const ordered = /\d/.test(m[2]);
          items.push({ level: indents.length - 1, marker: ordered ? m[2].replace(')', '.') : '•', text: m[3] });
          i++;
        } else if (lines[i].trim() && /^\s+/.test(lines[i]) && items.length) {
          items[items.length - 1].text += `\n${lines[i].trim()}`;
          i++;
        } else break;
      }
      out.push(<List key={key} items={items} quotable={quotable} />);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && (para.length === 0 || !startsBlock(lines, i))) para.push(lines[i++]);
    out.push(
      <p key={key} className="md-p">
        {inlineLines(para.join('\n'), quotable)}
      </p>,
    );
  }
  return out;
}

const QUOTE_ROWS = '.md-line, .md-h, .md-table tr, .d-line';

function quoteText(row: HTMLElement) {
  const line = row instanceof HTMLTableRowElement ? Array.from(row.cells, (cell) => cell.textContent).join(' | ') : row.textContent;
  return line.trimEnd();
}

function Quotable({ children, className, onQuote }: { children: ReactNode; className: string; onQuote: (line: string) => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const [active, setActive] = useState<{ row: HTMLElement; offset: number } | null>(null);

  useLayoutEffect(() => {
    const el = button.current;
    if (!active || !el?.parentElement) return;
    const { row, offset } = active;
    row.classList.add('is-quoting');
    el.style.top = `${row.getBoundingClientRect().top - el.parentElement.getBoundingClientRect().top + offset}px`;
    if (el.matches(':focus-visible')) el.scrollIntoView({ block: 'nearest' });
    return () => row.classList.remove('is-quoting');
  }, [active]);

  const locate = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    if (target.closest('button') || button.current?.matches(':focus-visible')) return;
    if (event.buttons || window.getSelection()?.type === 'Range') {
      if (active) setActive(null);
      return;
    }
    const touch = isTouch();
    if (touch && (event.type !== 'click' || target.closest('a'))) return;
    const row = target.closest<HTMLElement>(QUOTE_ROWS)
      ?? target.closest('.md-bullet')?.nextElementSibling?.querySelector<HTMLElement>('.md-line');
    if (!row || !button.current?.offsetParent) return;
    if (touch && active?.row === row) return setActive(null);
    const rect = row.getBoundingClientRect();
    const offset = rect.height > 40 ? Math.max(10, Math.min(event.clientY - rect.top, rect.height - 10)) : rect.height / 2;
    if (active?.row === row && Math.abs(active.offset - offset) < 10) return;
    setActive(row.textContent.trim() ? { row, offset } : null);
  };

  const selectRow = (step: number) => {
    const container = button.current?.parentElement;
    if (!container) return;
    const rows = Array.from(container.querySelectorAll<HTMLElement>(QUOTE_ROWS)).filter((row) => row.textContent.trim());
    const index = active ? rows.indexOf(active.row) : -1;
    const row = rows[Math.max(0, Math.min(index + step, rows.length - 1))];
    if (row) setActive({ row, offset: Math.min(row.getBoundingClientRect().height / 2, 12) });
  };

  return (
    <div
      className={`${className} md-quotable`}
      onMouseOver={locate}
      onMouseMove={locate}
      onClick={locate}
      onMouseLeave={() => {
        if (!button.current?.matches(':focus-visible') && !isTouch()) setActive(null);
      }}
    >
      {children}
      <button
        ref={button}
        type="button"
        className={active ? 'md-cite is-active' : 'md-cite'}
        title={t('Цитировать строку')}
        aria-label={t('Цитировать строку')}
        aria-description={active ? t('↑↓ выбрать строку, Enter процитировать. {line}', { line: quoteText(active.row) }) : undefined}
        aria-keyshortcuts="ArrowUp ArrowDown"
        data-testid="quote-line"
        onFocus={() => {
          if (!active) selectRow(1);
        }}
        onBlur={() => setActive(null)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
          event.preventDefault();
          event.stopPropagation();
          selectRow(event.key === 'ArrowDown' ? 1 : -1);
        }}
        onClick={() => {
          if (!active?.row.isConnected) return;
          onQuote(quoteText(active.row));
          setActive(null);
        }}
      >
        <Icon name="quote" />
      </button>
    </div>
  );
}

export function Md({ text, className, onQuote }: { text: string; className?: string; onQuote?: (line: string) => void }) {
  const nodes: ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const m of text.matchAll(FENCE)) {
    const idx = m.index ?? 0;
    const before = text.slice(last, idx);
    if (before.trim()) nodes.push(<div key={i++}>{blocks(before, !!onQuote)}</div>);
    const lang = m[1].trim().split(/\s+/)[0].toLowerCase();
    nodes.push(<Block key={i++} lang={lang} code={m[2]} quotable={!!onQuote} />);
    last = idx + m[0].length;
  }
  const tail = text.slice(last);
  if (tail.trim()) nodes.push(<div key={i++}>{blocks(tail, !!onQuote)}</div>);
  const cls = className ? `md ${className}` : 'md';
  return onQuote ? <Quotable className={cls} onQuote={onQuote}>{nodes}</Quotable> : <div className={cls}>{nodes}</div>;
}
