import type { Card, LaunchAgent, LaunchAgentOptions, LaunchOptions, LaunchTemplate } from '../../shared/types.ts';
import { t } from './i18n.ts';

/**
 * Value of the "CLI default" choice in the model row: the agent starts with no model and no effort flags,
 * so its own settings decide. `@` cannot be in a model id.
 */
export const CLI_DEFAULT = '@cli';

export type LaunchMode = 'default' | 'claude' | 'codex' | 'quick';

export function matchesLaunch(card: Pick<Card, 'id' | 'agtermSessionId' | 'dialog'>, launch: { tab: string; agent: LaunchAgent }) {
  return card.agtermSessionId === launch.tab && (launch.agent !== 'claude' || !card.id.startsWith('agterm:') || card.dialog != null);
}

export function sonnetOf(opts: LaunchOptions) {
  return opts.agents.claude?.models.find((m) => /sonnet/i.test(m.id));
}

export function initialChoice(opts: LaunchOptions | null, mode: LaunchMode = 'default'): { agent: LaunchAgent; model: string; effort: string } {
  const agent = mode === 'default' ? opts?.defaults.agent ?? 'claude' : mode === 'quick' ? 'claude' : mode;
  const o = opts?.agents[agent];
  const sonnet = mode === 'quick' && opts ? sonnetOf(opts) : undefined;
  return {
    agent,
    model: sonnet?.id ?? defaultModel(o),
    effort: sonnet && o?.efforts.includes('medium') ? 'medium' : defaultEffort(o),
  };
}

export interface Chip {
  id: string;
  label: string;
  title?: string;
}

/** Model row of a form: the "CLI default" choice first when the agent has it, then the models. */
export function modelChips(agent: LaunchAgent, o: Pick<LaunchAgentOptions, 'models' | 'cliDefault'>): Chip[] {
  const models = o.models.map((m) => ({ id: m.id, label: m.label, title: /sonnet/i.test(m.id) ? `${m.id}, ⌥S` : m.id }));
  if (!o.cliDefault) return models;
  const first = agent === 'codex' ? { id: CLI_DEFAULT, label: t('как в codex'), title: t('codex без -m и effort: модель и effort из настроек Codex') } : { id: CLI_DEFAULT, label: t('как в claude'), title: t('claude без --model и --effort: модель и effort из настроек Claude Code') };
  return [first, ...models];
}

/** Model a form starts with: the one of config.json, else the CLI default, else the first model. */
export function defaultModel(o: LaunchAgentOptions | undefined): string {
  if (!o) return '';
  return o.model ?? (o.cliDefault ? CLI_DEFAULT : (o.models[0]?.id ?? ''));
}

/** Effort a form starts with. It is used only next to a model picked by hand. */
export function defaultEffort(o: LaunchAgentOptions | undefined): string {
  if (!o) return '';
  return o.effort && o.efforts.includes(o.effort) ? o.effort : (o.efforts[0] ?? '');
}

/** The effort row applies: the agent has efforts and the model is picked by hand. */
export function needsEffort(opts: LaunchOptions | null, agent: LaunchAgent, model: string): boolean {
  return model !== CLI_DEFAULT && (opts?.agents[agent]?.efforts.length ?? 0) > 0;
}

export function commandPreview(agent: LaunchAgent, model: string, effort: string): string {
  if (!model) return '';
  if (model === CLI_DEFAULT) return agent;
  if (agent === 'kilo') return `kilo -m ${model}`;
  if (!effort) return '';
  return agent === 'claude' ? `claude --model ${model} --effort ${effort}` : `codex -m ${model} -c model_reasoning_effort="${effort}"`;
}

/** `model` and `effort` of a launch request. The CLI default sends neither. */
export function launchChoice(opts: LaunchOptions | null, agent: LaunchAgent, model: string, effort: string): { model?: string; effort?: string } {
  if (model === CLI_DEFAULT) return {};
  return { model, ...(needsEffort(opts, agent, model) ? { effort } : {}) };
}

/**
 * Model and effort a saved template gives the form. A template saved with the CLI default has no model.
 * A template that names a model the agent no longer has keeps what the form shows (`current`), or the agent defaults after an agent switch.
 */
export function templateChoice(tpl: Pick<LaunchTemplate, 'agent' | 'model' | 'effort'>, o: LaunchAgentOptions, switched: boolean, current: { model: string; effort: string }): { model: string; effort: string } {
  const effort = tpl.effort && o.efforts.includes(tpl.effort) ? tpl.effort : switched ? defaultEffort(o) : current.effort || defaultEffort(o);
  if (tpl.model && o.models.some((m) => m.id === tpl.model)) return { model: tpl.model, effort };
  if (tpl.agent && !tpl.model && o.cliDefault) return { model: CLI_DEFAULT, effort };
  return { model: switched ? defaultModel(o) : current.model, effort };
}

export function backlogMessage(title: string, prompt: string, template?: string) {
  const task = prompt.trim() || title.trim();
  const extra = template?.trim();
  return extra && extra !== task ? { message: [task, extra].filter(Boolean).join('\n\n'), extra } : { message: task, extra: '' };
}
