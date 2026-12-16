import { LANGS, t, type Lang } from '../../shared/i18n.js';
import { skillPrefix } from '../../shared/slash.js';
import type { LaunchAgent } from '../../shared/types.js';
import { badRequest } from './errors.js';

export function readAutoRun(value: unknown): boolean {
  if (value !== undefined && typeof value !== 'boolean') throw badRequest('autoRun must be a boolean');
  return value === true;
}

export function autoRunInstructions(agent: LaunchAgent, lang?: Lang): string {
  const review = agent === 'kilo' ? '~/.claude/skills/ag-review/SKILL.md --auto' : `${skillPrefix(agent)}ag-review --auto`;
  return [
    t('Автовыполнение включено только для этой задачи. После реализации выполни шаги по порядку, прежде чем отмечать задачу готовой.', undefined, lang),
    t('1. Протестируй изменённые сценарии и запусти подходящие тесты проекта. Исправь найденные ошибки и проверь исправления.', undefined, lang),
    t('2. Запусти скилл `{review}` для изменений этой задачи. Дождись результата, проверь замечания и исправь подтверждённые ошибки.', { review }, lang),
    t('3. Только если при разборе ревью изменились файлы задачи, повтори тестирование из шага 1 на итоговой версии. Не запускай ревью повторно.', undefined, lang),
    t('Сообщи результаты тестов и ревью. Если какой-то шаг выполнить не удалось, укажи причину и не отмечай задачу готовой.', undefined, lang),
  ].join('\n');
}

export function isAutoRunPrompt(prompt: string, agent: LaunchAgent): boolean {
  return LANGS.some((lang) => prompt.endsWith(autoRunInstructions(agent, lang)));
}
