const EXT =
  'kt|kts|java|ts|tsx|js|jsx|mjs|cjs|json|md|yml|yaml|xml|sql|py|sh|html|css|scss|gradle|properties|toml|txt|swift|go|rs|c|h|cpp|hpp|rb|php|conf|env|lock|csv|log';
const NAME = '[\\w@.+-]+';
const LINE = '(?::\\d+(?::\\d+)?)?';

export const PATH_PLAIN_SOURCE = `(?<![\\w/.~:@-])(?:(?:~\\/|\\.{1,2}\\/|\\/)(?:${NAME}\\/)*|(?:${NAME}\\/)+)${NAME}\\.(?:${EXT})${LINE}(?![\\w/])`;

const WHOLE = new RegExp(`^((?:~\\/|\\.{1,2}\\/|\\/)?(?:${NAME}\\/)*${NAME}\\.(?:${EXT}))(?::(\\d+)(?::\\d+)?)?$`, 'i');

export interface PathRef {
  path: string;
  line: number | null;
}

export function parsePathRef(text: string): PathRef | null {
  const m = WHOLE.exec(text.trim());
  if (!m) return null;
  return { path: m[1], line: m[2] ? Number(m[2]) : null };
}
