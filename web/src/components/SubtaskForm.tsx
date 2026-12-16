import { locale, t } from '../i18n.ts';
import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { LaunchAgent, LaunchOptions } from '../../../shared/types.ts';
import { ApiError, api } from '../api.ts';
import { showToast } from '../toast.ts';
import { AutoRunCheck } from './AutoRunCheck.tsx';
import { AttachButton, AttachStrip, useImageAttach } from './ImageAttach.tsx';
import { defaultEffort, defaultModel, launchChoice, modelChips, needsEffort } from '../launchModel.ts';
import { ChipGroup, PROMPT_HINT, QUICK_HINT, agentChips, cachedLaunchOptions, initialChoice, jumpToPrompt, effortChips, loadLaunchOptions, quickPick } from './LaunchForm.tsx';

export function SubtaskForm({ cardId, onDone, kind = 'task' }: { cardId: string; onDone: () => void; kind?: 'task' | 'question' }) {
  const isQuestion = kind === 'question';
  const [opts, setOpts] = useState<LaunchOptions | null>(cachedLaunchOptions());
  const [agent, setAgent] = useState<LaunchAgent>(() => initialChoice(cachedLaunchOptions()).agent);
  const [model, setModel] = useState(() => initialChoice(cachedLaunchOptions()).model);
  const [effort, setEffort] = useState(() => initialChoice(cachedLaunchOptions()).effort);
  const [title, setTitle] = useState('');
  const [task, setTask] = useState('');
  const [context, setContext] = useState('');
  const [autoclose, setAutoclose] = useState(true);
  const [autoRun, setAutoRun] = useState(false);
  const [review, setReview] = useState(false);
  const [briefState, setBriefState] = useState<'loading' | 'summary' | 'fallback' | 'error'>('loading');
  const [briefAt, setBriefAt] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const contextTouched = useRef(false);
  const taskRef = useRef<HTMLTextAreaElement>(null);
  const att = useImageAttach();
  const titleId = useId();
  const taskId = useId();
  const contextId = useId();

  useEffect(() => {
    titleRef.current?.focus();
    let dead = false;
    const hadCache = cachedLaunchOptions() !== null;
    loadLaunchOptions()
      .then((o) => {
        if (dead) return;
        setOpts(o);
        if (hadCache) return;
        const first = initialChoice(o);
        setAgent(first.agent);
        setModel(first.model);
        setEffort(first.effort);
      })
      .catch(() => undefined);
    loadBrief(false, () => dead);
    return () => {
      dead = true;
    };
  }, [cardId]);

  function loadBrief(fresh: boolean, isDead: () => boolean = () => false) {
    setBriefState('loading');
    api
      .brief(cardId, fresh)
      .then((b) => {
        if (isDead()) return;
        if (!contextTouched.current || fresh) setContext(b.context);
        if (fresh) contextTouched.current = false;
        setBriefState(b.source);
        setBriefAt(b.cachedAt);
      })
      .catch(() => {
        if (!isDead()) setBriefState('error');
      });
  }

  const useCodexDefaults = agent === 'codex';
  const agentOpts = useCodexDefaults ? undefined : opts?.agents[agent];

  const pickAgent = (id: string) => {
    const a = id as LaunchAgent;
    setAgent(a);
    const o = opts?.agents[a];
    if (o) {
      setModel(defaultModel(o));
      setEffort(defaultEffort(o));
    }
  };

  const submit = async () => {
    if (busy) return;
    if (!title.trim()) {
      setError(isQuestion ? t('Сформулируй вопрос') : t('Назови подзадачу'));
      titleRef.current?.focus();
      return;
    }
    if (!useCodexDefaults && (!model || (needsEffort(opts, agent, model) && !effort))) {
      setError(t('Выбери модель и effort'));
      return;
    }
    if (att.pending) {
      setError(t('Картинка еще загружается, секунду'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api.subtask(cardId, {
        title: title.trim(),
        agent,
        ...(useCodexDefaults ? {} : launchChoice(opts, agent, model, effort)),
        ...(isQuestion ? { kind: 'question' as const, autoclose: false } : { autoclose }),
        ...(!isQuestion && autoRun ? { autoRun } : {}),
        ...(!isQuestion && !autoRun && review && agent === 'claude' ? { review: true } : {}),
        ...(task.trim() ? { task: task.trim() } : {}),
        ...(context.trim() ? { context: context.trim() } : {}),
        ...(att.ids.length ? { images: att.ids } : {}),
      });
      showToast(isQuestion ? t('Вопрос {id} задан во вкладке {tab}', { id: r.task.extId, tab: r.launch.name }) : t('Подзадача {id} запущена во вкладке {tab}', { id: r.task.extId, tab: r.launch.name }));
      onDone();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 409 ? t('Не получилось: {error}', { error: e.message }) : e instanceof ApiError ? e.message : t('Не удалось запустить'));
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLFormElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onDone();
      return;
    }
    if ((!useCodexDefaults || e.code === 'KeyS') && quickPick(e, opts, agent, { agent: pickAgent, model: setModel, effort: setEffort })) return;
    if (jumpToPrompt(e, taskRef.current)) return;
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
      return;
    }
    if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') e.preventDefault();
  };

  const contextHint =
    briefState === 'loading'
      ? t('собираю выжимку из диалога, пара секунд')
      : briefState === 'summary'
        ? briefAt
          ? t('выжимка из кэша, {time}, можно поправить', { time: new Date(briefAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) })
          : t('выжимка диалога, можно поправить')
        : briefState === 'fallback'
          ? t('автосаммари выключено, взял название, статус и последний ответ')
          : t('выжимку собрать не вышло, напиши сам или оставь пустым');

  return (
    <form
      className={att.dragging ? 'lf sf is-drop' : 'lf sf'}
      onKeyDown={onKeyDown}
      onPaste={att.onPaste}
      {...att.dropProps}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      data-testid={isQuestion ? 'question-form' : 'subtask-form'}
    >
      <div className="lf-row">
        <label className="lf-label" htmlFor={titleId}>
          {isQuestion ? t('Вопрос') : t('Название')}
        </label>
        <input
          id={titleId}
          ref={titleRef}
          className="input lf-input"
          enterKeyHint="next"
          placeholder={isQuestion ? t('Коротко, это будет название вопроса') : t('Коротко, это будет название подзадачи')}
          value={title}
          maxLength={120}
          onChange={(e) => setTitle(e.target.value)}
          data-testid="subtask-title"
        />
      </div>
      <div className="lf-row lf-row-top">
        <label className="lf-label" htmlFor={taskId}>
          {isQuestion ? t('Подробнее') : t('Что сделать')}
        </label>
        <textarea
          ref={taskRef}
          id={taskId}
          className="input lf-input lf-prompt"
          rows={3}
          placeholder={isQuestion ? t('Необязательно: детали вопроса, где смотреть') : t('Необязательно: подробности для агента')}
          value={task}
          onChange={(e) => setTask(e.target.value)}
          data-testid="subtask-task"
        />
      </div>
      <div className="lf-row lf-row-top">
        <span className="lf-label">{t('Скриншоты')}</span>
        <div className="sf-ctx">
          <AttachStrip items={att.items} onRemove={att.remove} testid="subtask-images" />
          <span className="sub">
            {att.hint ?? (att.items.length ? (isQuestion ? t('агент откроет их перед ответом') : t('агент откроет их перед работой')) : t('⌘V в любом поле формы или перетащи файл'))} <AttachButton onFiles={att.add} testid="subtask-attach" />
          </span>
        </div>
      </div>
      <div className="lf-row lf-row-top">
        <label className="lf-label" htmlFor={contextId}>
          {t('Контекст')}
        </label>
        <div className="sf-ctx">
          <textarea
            id={contextId}
            className="input lf-input lf-prompt sf-ctx-input"
            rows={6}
            placeholder={briefState === 'loading' ? t('Собираю контекст') : t('Контекст родительской задачи')}
            value={context}
            onChange={(e) => {
              contextTouched.current = true;
              setContext(e.target.value);
            }}
            data-testid="subtask-context"
          />
          <span className={briefState === 'error' ? 'sub sent-err' : 'sub'}>
            {contextHint}
            {briefState !== 'loading' && briefState !== 'fallback' && (
              <>
                {' '}
                <button type="button" className="linkbtn" onClick={() => loadBrief(true)} data-testid="subtask-brief-refresh">
                  {t('собрать заново')}
                </button>
              </>
            )}
          </span>
        </div>
      </div>
      {opts && (
        <>
          <ChipGroup
            label={t('Агент')}
            value={agent}
            options={agentChips(opts)}
            onChange={pickAgent}
            testid="subtask-agent"
          />
          {useCodexDefaults && (
            <div className="lf-row">
              <span className="lf-label" />
              <span className="sub">{t('Модель и effort берутся из настроек Codex.')}</span>
            </div>
          )}
          {agentOpts && (agentOpts.models.length > 0 || agentOpts.cliDefault) && (
            <ChipGroup
              label={t('Модель')}
              value={model}
              options={modelChips(agent, agentOpts)}
              onChange={setModel}
              testid="subtask-model"
            />
          )}
          {agentOpts && needsEffort(opts, agent, model) && (
            <ChipGroup
              label="Effort"
              value={effort}
              options={effortChips(agentOpts.efforts)}
              onChange={setEffort}
              testid="subtask-effort"
            />
          )}
        </>
      )}
      {isQuestion ? (
        <div className="lf-row">
          <span className="lf-label" />
          <span className="sub" data-testid="subtask-question-hint">{t('агент только ответит, код менять не будет. Вкладка не закроется сама, можно переспросить')}</span>
        </div>
      ) : (
        <>
          <div className="lf-row">
            <span className="lf-label" />
            <label className="sf-check">
              <input type="checkbox" checked={autoclose} onChange={(e) => setAutoclose(e.target.checked)} data-testid="subtask-autoclose" />
              <span>{t('Автозакрытие')}</span>
              <span className="sub">{t('вкладка закроется сама, когда агент отметит подзадачу готовой')}</span>
            </label>
          </div>
          <div className="lf-row">
            <span className="lf-label" />
            <AutoRunCheck checked={autoRun} onChange={setAutoRun} testid="subtask-auto-run" />
          </div>
          <div className="lf-row">
            <span className="lf-label" />
            <label className="sf-check">
              <input type="checkbox" checked={autoRun || (review && agent === 'claude')} disabled={autoRun || agent !== 'claude'} onChange={(e) => setReview(e.target.checked)} data-testid="subtask-review" />
              <span>{t('Ревью')}</span>
              <span className="sub">{autoRun ? t('входит в автовыполнение') : agent === 'claude' ? t('после работы агент сам запустит /ag-review и исправит найденные баги в этой же подзадаче') : t('только для Claude Code')}</span>
            </label>
          </div>
        </>
      )}
      <div className="lf-foot">
        <span className="sub">
          {isQuestion ? t('Агент запустится в папке карточки, на доске не появится, вопрос видно в подзадачах.') : t('Агент запустится в папке карточки, на доске не появится, его видно в подзадачах.')}{' '}
          {t('←→ выбирают, ↑↓ переходят, {quick}, {prompt}, ⌘Enter запускает, Shift+Enter новая строка, Esc закрывает', { quick: useCodexDefaults ? '⌥S sonnet' : QUICK_HINT, prompt: PROMPT_HINT })}
        </span>
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || (opts !== null && !opts.agterm)} data-testid="subtask-submit">
          {busy ? t('Запускаю') : isQuestion ? t('Спросить') : t('Запустить')}
        </button>
      </div>
      {error && <div className="sent-err">{error}</div>}
    </form>
  );
}
