import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { ChatItem } from '../../shared/types.js';
import { appendQuote, splitQuotes, chatMessageRoles, chatRows } from '../../web/src/chatTurns.ts';
import { votePath } from '../../web/src/components/ContentLink.tsx';
import { Md } from '../../web/src/components/Md.tsx';
import { captureQuotes } from '../../web/src/components/MessageForm.tsx';
import { setAutoCollapseProgress, useAutoCollapseProgress } from '../../web/src/viewPrefs.ts';

afterEach(() => vi.unstubAllGlobals());

const assistant = (i: number): ChatItem => ({ i, kind: 'assistant', text: 'update', ts: null });

it('keeps live updates visible until an answer arrives and leaves the answer outside the group', () => {
  const items: ChatItem[] = [assistant(32), { i: 33, kind: 'tools', tools: [], ts: null }, assistant(34)];
  expect(chatMessageRoles(items, true)).toEqual(new Map([[32, 'live'], [33, 'live'], [34, 'live']]));
  expect(chatMessageRoles([...items, assistant(35)], false)).toEqual(new Map([[32, 'progress'], [33, 'progress'], [34, 'progress'], [35, 'final']]));
});

it('keeps previous replies separate across prompts, questions and plans during a new turn', () => {
  const items: ChatItem[] = [
    assistant(0),
    { i: 1, kind: 'question', questions: [], ts: null },
    assistant(2),
    { i: 3, kind: 'plan', text: 'plan', ts: null },
    assistant(4),
    { i: 5, kind: 'user', text: 'next', ts: null },
    assistant(6),
  ];
  expect(chatMessageRoles(items, true)).toEqual(new Map([[0, 'final'], [2, 'final'], [4, 'final'], [6, 'live']]));
});

it('keeps selected replies in place across a busy event and the next chat update', () => {
  const answer = assistant(0);
  const held = chatMessageRoles([answer], false);
  expect(chatRows([answer], true, held)).toEqual([answer]);
  const prompt: ChatItem = { kind: 'user', text: 'next', i: 1, ts: null };
  expect(chatRows([answer, prompt, assistant(2)], true, held)).toEqual([
    answer, prompt, { kind: 'progress', live: true, items: [assistant(2)] },
  ]);
});

it('keeps selected live text expanded until the selection is cleared', () => {
  const step = assistant(0);
  const held = chatMessageRoles([step], true);
  expect(chatRows([step], false, held)).toEqual([{ kind: 'progress', live: true, items: [step] }]);
  expect(chatRows([step, assistant(1)], false, held)).toEqual([{ kind: 'progress', live: true, items: [step] }, assistant(1)]);
  expect(chatRows([step], false, null)).toEqual([step]);
});

it('groups tool calls with no intermediate text and keeps the final reply separate', () => {
  const tools: ChatItem = { i: 4, kind: 'tools', tools: [{ name: 'Read', count: 2 }], ts: null };
  expect(chatRows([tools], true)).toEqual([{ kind: 'progress', live: true, items: [tools] }]);
  expect(chatRows([tools, assistant(5)], false)).toEqual([{ kind: 'progress', live: false, items: [tools] }, assistant(5)]);
});

it('keeps a long pause inside one progress group and starts a new group after a user prompt', () => {
  const steps: ChatItem[] = [
    { ...assistant(0), ts: '2026-12-19T10:00:00Z' },
    { i: 1, kind: 'tools', tools: [], ts: '2026-12-19T10:50:00Z' },
    assistant(2),
  ];
  const prompt: ChatItem = { i: 4, kind: 'user', text: 'next', ts: null };
  expect(chatRows([...steps, assistant(3), prompt, assistant(5)], true)).toEqual([
    { kind: 'progress', live: false, items: steps },
    assistant(3),
    prompt,
    { kind: 'progress', live: true, items: [assistant(5)] },
  ]);
});

it('starts expanded and persists auto-collapse only when enabled', () => {
  const items = new Map<string, string>();
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('localStorage', { setItem: items.set.bind(items), removeItem: items.delete.bind(items) });
  const read = () => renderToStaticMarkup(createElement(() => String(useAutoCollapseProgress())));
  expect(read()).toBe('false');
  setAutoCollapseProgress(true);
  expect(read()).toBe('true');
  expect(items.get('agc:auto-collapse-progress')).toBe('on');
  setAutoCollapseProgress(false);
  expect(read()).toBe('false');
  expect(items.has('agc:auto-collapse-progress')).toBe(false);
});

it('separates selected lines from the ongoing conversation without changing the remaining draft', () => {
  const draft = appendQuote(appendQuote('Continue here', 'Fix the timeout'), 'Add a test') + 'Next step';
  expect(splitQuotes(draft)).toEqual({ quote: 'Fix the timeout\nAdd a test', rest: 'Continue here\nNext step' });
  expect(splitQuotes('x > y\n>   code')).toEqual({ quote: '  code', rest: 'x > y' });
  expect(splitQuotes('> quote\n')).toEqual({ quote: 'quote', rest: '' });
  expect(splitQuotes('Keep this')).toEqual({ quote: '', rest: 'Keep this' });
});

it('removes only unchanged quotes when dictation finishes while the assignment is open', () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) });
  const current = { cardId: 'id', text: '> Delegate this\n', replace(value: string) { this.text = value; } };
  const selection = captureQuotes('id', { current });
  current.text += 'Voice transcript';
  storage.set('agc:draft:id', current.text);
  selection.consume();
  expect(current.text).toBe('Voice transcript');
  expect(storage.get('agc:draft:id')).toBe('Voice transcript');
  current.text = '> Changed quote\n';
  storage.set('agc:draft:id', '> A different quote');
  selection.consume();
  expect(current.text).toBe('> Changed quote\n');
  expect(storage.get('agc:draft:id')).toBe('> A different quote');
});

it('appends each quoted line on its own and leaves the next line ready for a reply', () => {
  expect(appendQuote('', 'first')).toBe('> first\n');
  const draft = appendQuote('my reply', 'first');
  expect(appendQuote(draft, 'second')).toBe('my reply\n> first\n> second\n');
  expect(appendQuote('reply\n\n', '  indented')).toBe('reply\n\n>   indented\n');
});

it('shares one keyboard quote button across the lines of a reply and omits it without a composer', () => {
  const text = 'one\n**two**\n- three\n  four\n\n```ts\nfive\nsix\n```';
  const reply = renderToStaticMarkup(createElement(Md, { text, onQuote: vi.fn() }));
  expect(reply.match(/class="md-line"/g)).toHaveLength(6);
  expect(reply.match(/data-testid="quote-line"/g)).toHaveLength(1);
  expect(reply).toContain('aria-keyshortcuts="ArrowUp ArrowDown"');
  const plain = renderToStaticMarkup(createElement(Md, { text }));
  expect(plain).not.toContain('quote-line');
  expect(plain).not.toContain('md-line');
});

it('routes vote links from chat within the app and keeps unrelated links external', () => {
  const route = (href: string) => votePath(href, 'https://board.example.org');
  expect(route('http://127.0.0.1:7788/votes/abc123')).toBe('/votes/abc123');
  expect(route('http://localhost:7788/votes/def456')).toBe('/votes/def456');
  expect(route('/votes/ghi789')).toBe('/votes/ghi789');
  expect(route('https://board.example.org/votes/mno345?view=all#q1')).toBe('/votes/mno345?view=all#q1');
  expect(route('https://example.org/votes/abc123')).toBeNull();
  expect(route('http://127.0.0.1:7788/files/votes/abc123')).toBeNull();
  expect(route('http://localhost.example.org/votes/abc123')).toBeNull();
});
