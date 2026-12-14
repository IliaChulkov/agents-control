import { DEFAULT_LANG, addEnglish, isLang, locale as currentLocale, plural, setLang, t, type Lang } from '../../shared/i18n.ts';
import { EN } from './i18n/en.ts';

export { plural, t };
export type { Lang };

const KEY = 'agc:lang';

function read(): Lang {
  try {
    const saved = localStorage.getItem(KEY);
    if (isLang(saved)) return saved;
  } catch {
    // storage is blocked, the server setting comes with syncLang
  }
  if (typeof navigator === 'undefined') return DEFAULT_LANG;
  return /^ru\b/i.test(navigator.language || '') ? 'ru' : 'en';
}

/** The interface language. It is fixed for the page: a change saves the choice and reloads. */
export const lang: Lang = read();

setLang(lang);
addEnglish(EN);
if (typeof document !== 'undefined') document.documentElement.lang = lang;

/** Locale for dates and numbers. */
export const locale = currentLocale();

function store(next: Lang): boolean {
  try {
    localStorage.setItem(KEY, next);
    return true;
  } catch {
    return false;
  }
}

/** Takes the language of the service (`lang` in config.json). Reloads the page when it differs from the one shown. */
export async function syncLang(): Promise<void> {
  try {
    const res = await fetch('/api/lang');
    if (!res.ok) return;
    const next = ((await res.json()) as { lang?: unknown }).lang;
    if (isLang(next) && next !== lang && store(next)) location.reload();
  } catch {
    // offline: keep the saved language
  }
}

/** Switches the language for the service, the CLI, the skills and this page. */
export async function switchLang(next: Lang): Promise<void> {
  const res = await fetch('/api/lang', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lang: next }) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (store(next)) location.reload();
}
