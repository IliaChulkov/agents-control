import { t } from '../i18n.ts';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { ApiError, api } from '../api.ts';
import { useHotkeys } from '../hotkeys.ts';
import { Icon } from './Icon.tsx';

export type VoiceState = 'idle' | 'starting' | 'recording' | 'transcribing';

export interface VoiceInput {
  available: boolean;
  state: VoiceState;
  seconds: number;
  toggle: () => void;
  cancel: () => void;
  hotkey: boolean;
}

const MAX_SECONDS = 300;
const MIME_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/ogg;codecs=opus'];

let serverVoice: Promise<boolean> | null = null;

function loadServerVoice(): Promise<boolean> {
  serverVoice ??= api.health().then(
    (h) => h.voice === true,
    () => {
      serverVoice = null;
      return false;
    },
  );
  return serverVoice;
}

function canRecord(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';
}

function pickMime(): string {
  return MIME_TYPES.find((m) => MediaRecorder.isTypeSupported?.(m)) ?? '';
}

export function insertText(value: string, start: number, end: number, piece: string): { text: string; caret: number } {
  const before = value.slice(0, start);
  const after = value.slice(end);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const trail = after && !/^\s/.test(after) ? ' ' : '';
  const head = before + lead + piece + trail;
  return { text: head + after, caret: head.length };
}

function micError(e: unknown): string {
  const name = (e as { name?: string } | null)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return t('Нет доступа к микрофону: разреши его в браузере');
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return t('Микрофон не найден');
  if (name === 'NotReadableError') return t('Микрофон занят другим приложением');
  return t('Микрофон не включился');
}

function serverError(e: unknown): string {
  if (!(e instanceof ApiError)) return t('Сервер не ответил, текст не распознан');
  if (e.status === 413) return t('Запись слишком длинная');
  if (e.status === 504 && e.message.includes('timed out')) return t('Распознавание не успело, запиши короче');
  if (e.status === 503 && e.message.includes('busy')) return t('Распознавание занято, попробуй через минуту');
  if (e.status === 503 && e.message.includes('not available')) return t('Распознавание на сервере выключено');
  if (e.status === 502 && e.message.includes('whisper')) return t('Не распознал: {error}', { error: e.message });
  if (e.status >= 502 && e.status <= 504) return t('Компьютер не отвечает, текст не распознан');
  if (e.status === 400) return t('Сервер не смог прочитать запись');
  return t('Не распознал: {error}', { error: e.message });
}

export function useVoiceInput({
  inputRef,
  onChange,
  onError,
  resetKey,
  hotkey = true,
  modal = false,
}: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onChange: (value: string) => void;
  onError: (message: string | null) => void;
  resetKey?: string;
  hotkey?: boolean;
  modal?: boolean;
}): VoiceInput {
  const [server, setServer] = useState(false);
  const [state, setState] = useState<VoiceState>('idle');
  const [seconds, setSeconds] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const abort = useRef<AbortController | null>(null);
  const run = useRef(0);
  const live = useRef({ onChange, onError });
  live.current = { onChange, onError };

  useEffect(() => {
    let dead = false;
    if (canRecord()) void loadServerVoice().then((v) => !dead && setServer(v));
    return () => {
      dead = true;
    };
  }, []);

  const release = useCallback(() => {
    window.clearInterval(timer.current);
    timer.current = undefined;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }, []);

  const reset = useCallback(() => {
    run.current++;
    const rec = recorder.current;
    recorder.current = null;
    if (rec && rec.state !== 'inactive') rec.stop();
    abort.current?.abort();
    abort.current = null;
    release();
    setState('idle');
    setSeconds(0);
  }, [release]);

  useEffect(() => reset, [reset, resetKey]);

  const insert = (piece: string) => {
    const el = inputRef.current;
    const value = el?.value ?? '';
    const start = el ? el.selectionStart : value.length;
    const end = el ? el.selectionEnd : value.length;
    const next = insertText(value, start, end, piece);
    live.current.onChange(next.text);
    window.requestAnimationFrame(() => {
      const node = inputRef.current;
      if (!node) return;
      if (!window.matchMedia('(pointer: coarse)').matches) node.focus();
      node.setSelectionRange(next.caret, next.caret);
    });
  };

  const recognize = async (blob: Blob, id: number) => {
    if (blob.size < 200) {
      setState('idle');
      live.current.onError(t('Запись пустая, попробуй еще раз'));
      return;
    }
    setState('transcribing');
    const ac = new AbortController();
    abort.current = ac;
    try {
      const { text } = await api.transcribe(blob, ac.signal);
      if (id !== run.current) return;
      if (text) insert(text);
      else live.current.onError(t('Ничего не распознал'));
    } catch (e) {
      if (id !== run.current || ac.signal.aborted) return;
      live.current.onError(serverError(e));
    } finally {
      if (id === run.current) {
        abort.current = null;
        setState('idle');
      }
    }
  };

  const start = async () => {
    live.current.onError(null);
    const id = ++run.current;
    setState('starting');
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      if (id === run.current) {
        setState('idle');
        live.current.onError(micError(e));
      }
      return;
    }
    if (id !== run.current) {
      media.getTracks().forEach((t) => t.stop());
      return;
    }
    const mime = pickMime();
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(media, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined);
    } catch {
      media.getTracks().forEach((t) => t.stop());
      setState('idle');
      live.current.onError(t('Браузер не умеет записывать звук'));
      return;
    }
    stream.current = media;
    recorder.current = rec;
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    rec.onstop = () => {
      release();
      if (id !== run.current) return;
      recorder.current = null;
      void recognize(new Blob(chunks, { type: rec.mimeType || mime || 'audio/webm' }), id);
    };
    rec.onerror = () => {
      if (id !== run.current) return;
      reset();
      live.current.onError(t('Запись прервалась'));
    };
    rec.start();
    const began = Date.now();
    setSeconds(0);
    setState('recording');
    timer.current = window.setInterval(() => {
      const s = Math.floor((Date.now() - began) / 1000);
      setSeconds(s);
      if (s >= MAX_SECONDS && rec.state === 'recording') rec.stop();
    }, 250);
  };

  const stop = () => {
    const rec = recorder.current;
    if (rec && rec.state === 'recording') rec.stop();
  };

  const available = server;
  const toggle = () => {
    if (!available) return;
    if (state === 'idle') void start();
    else if (state === 'recording') stop();
  };

  useHotkeys([{ keys: 'alt+m', typing: true, once: true, modal, when: hotkey && available, run: toggle }]);

  return { available, state, seconds, toggle, cancel: reset, hotkey };
}

function clock(s: number): string {
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function VoiceButton({ voice, testid }: { voice: VoiceInput; testid: string }) {
  if (!voice.available) return null;
  const { state } = voice;
  const recording = state === 'recording';
  const label = recording ? t('Остановить запись и распознать') : state === 'transcribing' ? t('Распознаю речь') : t('Надиктовать текст');
  return (
    <span className={`voice is-${state}`} data-testid={`${testid}-box`}>
      {recording && (
        <span className="voice-rec" role="status" data-testid={`${testid}-timer`}>
          <span className="voice-dot" aria-hidden="true" />
          {clock(voice.seconds)}
        </span>
      )}
      {state === 'transcribing' && (
        <span className="voice-rec sub" role="status">
          {t('распознаю')}
        </span>
      )}
      {state !== 'idle' && (
        <button type="button" className="icon-btn" onClick={voice.cancel} title={t('Отменить, текст не вставится')} aria-label={t('Отменить голосовой ввод')} data-testid={`${testid}-cancel`}>
          <Icon name="close" />
        </button>
      )}
      <button
        type="button"
        className="icon-btn voice-btn"
        onClick={voice.toggle}
        disabled={state === 'starting' || state === 'transcribing'}
        aria-pressed={recording}
        aria-label={label}
        aria-keyshortcuts={voice.hotkey ? 'Alt+M' : undefined}
        title={voice.hotkey ? `${label} (⌥M)` : label}
        data-testid={testid}
      >
        {state === 'transcribing' || state === 'starting' ? <span className="voice-spin" aria-hidden="true" /> : <Icon name={recording ? 'stop' : 'mic'} />}
      </button>
    </span>
  );
}
