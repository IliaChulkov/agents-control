const PICTO = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

export function normalizeEmoji(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const t = value.trim();
  if (!t) return null;
  for (const { segment } of segmenter.segment(t)) {
    if (!segment.trim()) continue;
    return PICTO.test(segment) && segment.length <= 16 ? segment : null;
  }
  return null;
}
