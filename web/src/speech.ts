import type { AgentQuestion } from '../../shared/types.ts';

export function spokenQuestion(q: AgentQuestion) {
  return [q.question, ...q.options.map((o, i) => [i + 1, o.label, o.description].filter(Boolean).join('. '))].join('\n');
}

function linkLabels(line: string): string {
  const link = /(!?)\[([^\]\n]*)\]\(/g;
  let text = '';
  let previous = 0;
  let match;
  while ((match = link.exec(line))) {
    text += line.slice(previous, match.index) + (match[1] ? '' : match[2]);
    let depth = 1;
    let end = link.lastIndex;
    while (end < line.length && depth) {
      const c = line[end++];
      if (c === '\\') end++;
      else if (c === '(') depth++;
      else if (c === ')') depth--;
    }
    previous = link.lastIndex = end;
  }
  return text + line.slice(previous);
}

export function speechParts(markdown: string): string[] {
  let fence = '';
  const lines: string[] = [];
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trimStart().replace(/^(?:>\s*)+/, '');
    const marker = line.match(/^(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (marker && marker.startsWith(fence) && marker === line.trimEnd()) fence = '';
    } else if (marker) fence = marker;
    else lines.push(linkLabels(line));
  }
  const clean = lines.join('\n')
    .replace(/<?https?:\/\/\S+/gi, '')
    .replace(/^\s*(?:#{1,6}\s+|>+\s*|[-*+]\s+|[|: -]+$)/gm, '')
    .replace(/`+|\*{2}|~~/g, '')
    .replace(/\|/g, ', ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n+/g, '\n')
    .trim();
  const parts: string[] = [];
  let rest = clean;
  while (rest) {
    const limit = parts.length ? 900 : 360;
    if (rest.length <= limit) {
      parts.push(rest);
      break;
    }
    const head = rest.slice(0, limit);
    const stop = Math.max(head.lastIndexOf('. '), head.lastIndexOf('? '), head.lastIndexOf('! '), head.lastIndexOf('\n'));
    let end = stop >= limit / 3 ? stop + 1 : head.lastIndexOf(' ');
    if (end < 1) end = /[\uD800-\uDBFF]$/.test(head) ? limit - 1 : limit;
    parts.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trimStart();
  }
  return parts;
}

export function speechClips(fetchClip: (index: number) => Promise<Blob>, signal: AbortSignal) {
  const pending = new Map<number, Promise<string>>();
  const cache = new Map<number, { url: string; size: number }>();
  let bytes = 0;

  function drop(index: number) {
    const clip = cache.get(index);
    if (!clip) return;
    URL.revokeObjectURL(clip.url);
    cache.delete(index);
    bytes -= clip.size;
  }

  function load(index: number) {
    const clip = cache.get(index);
    if (clip) {
      cache.delete(index);
      cache.set(index, clip);
      return Promise.resolve(clip.url);
    }
    const request = pending.get(index);
    if (request) return request;
    const loading = fetchClip(index).then((blob) => {
      signal.throwIfAborted();
      const url = URL.createObjectURL(blob);
      cache.set(index, { url, size: blob.size });
      bytes += blob.size;
      for (const oldest of cache.keys()) {
        if (cache.size <= 2 || bytes <= 8 * 1024 * 1024) break;
        drop(oldest);
      }
      return url;
    }).finally(() => pending.delete(index));
    pending.set(index, loading);
    return loading;
  }

  return { load, drop, clear: () => cache.forEach((_, index) => drop(index)) };
}
