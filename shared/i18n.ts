/**
 * Interface language. Russian text is the source and the key, English comes from dictionaries
 * (`addEnglish`). The server, the web app and the CLI keep one setting: `lang` in config.json.
 */
export type Lang = 'ru' | 'en';

export const LANGS: readonly Lang[] = ['ru', 'en'];

/** Language of an install without `lang` in config.json. */
export const DEFAULT_LANG: Lang = 'en';

export function isLang(v: unknown): v is Lang {
  return v === 'ru' || v === 'en';
}

let current: Lang = 'ru';
const english = new Map<string, string>();
const missing = new Set<string>();

export function getLang(): Lang {
  return current;
}

export function setLang(next: Lang): void {
  current = next;
}

/** Registers English texts: `{ 'Русский текст': 'English text' }`. Later calls add to earlier ones. */
export function addEnglish(dict: Record<string, string>): void {
  for (const [ru, en] of Object.entries(dict)) english.set(ru, en);
}

/** Russian texts asked in English mode that no dictionary has. For tests and the dev console. */
export function missingEnglish(): string[] {
  return [...missing];
}

function fill(s: string, vars?: Record<string, string | number>): string {
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}

/**
 * Translates an interface string. `ru` is the Russian text and the dictionary key, `{name}` placeholders
 * are filled from `vars`. A text without a translation stays Russian.
 */
export function t(ru: string, vars?: Record<string, string | number>, lang: Lang = current): string {
  if (lang === 'ru') return fill(ru, vars);
  const en = english.get(ru);
  if (en === undefined) missing.add(ru);
  return fill(en ?? ru, vars);
}

/**
 * Word form for a count: `plural(3, 'строка', 'строки', 'строк')`. In English the dictionary key is
 * the three forms joined with `|` and the value is `one|other`: `'строка|строки|строк': 'line|lines'`.
 */
export function plural(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(n);
  if (current === 'en') {
    const key = `${one}|${few}|${many}`;
    const en = english.get(key);
    if (en === undefined) missing.add(key);
    else {
      const [single, other = single] = en.split('|');
      return abs === 1 ? single : other;
    }
  }
  const d10 = abs % 10;
  const d100 = abs % 100;
  if (d10 === 1 && d100 !== 11) return one;
  if (d10 >= 2 && d10 <= 4 && (d100 < 12 || d100 > 14)) return few;
  return many;
}

/** BCP 47 locale for dates and numbers. */
export function locale(): string {
  return current === 'en' ? 'en-GB' : 'ru-RU';
}
