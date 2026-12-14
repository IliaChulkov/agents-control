import type { AgentQuestion, QuestionAnswer } from '../../shared/types.js';
import { badRequest } from './errors.js';

export const ANSWER_TEXT_MAX = 2000;
const RIGHT = '\x1b[C';

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

export function ownTextAllowed(q: AgentQuestion): boolean {
  return !q.multiSelect && !q.options.some((o) => o.preview);
}

export function parseAnswers(questions: AgentQuestion[], raw: unknown): QuestionAnswer[] {
  if (!Array.isArray(raw) || raw.length !== questions.length) throw badRequest(`answers must be a list of ${questions.length}`);
  return raw.map((a, i) => {
    const q = questions[i];
    if (!isObject(a)) throw badRequest(`answers[${i}] must be an object`);
    if (typeof a.text === 'string') {
      const text = a.text.replace(/\s+/g, ' ').trim();
      if (!text) throw badRequest(`answers[${i}]: text is empty`);
      if (text.length > ANSWER_TEXT_MAX) throw badRequest(`answers[${i}]: text is longer than ${ANSWER_TEXT_MAX}`);
      if (!ownTextAllowed(q)) throw badRequest(`answers[${i}]: own text is not available for this question`);
      return { text };
    }
    if (!Array.isArray(a.picks) || !a.picks.length) throw badRequest(`answers[${i}]: picks or text is required`);
    const picks = [...new Set(a.picks)];
    if (picks.some((p) => !Number.isInteger(p) || (p as number) < 0 || (p as number) >= q.options.length)) throw badRequest(`answers[${i}]: pick is out of range`);
    if (!q.multiSelect && picks.length !== 1) throw badRequest(`answers[${i}]: exactly one pick`);
    return { picks: (picks as number[]).sort((x, y) => x - y) };
  });
}

export function answerKeys(questions: AgentQuestion[], answers: QuestionAnswer[]): string[] {
  const steps: string[] = [];
  questions.forEach((q, i) => {
    const a = answers[i];
    if ('text' in a) {
      steps.push(String(q.options.length + 1), a.text, '\r');
    } else if (q.multiSelect) {
      for (const p of a.picks) steps.push(String(p + 1));
      steps.push(RIGHT);
    } else if (q.options.some((o) => o.preview)) {
      steps.push(String(a.picks[0] + 1), '\r');
    } else {
      steps.push(String(a.picks[0] + 1));
    }
  });
  if (questions.length > 1 || questions.some((q) => q.multiSelect)) steps.push('1');
  return steps;
}

export function answerSummary(questions: AgentQuestion[], answers: QuestionAnswer[]): string {
  return questions
    .map((q, i) => {
      const a = answers[i];
      const value = 'text' in a ? a.text : a.picks.map((p) => q.options[p].label).join(', ');
      return questions.length > 1 ? `${q.header || q.question}: ${value}` : value;
    })
    .join('; ');
}
