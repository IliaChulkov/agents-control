import { useEffect, useRef } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

export interface Hotkey {
  keys: string;
  run: (e: KeyboardEvent) => void;
  typing?: boolean;
  modal?: boolean;
  when?: boolean;
  once?: boolean;
}

interface Step {
  code: string;
  shift: boolean;
  mod: boolean;
  alt: boolean;
}

interface Entry {
  list: { current: Hotkey[] };
}

const NAMED: Record<string, string> = {
  escape: 'Escape',
  enter: 'Enter',
  space: 'Space',
  backspace: 'Backspace',
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
  '/': 'Slash',
  '.': 'Period',
  ',': 'Comma',
  '[': 'BracketLeft',
  ']': 'BracketRight',
};

const entries = new Set<Entry>();
const parsed = new Map<string, Step[]>();
let lock = 0;
let buffer: Step[] = [];
let bufferTimer: number | undefined;
let pending: { hotkey: Hotkey; event: KeyboardEvent } | null = null;
const AMBIGUOUS_MS = 400;
let installed = false;

function parseStep(spec: string): Step {
  let shift = false;
  let mod = false;
  let alt = false;
  let key = spec.toLowerCase();
  if (key === '?') return { code: 'Slash', shift: true, mod: false, alt: false };
  for (;;) {
    if (key.startsWith('shift+')) {
      shift = true;
      key = key.slice(6);
    } else if (key.startsWith('mod+')) {
      mod = true;
      key = key.slice(4);
    } else if (key.startsWith('alt+')) {
      alt = true;
      key = key.slice(4);
    } else break;
  }
  const code = NAMED[key] ?? (/^[a-z]$/.test(key) ? `Key${key.toUpperCase()}` : /^[0-9]$/.test(key) ? `Digit${key}` : key);
  return { code, shift, mod, alt };
}

function stepsOf(keys: string): Step[] {
  let s = parsed.get(keys);
  if (!s) {
    s = keys.split(' ').filter(Boolean).map(parseStep);
    parsed.set(keys, s);
  }
  return s;
}

function codeOf(e: KeyboardEvent): string {
  if (e.code && e.code !== 'Unidentified') return e.code;
  const k = e.key;
  if (/^[a-z]$/i.test(k)) return `Key${k.toUpperCase()}`;
  if (/^[0-9]$/.test(k)) return `Digit${k}`;
  if (k === ' ') return 'Space';
  if (k === '?' || k === '/') return 'Slash';
  if (k === '.') return 'Period';
  return k;
}

function same(step: Step, e: KeyboardEvent): boolean {
  if (codeOf(e) !== step.code) return false;
  if (e.altKey !== step.alt) return false;
  if (e.shiftKey !== step.shift) return false;
  const mod = e.metaKey || e.ctrlKey;
  return mod === step.mod;
}

export function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  if (el.tagName !== 'INPUT') return false;
  const type = (el as HTMLInputElement).type;
  return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color'].includes(type);
}

function clearBuffer() {
  buffer = [];
  pending = null;
  window.clearTimeout(bufferTimer);
}

function flushPending() {
  const p = pending;
  clearBuffer();
  p?.hotkey.run(p.event);
}

function onKeyDown(e: KeyboardEvent) {
  if (e.isComposing || e.key === 'Process' || e.key === 'Meta' || e.key === 'Control' || e.key === 'Shift' || e.key === 'Alt') return;
  const typing = isTyping(e.target);
  const tag = (e.target as HTMLElement | null)?.tagName;
  const onActionable = tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY';
  const candidates: Hotkey[] = [];
  for (const entry of [...entries].reverse()) {
    for (const h of entry.list.current) {
      if (h.when === false) continue;
      if (e.repeat && h.once) continue;
      if (typing && !h.typing) continue;
      if (lock > 0 && !h.modal) continue;
      candidates.push(h);
    }
  }
  const attempt = (seq: Step[]): { exact: Hotkey | null; prefix: boolean } => {
    let prefix = false;
    let exact: Hotkey | null = null;
    for (const h of candidates) {
      const steps = stepsOf(h.keys);
      if (steps.length < seq.length) continue;
      let ok = true;
      for (let i = 0; i < seq.length - 1; i++) if (steps[i].code !== seq[i].code || steps[i].shift !== seq[i].shift || steps[i].mod !== seq[i].mod || steps[i].alt !== seq[i].alt) ok = false;
      if (!ok || !same(steps[seq.length - 1], e)) continue;
      if (steps.length === seq.length) {
        if (onActionable && !steps[0].mod && !steps[0].alt && (codeOf(e) === 'Enter' || codeOf(e) === 'Space')) continue;
        exact ??= h;
      } else prefix = true;
    }
    return { exact, prefix };
  };
  const current: Step = { code: codeOf(e), shift: e.shiftKey, mod: e.metaKey || e.ctrlKey, alt: e.altKey };
  let seq = [...buffer, current];
  let res = attempt(seq);
  if (!res.exact && !res.prefix && buffer.length > 0) {
    const waiting = pending;
    if (waiting || (!current.mod && /^(Key|Digit)/.test(current.code))) {
      if (waiting) flushPending();
      else clearBuffer();
      return;
    }
    seq = [current];
    res = attempt(seq);
  }
  if (res.exact && res.prefix) {
    e.preventDefault();
    window.clearTimeout(bufferTimer);
    buffer = seq;
    pending = { hotkey: res.exact, event: e };
    bufferTimer = window.setTimeout(flushPending, AMBIGUOUS_MS);
    return;
  }
  if (res.exact) {
    clearBuffer();
    e.preventDefault();
    res.exact.run(e);
    return;
  }
  if (res.prefix) {
    window.clearTimeout(bufferTimer);
    buffer = seq;
    pending = null;
    bufferTimer = window.setTimeout(clearBuffer, 1200);
    return;
  }
  clearBuffer();
}

function register(entry: Entry): () => void {
  entries.add(entry);
  if (!installed) {
    installed = true;
    document.addEventListener('keydown', onKeyDown);
  }
  return () => {
    entries.delete(entry);
  };
}

export function useHotkeys(list: Hotkey[]): void {
  const ref = useRef<Hotkey[]>(list);
  ref.current = list;
  useEffect(() => register({ list: ref }), []);
}

export function useModalLock(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    lock += 1;
    return () => {
      lock -= 1;
    };
  }, [active]);
}

export function clickByTestId(id: string): boolean {
  const el = document.querySelector<HTMLElement>(`[data-testid="${id.replace(/["\\]/g, '\\$&')}"]`);
  if (!el || (el as HTMLButtonElement).disabled) return false;
  el.click();
  return true;
}

export function focusByTestId(id: string, select = false): boolean {
  const el = document.querySelector<HTMLElement>(`[data-testid="${id.replace(/["\\]/g, '\\$&')}"]`);
  if (!el) return false;
  el.focus();
  if (select && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) el.select();
  return true;
}

export function blurActive(): void {
  const el = document.activeElement as HTMLElement | null;
  el?.blur();
}

export const OPEN_ACTION_MENU = 'agc:action-menu';
export const OPEN_HELP = 'agc:help';

function focusRow(from: HTMLElement, dir: 1 | -1): void {
  const group = from.closest<HTMLElement>('[role="radiogroup"]');
  const scope = from.closest('form') ?? document.body;
  if (!group) return;
  const stops = [...scope.querySelectorAll<HTMLElement>('[role="radiogroup"], input:not([type="hidden"]), textarea')].filter(
    (el) => !el.hasAttribute('disabled') && el.offsetParent !== null,
  );
  const target = stops[stops.indexOf(group) + dir];
  if (!target) return;
  if (target.getAttribute('role') === 'radiogroup') (target.querySelector<HTMLElement>('[aria-checked="true"]') ?? target.querySelector<HTMLElement>('[role="radio"]'))?.focus();
  else target.focus();
}

export function radioArrow(e: ReactKeyboardEvent<HTMLElement>, i: number, count: number): number {
  if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return -1;
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault();
    e.stopPropagation();
    focusRow(e.currentTarget, e.key === 'ArrowDown' ? 1 : -1);
    return -1;
  }
  let next = -1;
  if (e.key === 'ArrowRight') next = (i + 1) % count;
  else if (e.key === 'ArrowLeft') next = (i - 1 + count) % count;
  else if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = count - 1;
  if (next < 0) return -1;
  e.preventDefault();
  e.stopPropagation();
  return next;
}
