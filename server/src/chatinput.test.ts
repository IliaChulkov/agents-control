import { describe, expect, it } from 'vitest';
import { InputHistory } from '../../shared/inputhistory.js';
import { PATH_PLAIN_SOURCE, parsePathRef } from '../../shared/paths.js';
import { applyArg, applyCommand, argToken, enterCompletesCommand, filterArgs, filterCommands, skillPrefix, slashToken, slashTyping } from '../../shared/slash.js';
import type { SlashCommand } from '../../shared/types.js';

const cmd = (name: string, description = ''): SlashCommand => ({ name, description, source: 'skill', origin: null });
const LIST = [cmd('ag-review', 'Внешнее ревью'), cmd('compact', 'Сжать диалог'), cmd('make-plan', 'План работы'), cmd('plugin:cloud', 'Облачные агенты'), cmd('review', 'Чеклист')];

describe('slash token', () => {
  it('is active only while the caret is inside the word', () => {
    expect(slashToken('/ag-r', 5)).toEqual({ start: 0, end: 5, word: 'ag-r', query: 'ag-r' });
    expect(slashToken('/ag-review fix', 3)).toEqual({ start: 0, end: 10, word: 'ag-review', query: 'ag' });
    expect(slashToken('/ag-review fix', 12)).toBeNull();
    expect(slashToken('/', 1)).toEqual({ start: 0, end: 1, word: '', query: '' });
    expect(slashToken('$', 1)).toEqual(slashToken('/', 1));
    expect(slashToken('run $ag-review', 7)).toEqual(slashToken('run /ag-review', 7));
    expect(slashToken('/Users/me/file.kt', 6)).toBeNull();
    expect(slashToken('/ag', 0)).toBeNull();
  });

  it('finds the token in the middle of the text', () => {
    expect(slashToken('hello /x', 8)).toEqual({ start: 6, end: 8, word: 'x', query: 'x' });
    expect(slashToken('И проведи ревью через /ag-re', 28)).toEqual({ start: 22, end: 28, word: 'ag-re', query: 'ag-re' });
    expect(slashToken('first\n/ag-re more', 12)).toEqual({ start: 6, end: 12, word: 'ag-re', query: 'ag-re' });
    expect(slashToken('(/ag', 4)).toEqual({ start: 1, end: 4, word: 'ag', query: 'ag' });
    expect(slashToken('say "/ag', 8)).toEqual({ start: 5, end: 8, word: 'ag', query: 'ag' });
    expect(slashToken('run /ag-review fix', 8)).toEqual({ start: 4, end: 14, word: 'ag-review', query: 'ag-' });
    expect(slashToken('run / now', 5)).toEqual({ start: 4, end: 5, word: '', query: '' });
  });

  it('ignores paths, urls, fractions and a caret outside the word', () => {
    expect(slashToken('see src/a', 9)).toBeNull();
    expect(slashToken('see src/a.ts', 7)).toBeNull();
    expect(slashToken('see https://x/y', 15)).toBeNull();
    expect(slashToken('see https://x/y', 11)).toBeNull();
    expect(slashToken('2/3', 3)).toBeNull();
    expect(slashToken('1/2 and 3', 3)).toBeNull();
    expect(slashToken('a /ag b', 2)).toBeNull();
    expect(slashToken('a /ag b', 7)).toBeNull();
    expect(slashToken('a /ag/b', 5)).toBeNull();
    expect(slashToken('a:/ag', 5)).toBeNull();
    expect(slashToken('foo$bar', 7)).toBeNull();
    expect(slashToken('$HOME/file', 5)).toBeNull();
  });

  it('detects a command followed by a space anywhere', () => {
    expect(slashTyping('/ag-review ')).toBe(true);
    expect(slashTyping('и через /ag-review ')).toBe(true);
    expect(slashTyping('и через $ag-review ')).toBe(true);
    expect(slashTyping('foo$bar ')).toBe(false);
    expect(slashTyping('/ag-review')).toBe(false);
    expect(slashTyping('src/a ')).toBe(false);
  });
});

describe('slash filter', () => {
  const names = (q: string) => filterCommands(LIST, q).map((c) => c.name);
  it('keeps order for an empty query', () => expect(names('')).toEqual(LIST.map((c) => c.name)));
  it('ranks exact, prefix, word prefix, substring, description, fuzzy', () => {
    expect(names('review')).toEqual(['review', 'ag-review']);
    expect(names('ag-r')).toEqual(['ag-review']);
    expect(names('cloud')).toEqual(['plugin:cloud']);
    expect(names('сжать')).toEqual(['compact']);
    expect(names('agr')).toEqual(['ag-review']);
    expect(names('zzz')).toEqual([]);
  });
});

describe('apply command', () => {
  it('preserves Codex slash commands, paths and shell variables on Enter', () => {
    const status: SlashCommand = { ...cmd('status'), source: 'builtin' };
    expect(skillPrefix('codex', status)).toBe('/');
    expect(enterCompletesCommand('codex', '/status', [status, cmd('status-page')], false)).toBe(false);
    expect(enterCompletesCommand('codex', '/review', [cmd('review-agent')], false)).toBe(false);
    expect(enterCompletesCommand('codex', '/tmp', [cmd('tmp-file')], false)).toBe(false);
    expect(enterCompletesCommand('claude', '$PATH', [cmd('ag-review', '--path')], false)).toBe(false);
    expect(enterCompletesCommand('codex', '/stat', [status], true)).toBe(true);
    expect(enterCompletesCommand('codex', '/ag-review', LIST, false)).toBe(true);
    expect(enterCompletesCommand('codex', '$ag-review', LIST, false)).toBe(false);
    expect(enterCompletesCommand('claude', '/ag-re', LIST, false)).toBe(true);
  });

  it.each(['claude', 'kilo'])('inserts a slash for %s without changing other tokens', (agent) => {
    const text = '$HOME и $ag fix';
    const token = slashToken(text, text.indexOf(' fix'))!;
    expect(applyCommand(text, token, 'ag-review', skillPrefix(agent))).toEqual({ text: '$HOME и /ag-review fix', caret: 19 });
  });

  it('replaces the word and puts the caret after the space', () => {
    const t = slashToken('/ag-r', 5)!;
    expect(applyCommand('/ag-r', t, 'ag-review')).toEqual({ text: '/ag-review ', caret: 11 });
    const mid = slashToken('/ag fix it', 2)!;
    expect(applyCommand('/ag fix it', mid, 'ag-review')).toEqual({ text: '/ag-review fix it', caret: 11 });
  });
  it('replaces the token in the middle of the text', () => {
    const text = 'И проведи ревью через /ag-re';
    expect(applyCommand(text, slashToken(text, text.length)!, 'ag-review')).toEqual({ text: 'И проведи ревью через /ag-review ', caret: 33 });
    const inner = 'run /ag now\nnext line';
    expect(applyCommand(inner, slashToken(inner, 7)!, 'ag-review')).toEqual({ text: 'run /ag-review now\nnext line', caret: 15 });
    const nl = 'a\n/ag\nb';
    expect(applyCommand(nl, slashToken(nl, 5)!, 'compact')).toEqual({ text: 'a\n/compact\nb', caret: 11 });
  });
});

describe('command arguments', () => {
  const review: SlashCommand = {
    ...cmd('ag-review'),
    hint: '[--claude | --codex | --both] [--branch [base]]',
    args: [
      { flag: '--claude', usage: '--claude', description: 'По умолчанию', group: 0 },
      { flag: '--codex', usage: '--codex', description: 'Codex', group: 0 },
      { flag: '--both', usage: '--both', description: 'Оба', group: 0 },
      { flag: '--branch', usage: '--branch [base]', description: 'Ветка' },
    ],
  };
  const list = [review, cmd('compact')];
  const flags = (text: string, caret = text.length) => filterArgs(argToken(text, caret, list)!).map((a) => a.flag);

  it('starts after the command and a space, only on the first line', () => {
    expect(argToken('/ag-review', 10, list)).toBeNull();
    expect(argToken('/ag-review ', 11, list)).toMatchObject({ start: 11, end: 11, word: '', empty: true });
    expect(argToken('/ag-review --co x', 15, list)).toMatchObject({ start: 11, end: 15, word: '--co', query: '--co', empty: false });
    expect(argToken('/ag-review\n--codex', 18, list)).toBeNull();
    expect(argToken('/ag-review x\nmore', 16, list)).toBeNull();
    expect(argToken('/compact ', 9, list)).toBeNull();
    expect(argToken('/unknown ', 9, list)).toBeNull();
  });

  it('works for a command in the middle of the text', () => {
    expect(argToken('и через /ag-review ', 19, list)).toMatchObject({ start: 19, end: 19, word: '', empty: true });
    expect(argToken('и через /ag-review --co и всё', 23, list)).toMatchObject({ start: 19, end: 23, word: '--co', query: '--co', empty: false });
    expect(argToken('first\nrun /ag-review --b', 24, list)).toMatchObject({ start: 21, end: 24, word: '--b' });
    expect(argToken('run /ag-review x\nmore', 22, list)).toBeNull();
    expect(argToken('run /ag-review', 14, list)).toBeNull();
    expect(argToken('run /compact ', 13, list)).toBeNull();
    expect(argToken('see src/ag-review --c', 21, list)).toBeNull();
    expect(argToken('/ag-review /tmp --c', 19, list)).toMatchObject({ start: 16, end: 19, word: '--c' });
    expect(flags('чек /ag-review --codex ')).toEqual(['--branch']);
  });

  it('filters flags, hides used ones and the rest of a choice group', () => {
    expect(flags('$ag-review --c')).toEqual(['--claude', '--codex']);
    expect(flags('/compact $ag-review --codex ')).toEqual(['--branch']);
    expect(flags('/ag-review ')).toEqual(['--claude', '--codex', '--both', '--branch']);
    expect(flags('/ag-review --c')).toEqual(['--claude', '--codex']);
    expect(flags('/ag-review --codex ')).toEqual(['--branch']);
    expect(flags('/ag-review --branch=dev ')).toEqual(['--claude', '--codex', '--both']);
    expect(flags('/ag-review fix')).toEqual([]);
    expect(flags('/ag-review --ветка')).toEqual(['--branch']);
  });

  it('replaces the word with the flag and puts the caret after the space', () => {
    const t = argToken('/ag-review --co', 15, list)!;
    expect(applyArg('/ag-review --co', t, '--codex')).toEqual({ text: '/ag-review --codex ', caret: 19 });
    const mid = argToken('/ag-review --b fix', 14, list)!;
    expect(applyArg('/ag-review --b fix', mid, '--both')).toEqual({ text: '/ag-review --both fix', caret: 18 });
    const inner = argToken('через /ag-review --co и всё', 21, list)!;
    expect(applyArg('через /ag-review --co и всё', inner, '--codex')).toEqual({ text: 'через /ag-review --codex и всё', caret: 25 });
  });

  it('uses the agent prefix when completing a flag for a manually typed command', () => {
    const text = 'run /ag-review --both\nthen /ag-review --co';
    const token = argToken(text, text.length, list)!;
    expect(applyArg(text, token, '--codex', '$').text).toBe('run /ag-review --both\nthen $ag-review --codex ');
  });
});

describe('input history', () => {
  it('walks back, forward and returns the draft', () => {
    const h = new InputHistory(['one', 'two']);
    expect(h.prev('draft')).toBe('two');
    expect(h.browsing).toBe(true);
    expect(h.prev('ignored')).toBe('one');
    expect(h.prev('ignored')).toBeNull();
    expect(h.next()).toBe('two');
    expect(h.next()).toBe('draft');
    expect(h.browsing).toBe(false);
    expect(h.next()).toBeNull();
  });
  it('pushes trimmed unique-last entries within the cap', () => {
    const h = new InputHistory([], 2);
    h.push('  a ');
    h.push('a');
    h.push('');
    h.push('b');
    h.push('c');
    expect(h.entries).toEqual(['b', 'c']);
    expect(new InputHistory().prev('x')).toBeNull();
  });
});

describe('path refs', () => {
  it('parses whole strings', () => {
    expect(parsePathRef('src/a.kt:42')).toEqual({ path: 'src/a.kt', line: 42 });
    expect(parsePathRef('/Users/me/x.tsx:3:9')).toEqual({ path: '/Users/me/x.tsx', line: 3 });
    expect(parsePathRef('~/notes.md')).toEqual({ path: '~/notes.md', line: null });
    expect(parsePathRef('README.md')).toEqual({ path: 'README.md', line: null });
    expect(parsePathRef('../x/y.json')).toEqual({ path: '../x/y.json', line: null });
    expect(parsePathRef('user.name')).toBeNull();
    expect(parsePathRef('1.5')).toBeNull();
    expect(parsePathRef('https://a.com/b.md')).toBeNull();
    expect(parsePathRef('a b.kt')).toBeNull();
  });
  it('finds paths in plain text but not inside URLs', () => {
    const re = new RegExp(PATH_PLAIN_SOURCE, 'g');
    const found = (s: string) => [...s.matchAll(re)].map((m) => m[0]);
    expect(found('смотри web/src/components/Chat.tsx:97, и /tmp/a.log.')).toEqual(['web/src/components/Chat.tsx:97', '/tmp/a.log']);
    expect(found('см. https://github.com/x/y/blob/main/a.md')).toEqual([]);
    expect(found('and/or fix')).toEqual([]);
  });
});
