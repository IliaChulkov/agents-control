import { InputHistory } from '../../shared/inputhistory.ts';

const KEY = 'agc:input-history';

function load(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

let history: InputHistory | null = null;

export function inputHistory(): InputHistory {
  history ??= new InputHistory(load());
  return history;
}

export function rememberSent(text: string): void {
  const h = inputHistory();
  h.entries = load();
  h.push(text);
  try {
    localStorage.setItem(KEY, JSON.stringify(h.entries));
  } catch {
    return;
  }
}
