import type { Card } from '../../shared/types.ts';
import { ATTENTION_LABEL, STAGE_LABEL } from './format.ts';
import { isTouch } from './viewport.ts';
import { t } from './i18n.ts';

const KEY = 'agc:notifications';

export function notificationsSupported(): boolean {
  return typeof Notification !== 'undefined' && !isTouch();
}

export function notificationsDenied(): boolean {
  return notificationsSupported() && Notification.permission === 'denied';
}

export function notificationsEnabled(): boolean {
  if (!notificationsSupported()) return false;
  try {
    return localStorage.getItem(KEY) === '1' && Notification.permission === 'granted';
  } catch {
    return false;
  }
}

function store(value: boolean) {
  try {
    if (value) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    return;
  }
}

export async function enableNotifications(): Promise<boolean> {
  if (!notificationsSupported()) return false;
  let permission = Notification.permission;
  if (permission === 'default') {
    try {
      permission = await Notification.requestPermission();
    } catch {
      permission = 'denied';
    }
  }
  const ok = permission === 'granted';
  store(ok);
  return ok;
}

export function disableNotifications() {
  store(false);
}

function snippet(text: string | null, max = 140): string {
  if (!text) return '';
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

export function handleCardChange(prev: Card | undefined, next: Card) {
  if (next.activity !== 'attention' || prev?.activity === 'attention') return;
  if (next.hidden) return;
  if (!notificationsEnabled()) return;
  if (document.hasFocus() && document.visibilityState === 'visible') return;
  const reason = next.attention ? ATTENTION_LABEL[next.attention] : t('ждет тебя');
  const where = [next.projectName, STAGE_LABEL[next.stage]].filter(Boolean).join(', ');
  try {
    const n = new Notification(`${reason[0].toUpperCase()}${reason.slice(1)}: ${next.title}`, {
      body: [where, snippet(next.summary)].filter(Boolean).join('\n'),
      tag: next.id,
    });
    n.onclick = () => {
      window.focus();
      window.dispatchEvent(new CustomEvent('agc:open-card', { detail: next.id }));
      n.close();
    };
  } catch {
    return;
  }
}
