import type { ChatItem } from '../../shared/types.ts';

export function appendQuote(draft: string, line: string) {
  const separator = draft && !draft.endsWith('\n') ? '\n' : '';
  return `${draft}${separator}> ${line}\n`;
}

export function splitQuotes(draft: string) {
  const lines: string[] = [];
  const rest: string[] = [];
  for (const line of draft.split('\n')) {
    const match = /^> (.*\S.*)$/.exec(line);
    if (match) lines.push(match[1]);
    else rest.push(line);
  }
  return { quote: lines.join('\n'), rest: rest.join('\n') };
}

type MessageRole = 'live' | 'progress' | 'final';

export function chatMessageRoles(items: ChatItem[], busy: boolean) {
  const roles = new Map<number, MessageRole>();
  let role: MessageRole = busy ? 'live' : 'final';
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind === 'user' || item.kind === 'question' || item.kind === 'plan') {
      role = 'final';
    } else if (item.kind === 'tools') {
      roles.set(item.i, role === 'live' ? 'live' : 'progress');
    } else if (item.kind === 'assistant') {
      roles.set(item.i, role);
      if (role === 'final') role = 'progress';
    }
  }
  return roles;
}

type ProgressGroup = {
  kind: 'progress';
  live: boolean;
  items: Extract<ChatItem, { kind: 'assistant' | 'tools' }>[];
};

export function chatRows(items: ChatItem[], busy: boolean, held?: ReadonlyMap<number, MessageRole> | null) {
  const roles = chatMessageRoles(items, busy);
  const rows: (Exclude<ChatItem, { kind: 'tools' }> | ProgressGroup)[] = [];
  for (const item of items) {
    const role = held?.get(item.i) ?? roles.get(item.i);
    if (item.kind === 'tools' || (item.kind === 'assistant' && role !== 'final')) {
      const previous = rows.at(-1);
      if (previous?.kind === 'progress') previous.items.push(item);
      else rows.push({ kind: 'progress', live: role === 'live', items: [item] });
    } else {
      rows.push(item);
    }
  }
  return rows;
}
