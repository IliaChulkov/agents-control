import { t } from '../i18n.ts';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { LaunchAgent, LaunchOptions, LaunchTemplate } from '../../../shared/types.ts';
import { useNavigate } from 'react-router';
import { AutoRunCheck } from './AutoRunCheck.tsx';
import { ApiError, api } from '../api.ts';
import { useArmed } from '../hooks.ts';
import { useAppState } from '../store.ts';
import { radioArrow, useModalLock } from '../hotkeys.ts';
import { showToast } from '../toast.ts';
import { isTouch } from '../viewport.ts';
import { ChatInput } from './ChatInput.tsx';
import { VoiceButton, useVoiceInput } from './VoiceButton.tsx';
import { AttachButton, AttachStrip, useImageAttach } from './ImageAttach.tsx';
import { commandPreview, defaultEffort, defaultModel, launchChoice, modelChips, needsEffort, templateChoice } from '../launchModel.ts';

export { commandPreview, modelChips, needsEffort };

const LAUNCH_WAIT_MS = 45_000;

export const AGENT_LABEL: Record<LaunchAgent, string> = { claude: 'Claude Code', codex: 'Codex', kilo: 'Kilo' };

export function agentChips(opts: LaunchOptions): { id: string; label: string }[] {
  return (['claude', 'codex', 'kilo'] as LaunchAgent[])
    .filter((a) => a !== 'kilo' || (opts.agents.kilo?.models.length ?? 0) > 0)
    .map((a) => ({ id: a, label: AGENT_LABEL[a] }));
}

/** Agent, model and effort a form opens with. Without `launch.<agent>.model` in config.json the model is the CLI default. */
export function initialChoice(opts: LaunchOptions | null): { agent: LaunchAgent; model: string; effort: string } {
  const agent = opts?.defaults.agent ?? 'claude';
  const o = opts?.agents[agent];
  return { agent, model: defaultModel(o), effort: defaultEffort(o) };
}

export function ChipGroup({
  label,
  value,
  options,
  onChange,
  testid,
}: {
  label: string;
  value: string;
  options: { id: string; label: string; title?: string }[];
  onChange: (id: string) => void;
  testid: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const labelId = useId();
  const current = Math.max(
    0,
    options.findIndex((o) => o.id === value),
  );

  const move = (e: ReactKeyboardEvent<HTMLButtonElement>, i: number) => {
    const next = radioArrow(e, i, options.length);
    if (next < 0) return;
    onChange(options[next].id);
    refs.current[next]?.focus();
  };

  return (
    <div className="lf-row">
      <span className="lf-label" id={labelId}>
        {label}
      </span>
      <div className="lf-chips" role="radiogroup" aria-labelledby={labelId} data-testid={testid}>
        {options.map((o, i) => (
          <button
            key={o.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={o.id === value}
            tabIndex={i === current ? 0 : -1}
            className={o.id === value ? 'fchip is-on' : 'fchip'}
            title={o.title}
            onClick={() => onChange(o.id)}
            onKeyDown={(e) => move(e, i)}
            data-testid={`${testid}-${o.id}`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export const QUICK_HINT = '⌥M medium, ⌥H high, ⌥S sonnet';
export const PROMPT_HINT = t('⌥T или Enter на выборе ведут к задаче');

export function jumpToPrompt(e: ReactKeyboardEvent, el: HTMLTextAreaElement | null): boolean {
  if (!el || e.metaKey || e.ctrlKey || e.shiftKey || e.nativeEvent.isComposing) return false;
  const target = e.target as HTMLElement;
  const byAlt = e.altKey && e.code === 'KeyT';
  const byEnter = !e.altKey && e.key === 'Enter' && (!!target.closest('[role="radiogroup"]') || (target.tagName === 'INPUT' && (target as HTMLInputElement).type === 'text'));
  if (!byAlt && !byEnter) return false;
  e.preventDefault();
  e.stopPropagation();
  el.focus();
  el.setSelectionRange(el.value.length, el.value.length);
  return true;
}

const QUICK_EFFORT: Record<string, string> = { KeyM: 'medium', KeyH: 'high' };
const QUICK_TITLE: Record<string, string> = { medium: '⌥M', high: '⌥H' };

export function effortChips(efforts: string[]): { id: string; label: string; title?: string }[] {
  return efforts.map((x) => ({ id: x, label: x, title: QUICK_TITLE[x] }));
}

function sonnetOf(opts: LaunchOptions): { id: string } | undefined {
  return opts.agents.claude?.models.find((m) => /sonnet/i.test(m.id));
}

export function quickPick(
  e: ReactKeyboardEvent,
  opts: LaunchOptions | null,
  agent: LaunchAgent,
  set: { agent: (a: LaunchAgent) => void; model: (m: string) => void; effort: (x: string) => void },
): boolean {
  if (!opts || !e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return false;
  const effort = QUICK_EFFORT[e.code];
  if (!effort && e.code !== 'KeyS') return false;
  e.preventDefault();
  e.stopPropagation();
  if (effort) {
    if (opts.agents[agent]?.efforts.includes(effort)) set.effort(effort);
  } else {
    const sonnet = sonnetOf(opts);
    if (!sonnet) return true;
    if (agent !== 'claude') set.agent('claude');
    set.model(sonnet.id);
  }
  const group = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[role="radiogroup"]');
  if (group) window.requestAnimationFrame(() => group.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());
  return true;
}

export function worktreeError(message: string): string {
  if (message.includes('not a git repository')) return t('Worktree не создать: папка не git-репозиторий');
  if (message.includes('folder already exists')) return t('Worktree не создать: папка уже есть{tail}', { tail: message.slice(message.lastIndexOf(':')) });
  if (message.includes('bad branch name')) return t('Worktree не создать: плохое имя ветки. Можно буквы, цифры, точку, дефис, подчеркивание и /');
  if (message.includes('git worktree add failed')) return t('git worktree add не сработал. Возможно, ветка уже открыта в другом worktree');
  return message;
}

let cached: LaunchOptions | null = null;

export function cachedLaunchOptions(): LaunchOptions | null {
  return cached;
}

export async function loadLaunchOptions(): Promise<LaunchOptions> {
  const o = await api.launchOptions();
  cached = o;
  return o;
}

export function prefetchLaunchOptions(): void {
  api
    .launchOptions()
    .then((o) => {
      cached = o;
    })
    .catch(() => undefined);
}

export interface LaunchInitial {
  cwd: string;
  prompt: string;
  name: string;
  autoRun?: boolean;
  onLaunched?: (cardId: string | null) => void;
}

export function LaunchForm({ onClose, column, initial, quick = false }: { onClose: () => void; column?: { id: number; name: string; cwd: string | null }; initial?: LaunchInitial; quick?: boolean }) {
  const initialDir = initial?.cwd ?? column?.cwd ?? null;
  const [opts, setOpts] = useState<LaunchOptions | null>(cached);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dir, setDir] = useState(initialDir ?? cached?.defaults.cwd ?? '');
  const [picked, setPicked] = useState<string[]>(initialDir ? [initialDir] : []);
  const [picking, setPicking] = useState<string | null>(null);
  const [agent, setAgent] = useState<LaunchAgent>(() => initialChoice(cached).agent);
  const [model, setModel] = useState(() => initialChoice(cached).model);
  const [effort, setEffort] = useState(() => initialChoice(cached).effort);
  const [name, setName] = useState(initial?.name.slice(0, 40) ?? '');
  const [prompt, setPrompt] = useState(initial?.prompt ?? '');
  const [autoRun, setAutoRun] = useState(initial?.autoRun ?? false);
  const [worktree, setWorktree] = useState(false);
  const [branch, setBranch] = useState('');
  const [tplId, setTplId] = useState<number | null>(null);
  const [tplName, setTplName] = useState<string | null>(null);
  const [tplColumn, setTplColumn] = useState(!!column);
  const [tplArmed, tplArm, tplDisarm] = useArmed();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const boxRef = useRef<HTMLFormElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const voice = useVoiceInput({ inputRef: promptRef, onChange: setPrompt, onError: setError, modal: true, hotkey: false });
  const restoreRef = useRef<HTMLElement | null>(null);
  const att = useImageAttach();
  const nameId = useId();
  const promptId = useId();
  useModalLock(true);

  useEffect(() => {
    restoreRef.current = document.activeElement as HTMLElement | null;
    let dead = false;
    const hadCache = cached !== null;
    api
      .launchOptions()
      .then((o) => {
        cached = o;
        if (dead) return;
        setOpts(o);
        if (hadCache) return;
        setDir(initialDir ?? o.defaults.cwd);
        const first = initialChoice(o);
        setAgent(first.agent);
        setModel(first.model);
        setEffort(first.effort);
      })
      .catch((e) => {
        if (!dead) setLoadError(e instanceof ApiError ? e.message : t('Не удалось загрузить настройки'));
      });
    return () => {
      dead = true;
      restoreRef.current?.focus?.();
    };
  }, []);

  const ready = opts !== null;
  useLayoutEffect(() => {
    if (!ready) return;
    boxRef.current?.querySelector<HTMLButtonElement>('[role="radio"][tabindex="0"]')?.focus();
  }, [ready]);

  const quickDone = useRef(false);
  useEffect(() => {
    if (!quick || !opts || quickDone.current) return;
    quickDone.current = true;
    const sonnet = sonnetOf(opts);
    if (sonnet) {
      setAgent('claude');
      setModel(sonnet.id);
      if (opts.agents.claude?.efforts.includes('medium')) setEffort('medium');
    }
    window.setTimeout(() => promptRef.current?.focus(), 0);
  }, [quick, opts]);

  const agentOpts = opts?.agents[agent];
  const cwd = dir;
  const dirName = cwd.replace(/\/+$/, '').split('/').pop() || cwd;
  const autoName = `${agent === 'claude' ? 'cc' : agent} ${dirName}`;

  const preview = useMemo(() => commandPreview(agent, model, effort), [agent, model, effort]);

  const pickAgent = (id: string) => {
    const a = id as LaunchAgent;
    setAgent(a);
    const o = opts?.agents[a];
    if (o) {
      setModel(defaultModel(o));
      setEffort(defaultEffort(o));
    }
  };

  const templates = (opts?.templates ?? []).filter((t) => t.columnId == null || t.columnId === column?.id);
  const setTemplates = (list: LaunchTemplate[]) => {
    if (cached) cached = { ...cached, templates: list };
    setOpts((o) => (o ? { ...o, templates: list } : o));
  };

  const applyTemplate = (t: LaunchTemplate) => {
    tplDisarm();
    if (tplId === t.id) {
      setTplId(null);
      return;
    }
    setTplId(t.id);
    setPrompt(t.prompt);
    setWorktree(t.worktree);
    setAutoRun(t.autoRun);
    const a = t.agent && (opts?.agents[t.agent]?.models.length || opts?.agents[t.agent]?.cliDefault) ? t.agent : agent;
    const o = opts?.agents[a];
    if (a !== agent) setAgent(a);
    if (o) {
      const picked = templateChoice(t, o, a !== agent, { model, effort });
      setModel(picked.model);
      setEffort(picked.effort);
    }
    window.setTimeout(() => promptRef.current?.focus(), 0);
  };

  const saveTemplate = async () => {
    const title = (tplName ?? '').trim();
    if (!title) return;
    setError(null);
    try {
      const choice = launchChoice(opts, agent, model, effort);
      const list = await api.saveTemplate({ name: title, prompt: prompt.trim(), agent, model: choice.model || null, effort: choice.effort || null, worktree, autoRun, columnId: tplColumn && column ? column.id : null });
      setTemplates(list);
      setTplId(list.find((t) => t.name.toLowerCase() === title.toLowerCase() && t.columnId === (tplColumn && column ? column.id : null))?.id ?? null);
      setTplName(null);
      showToast(t('Шаблон «{name}» сохранен', { name: title }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('Не удалось сохранить шаблон'));
    }
  };

  const removeTemplate = async () => {
    if (tplId == null) return;
    if (!tplArmed) {
      tplArm();
      return;
    }
    tplDisarm();
    try {
      setTemplates(await api.deleteTemplate(tplId));
      setTplId(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('Не удалось удалить шаблон'));
    }
  };

  const pickDir = async (root: string) => {
    setPicking(root);
    setError(null);
    try {
      const r = await api.pickDir(root);
      if (r.path) {
        const path = r.path;
        setPicked((list) => (list.includes(path) ? list : [...list, path]));
        setDir(path);
        window.setTimeout(() => boxRef.current?.querySelector<HTMLButtonElement>('[data-testid="launch-dir"] [aria-checked="true"]')?.focus(), 0);
      }
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 409 ? t('Окно выбора папки уже открыто') : e instanceof ApiError ? e.message : t('Не удалось открыть выбор папки'),
      );
    } finally {
      setPicking(null);
    }
  };

  const navigate = useNavigate();
  const { cards } = useAppState();
  const [launched, setLaunched] = useState<{ tab: string; agent: LaunchAgent; name: string } | null>(null);
  const opened = launched
    ? Object.values(cards).find((c) => c.agtermSessionId === launched.tab && (launched.agent !== 'claude' || !c.id.startsWith('agterm:')))
    : undefined;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const openedId = opened?.id ?? null;
  const launchedRef = useRef(initial?.onLaunched);
  launchedRef.current = initial?.onLaunched;
  useEffect(() => {
    if (!openedId) return;
    launchedRef.current?.(openedId);
    closeRef.current();
    navigate(`/cards/${encodeURIComponent(openedId)}`);
  }, [openedId, navigate]);
  useEffect(() => {
    if (!launched) return;
    const timer = window.setTimeout(() => {
      showToast(t('Запущено: {name}. Карточка появится на доске, когда сессия стартует', { name: launched.name }));
      closeRef.current();
    }, LAUNCH_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [launched]);

  const submit = async () => {
    if (busy || !opts || launched) return;
    if (!cwd) {
      setError(t('Укажи папку'));
      return;
    }
    if (!model || (needsEffort(opts, agent, model) && !effort)) {
      setError(t('Выбери модель и effort'));
      return;
    }
    if (att.pending) {
      setError(t('Картинка еще загружается, секунду'));
      return;
    }
    if (autoRun && !prompt.trim() && !att.ids.length) {
      setError(t('Для автовыполнения опиши задачу или прикрепи скриншот'));
      promptRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api.launch({
        cwd,
        agent,
        ...launchChoice(opts, agent, model, effort),
        ...(name.trim() ? { name: name.trim() } : {}),
        ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
        ...(att.ids.length ? { images: att.ids } : {}),
        ...(column ? { columnId: column.id } : {}),
        ...(autoRun ? { autoRun } : {}),
        ...(worktree ? { worktree: true, ...(branch.trim() ? { branch: branch.trim() } : {}) } : {}),
      });
      setLaunched({ tab: r.agtermSessionId, agent: r.agent, name: r.name });
      initial?.onLaunched?.(null);
    } catch (e) {
      setError(e instanceof ApiError && e.message.startsWith('worktree:') ? worktreeError(e.message) : e instanceof ApiError && e.status === 409 ? t('agterm не запущен') : e instanceof ApiError ? e.message : t('Не удалось запустить'));
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLFormElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (quickPick(e, opts, agent, { agent: pickAgent, model: setModel, effort: setEffort })) return;
    if (jumpToPrompt(e, promptRef.current)) return;
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
      return;
    }
    if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
      e.preventDefault();
      return;
    }
    if (e.key === 'Tab' && boxRef.current) {
      const items = [...boxRef.current.querySelectorAll<HTMLElement>('button:not(:disabled), input, textarea, [tabindex="0"]')].filter(
        (el) => el.tabIndex >= 0 && el.offsetParent !== null,
      );
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  return (
    <div className="lf-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()} data-testid="launch-overlay">
      <form
        ref={boxRef}
        className={att.dragging ? 'lf is-drop' : 'lf'}
        role="dialog"
        aria-modal="true"
        aria-label={t('Новая сессия агента')}
        onKeyDown={onKeyDown}
        onPaste={launched ? undefined : att.onPaste}
        {...(launched ? {} : att.dropProps)}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        data-testid="launch-form"
      >
        <div className="lf-head">
          <span className="lf-title">{column ? t('Новая сессия в колонке «{name}»', { name: column.name }) : t('Новая сессия')}</span>
          <button type="button" className="lf-x" aria-label={t('Закрыть')} onClick={onClose} tabIndex={-1}>
            ×
          </button>
        </div>

        {launched ? (
          <div className="lf-wait" data-testid="launch-waiting">
            <span className="adot adot-running" />
            <span>{t('Запустил «{name}», открою карточку, как только сессия стартует', { name: launched.name })}</span>
            <button type="button" className="btn btn-sm" onClick={onClose} data-testid="launch-wait-close">
              {t('Не ждать')}
            </button>
          </div>
        ) : !opts ? (
          <div className="empty">{loadError ?? t('Загрузка')}</div>
        ) : (
          <>
            {!opts.agterm && <div className="dside-warn">{t('agterm сейчас не запущен, сессию создать не получится')}</div>}
            {templates.length > 0 && (
              <div className="lf-row">
                <span className="lf-label">{t('Шаблон')}</span>
                <div className="lf-chips" role="group" aria-label={t('Шаблон запуска')} data-testid="launch-templates">
                  {templates.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      className={tpl.id === tplId ? 'fchip is-on' : 'fchip'}
                      aria-pressed={tpl.id === tplId}
                      onClick={() => applyTemplate(tpl)}
                      title={[tpl.columnId != null ? t('шаблон этой колонки') : t('общий шаблон'), tpl.worktree ? t('в новом worktree') : '', tpl.autoRun ? t('Автовыполнение') : '', tpl.prompt].filter(Boolean).join('\n')}
                      data-testid={`launch-template-${tpl.id}`}
                    >
                      {tpl.name}
                    </button>
                  ))}
                  {tplId != null && (
                    <button type="button" className="linkbtn" onClick={() => void removeTemplate()} data-testid="launch-template-delete">
                      {tplArmed ? t('точно удалить?') : t('удалить шаблон')}
                    </button>
                  )}
                </div>
              </div>
            )}
            <ChipGroup
              label={t('Папка')}
              value={dir}
              options={[...opts.dirs, ...picked.filter((p) => !opts.dirs.includes(p))].map((d) => ({
                id: d,
                label: d.replace(/\/+$/, '').split('/').pop() || d,
                title: d,
              }))}
              onChange={setDir}
              testid="launch-dir"
            />
            {opts.pickRoots.length > 0 && !isTouch() && (
              <div className="lf-row">
                <span className="lf-label" />
                <div className="lf-pick">
                  {opts.pickRoots.map((root) => (
                    <button
                      key={root}
                      type="button"
                      className="btn btn-sm"
                      disabled={picking !== null}
                      onClick={() => void pickDir(root)}
                      title={t('Открыть окно выбора папки, начиная с {root}', { root })}
                      data-testid={`launch-pick-${root.split('/').pop()}`}
                    >
                      {t('Выбрать в {name}', { name: root.split('/').pop() ?? '' })}
                    </button>
                  ))}
                  {picking && <span className="sub">{t('выбери папку в окне Finder')}</span>}
                </div>
              </div>
            )}
            <ChipGroup
              label={t('Агент')}
              value={agent}
              options={agentChips(opts)}
              onChange={pickAgent}
              testid="launch-agent"
            />
            {agentOpts && (agentOpts.models.length > 0 || agentOpts.cliDefault) && (
              <ChipGroup
                label={t('Модель')}
                value={model}
                options={modelChips(agent, agentOpts)}
                onChange={setModel}
                testid="launch-model"
              />
            )}
            {agentOpts && needsEffort(opts, agent, model) && (
              <ChipGroup
                label="Effort"
                value={effort}
                options={effortChips(agentOpts.efforts)}
                onChange={setEffort}
                testid="launch-effort"
              />
            )}
            <div className="lf-row">
              <label className="lf-label" htmlFor={nameId}>
                {t('Вкладка')}
              </label>
              <input
                id={nameId}
                className="input lf-input"
                enterKeyHint="next"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                placeholder={autoName}
                value={name}
                maxLength={40}
                onChange={(e) => setName(e.target.value)}
                data-testid="launch-name"
              />
            </div>
            <div className="lf-row lf-row-top">
              <label className="lf-label" htmlFor={promptId}>
                {t('Задача')}
              </label>
              <ChatInput
                id={promptId}
                inputRef={promptRef}
                source={agent !== 'kilo' && cwd ? { cwd, agent } : null}
                history={false}
                grow={false}
                wrapClassName="lf-input"
                className="input lf-prompt"
                rows={3}
                placeholder={agent === 'claude' ? t('Необязательно: первое сообщение агенту, / команды') : agent === 'codex' ? t('Необязательно: первое сообщение агенту, $ команды') : t('Необязательно: первое сообщение агенту')}
                value={prompt}
                onChange={setPrompt}
                testid="launch-prompt"
              />
            </div>
            <div className="lf-row">
              <span className="lf-label" />
              <AutoRunCheck checked={autoRun} onChange={setAutoRun} testid="launch-auto-run" />
            </div>
            <div className="lf-row">
              <span className="lf-label">Worktree</span>
              <div className="lf-wt">
                <label className="pb-set-check" title={t('git worktree add: отдельная папка и ветка, чтобы агенты в одном репо не мешали друг другу')}>
                  <input type="checkbox" checked={worktree} onChange={(e) => setWorktree(e.target.checked)} data-testid="launch-worktree" />
                  <span>{t('в новом worktree')}</span>
                </label>
                {worktree && (
                  <>
                    <input
                      className="input lf-branch"
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck={false}
                      value={branch}
                      maxLength={80}
                      placeholder={t('ветка, пусто: agc/дата-время')}
                      aria-label={t('Ветка worktree')}
                      onChange={(e) => setBranch(e.target.value)}
                      data-testid="launch-branch"
                    />
                    <span className="sub">
                      {t('папка появится рядом с основным репо, с суффиксом -{suffix}', { suffix: branch.trim() ? branch.trim().replace(/[^\w.-]+/g, '-') : t('agc-дата-время') })}
                    </span>
                  </>
                )}
              </div>
            </div>
            <div className="lf-row lf-row-top">
              <span className="lf-label">{t('Скриншоты')}</span>
              <div className="sf-ctx">
                <AttachStrip items={att.items} onRemove={att.remove} testid="launch-images" />
                <span className="sub">
                  {att.hint ?? (att.items.length ? t('агент получит их в первом сообщении') : t('⌘V в любом поле формы или перетащи файл'))} <AttachButton onFiles={att.add} testid="launch-attach" />
                </span>
              </div>
            </div>
            <div className="lf-cmd" title={t('Так агент будет запущен во вкладке agterm')}>
              <code>{preview}</code>
            </div>
            <div className="lf-foot">
              <span className="sub">{t('←→ выбирают, ↑↓ и Tab переходят, {quick}, {prompt}, ⌘Enter запускает, Shift+Enter новая строка, Esc закрывает', { quick: QUICK_HINT, prompt: PROMPT_HINT })}</span>
              <VoiceButton voice={voice} testid="launch-voice" />
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !opts.agterm} data-testid="launch-submit">
                {busy ? t('Запускаю') : t('Запустить')}
              </button>
            </div>
            <div className="lf-tpl">
              {tplName == null ? (
                <button type="button" className="linkbtn" onClick={() => setTplName(templates.find((t) => t.id === tplId)?.name ?? '')} data-testid="launch-template-new">
                  {t('Сохранить как шаблон')}
                </button>
              ) : (
                <>
                  <input
                    className="input lf-branch"
                    autoFocus
                    enterKeyHint="done"
                    value={tplName}
                    maxLength={40}
                    placeholder={t('Название шаблона')}
                    aria-label={t('Название шаблона')}
                    onChange={(e) => setTplName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        e.stopPropagation();
                        void saveTemplate();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        setTplName(null);
                      }
                    }}
                    data-testid="launch-template-name"
                  />
                  {column && (
                    <label className="pb-set-check">
                      <input type="checkbox" checked={tplColumn} onChange={(e) => setTplColumn(e.target.checked)} data-testid="launch-template-column" />
                      <span>{t('только для колонки «{name}»', { name: column.name })}</span>
                    </label>
                  )}
                  <button type="button" className="btn btn-sm" disabled={!tplName.trim()} onClick={() => void saveTemplate()} data-testid="launch-template-save">
                    {t('Сохранить')}
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => setTplName(null)}>
                    {t('Отмена')}
                  </button>
                  <span className="sub">{t('в шаблон попадут задача, агент, модель, effort, worktree и автовыполнение')}</span>
                </>
              )}
            </div>
            {error && <div className="sent-err">{error}</div>}
          </>
        )}
      </form>
    </div>
  );
}
