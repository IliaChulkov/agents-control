import { afterEach, describe, expect, it } from 'vitest';
import { SHARED_EN } from '../../shared/en.js';
import { getLang, missingEnglish, setLang } from '../../shared/i18n.js';
import { commitPrompt } from './cards.js';
import { reviewPrompt, reviewReplyHint } from './diff.js';
import { homeTitle } from './home.js';
import { EN } from './i18n/en.js';
import { pipelineNote, pipelineResult } from './pipeline.js';
import { questionDefault, questionPrompt, userReplyPrompt } from './reviews.js';
import { stepText } from './sessions.js';
import { builtinCommands } from './slashcommands.js';
import { subtaskPrompt } from './subtasks.js';
import { buildPrompt, buildSlugPrompt, buildTitlePrompt, parseLineOutput } from './summarizer.js';
import { withImages } from './uploads.js';
import { defaultDecisions, validateVoteConfig } from './votes.js';
import { issuePrompt } from './youtrack.js';

const CYRILLIC = /[Ѐ-ӿ]/;
const placeholders = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort();

afterEach(() => setLang('ru'));

describe('dictionaries', () => {
  for (const [name, dict] of [['server', EN], ['shared', SHARED_EN]] as const) {
    it(`${name}: every key has English with the same placeholders`, () => {
      // The shared dictionary may be empty: `shared/` has no text of its own right now.
      if (name === 'server') expect(Object.keys(dict).length).toBeGreaterThan(0);
      for (const [ru, en] of Object.entries(dict)) {
        expect(en.trim(), ru).not.toBe('');
        expect(CYRILLIC.test(en), `Russian in the English value of: ${ru}`).toBe(false);
        expect(placeholders(en), ru).toEqual(placeholders(ru));
      }
    });
  }

  it('keeps leading spaces of indented prompt lines', () => {
    for (const [ru, en] of Object.entries(EN)) expect(/^\s*/.exec(en)?.[0], ru).toBe(/^\s*/.exec(ru)?.[0]);
  });
});

describe('language switch', () => {
  it('tests run in Russian by default', () => {
    expect(getLang()).toBe('ru');
    expect(stepText('Read', {}, '/w')).toBe('читает файл');
    expect(defaultDecisions()[0].label).toBe('👍 Делаем');
  });

  it('returns English after setLang("en") and misses no key', () => {
    setLang('en');
    const texts = [
      stepText('Read', { file_path: '/w/a.ts' }, '/w'),
      stepText('Bash', {}, '/w'),
      stepText('WebSearch', {}, '/w'),
      stepText('Skill', { skill: 'ag-review' }, '/w'),
      subtaskPrompt({ parentTitle: 'Parent', extId: 'S1', title: 'Fix it', task: 'Details', context: 'Context', images: ['/tmp/a.png'], review: true, style: true }),
      subtaskPrompt({ parentTitle: 'Parent', extId: 'Q1', title: 'Why?', task: null, context: null, kind: 'question', style: true }),
      ...defaultDecisions().map((d) => d.label),
      validateVoteConfig({ title: 'V', items: [{ id: 'a', title: 'A' }] }).comment_placeholder,
      homeTitle(),
      pipelineNote(),
      reviewReplyHint(),
      reviewPrompt({ comments: [{ path: 'a.ts', line: 3, side: 'old', text: 'why' }], note: 'all' }),
      questionDefault(),
      questionPrompt('q1', { path: 'a.ts', from: 1, to: 2, code: '+x', text: 'why' }, '```'),
      userReplyPrompt({ kind: 'comment', n: 2, path: 'a.ts', line: 4, from_line: null, side: 'new' }, 1, 2, 'ok'),
      commitPrompt({ message: '', push: true }),
      withImages('look', ['/tmp/a.png']),
      issuePrompt({ id: 'ABC-12', summary: 'Sum', url: 'https://youtrack.example.com/issue/ABC-12', state: 'Open', description: 'Text' } as Parameters<typeof issuePrompt>[0]),
      buildPrompt('first', [{ role: 'user', text: 'hi', ts: 1 }], 5000),
      buildPrompt('first', [], 5000, '🏂'),
      buildTitlePrompt('Old', null, null, []),
      buildSlugPrompt('ABC-12 title'),
      ...builtinCommands().flatMap((c) => [c.description, c.hint ?? '']),
    ];
    for (const text of texts) expect(CYRILLIC.test(text ?? ''), text ?? '').toBe(false);
    expect(stepText('Read', { file_path: '/w/a.ts' }, '/w')).toBe('reads a.ts');
    expect(defaultDecisions().map((d) => d.label)).toEqual(['👍 Do it', '👎 Skip it', '💬 Discuss', '⏳ Later']);
    expect(texts[4]).toContain('You are the worker of subtask S1 of the parent task "Parent"');
    expect(texts[4]).toContain('~/.agents-control/bin/agc task set S1 --state done');
    expect(texts[4]).toContain('plain technical English');
    expect(missingEnglish()).toEqual([]);
  });

  it('keeps the output format of the summary prompt in both languages', () => {
    const format = '{"title": "...", "summary": "...", "emoji": "🧩", "done": false}';
    for (const lang of ['ru', 'en'] as const) {
      setLang(lang);
      const prompt = buildPrompt('first', [], 5000);
      expect(prompt).toContain(format);
      for (const part of ['- title:', '- summary:', '- emoji:', '- done: true', '<first_prompt>', '</first_prompt>', '<dialog>', '</dialog>']) expect(prompt).toContain(part);
    }
  });
});

describe('parsers accept both languages', () => {
  it('pipeline result', () => {
    for (const lang of ['ru', 'en'] as const) {
      setLang(lang);
      expect(pipelineResult('Итог проверки: ок')).toBe('ok');
      expect(pipelineResult('Итог проверки: есть проблемы')).toBe('fail');
      expect(pipelineResult('Check result: ok')).toBe('ok');
      expect(pipelineResult('**Check result:** problems found')).toBe('fail');
      expect(pipelineResult('Check result: OK\nlater\ncheck result: problems found')).toBe('fail');
      expect(pipelineResult('no marker')).toBe('done');
    }
  });

  it('the note names the marker the parser reads', () => {
    setLang('en');
    expect(pipelineNote()).toContain('"Check result: ok"');
    expect(pipelineNote()).toContain('"Check result: problems found"');
    setLang('ru');
    expect(pipelineNote()).toContain('"Итог проверки: ок"');
  });

  it('title and slug line prefixes of the model answer', () => {
    const out = (result: string) => JSON.stringify({ result });
    expect(parseLineOutput(out('Название: Новое имя'), 60)).toBe('Новое имя');
    expect(parseLineOutput(out('Title: New name'), 60)).toBe('New name');
    expect(parseLineOutput(out('slug: new-name'), 60)).toBe('new-name');
  });
});
