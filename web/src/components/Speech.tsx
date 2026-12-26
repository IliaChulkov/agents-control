import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ApiError, api } from '../api.ts';
import { t } from '../i18n.ts';
import { useAppState } from '../store.ts';
import { speechClips, speechParts } from '../speech.ts';
import { showToast } from '../toast.ts';
import { Icon } from './Icon.tsx';

const SILENCE = 'data:audio/wav;base64,UklGRnQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YVAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==';
const SpeechContext = createContext<{ id?: string; listen: (id: string, text: string) => void } | null>(null);

export function SpeechButton({ text }: { text: string }) {
  const id = useId();
  const speech = useContext(SpeechContext);
  if (!speech || !text.trim()) return null;
  const active = speech.id === id;
  const label = active ? t('Остановить озвучку') : t('Озвучить ответ через OpenAI');
  return (
    <button type="button" className="speech-button" title={label} aria-label={label} aria-pressed={active} data-testid="speech-button" onClick={() => speech.listen(id, text)}>
      <Icon name="speaker" />
    </button>
  );
}

function speechError(e: unknown) {
  if (e instanceof ApiError) {
    if (e.message === 'speech access denied') return t('Проверь ключ OpenAI и доступ к Realtime API на Mac');
    if (e.message === 'speech disabled') return t('Озвучка отключена на Mac');
    if (e.message === 'speech rate limited') return t('Достигнут лимит OpenAI. Попробуй позже');
  }
  return t('Не удалось озвучить ответ. Попробуй ещё раз');
}

function createPlayer(id: string, parts: string[]) {
  const audio = new Audio(SILENCE);
  void audio.play().catch(() => {});
  const controller = new AbortController();
  const { signal } = controller;
  const clips = speechClips((index) => api.speech(parts[index], signal), signal);
  function dispose() {
    controller.abort();
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    clips.clear();
  }
  return { id, audio, parts, clips, dispose, signal };
}

type Player = ReturnType<typeof createPlayer>;
const time = (n: number) => Math.floor(n / 60) + ':' + String(Math.floor(n % 60)).padStart(2, '0');

function Controls({ player, close }: { player: Player; close: () => void }) {
  const { audio, parts, clips, signal } = player;
  const [index, setIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const [rate, setRate] = useState(1);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    function failed(reason: unknown) {
      if (!live || signal.aborted) return;
      clips.drop(index);
      setLoading(false);
      setPlaying(false);
      setError(speechError(reason));
    }
    setLoading(true);
    setError('');
    setPlaying(false);
    setPosition(0);
    setDuration(0);
    clips.load(index).then((url) => {
      if (!live || signal.aborted) return;
      audio.src = url;
      audio.playbackRate = audio.defaultPlaybackRate;
      audio.onloadedmetadata = () => setDuration(Number.isFinite(audio.duration) ? audio.duration : 0);
      audio.ontimeupdate = () => setPosition(audio.currentTime);
      audio.onerror = failed;
      audio.onplaying = () => {
        setPlaying(true);
        if (index + 1 < parts.length) void clips.load(index + 1).catch(() => {});
      };
      audio.onpause = () => setPlaying(false);
      audio.onended = () => {
        if (index + 1 < parts.length) setIndex(index + 1);
        else setPlaying(false);
      };
      setLoading(false);
      void audio.play().catch((err) => {
        if (err.name !== 'AbortError' && err.name !== 'NotAllowedError') failed(err);
      });
    }, failed);
    return () => {
      live = false;
      audio.onloadedmetadata = audio.ontimeupdate = audio.onerror = audio.onplaying = audio.onpause = audio.onended = null;
    };
  }, [player, index, attempt]);

  const label = playing ? t('Пауза') : t('Воспроизвести');
  return (
    <div className="speech-player" data-testid="speech-player" role="group" aria-label={t('Озвучка ИИ')}>
      {error ? (
        <>
          <span role="alert">{error}</span>
          <button type="button" className="speech-retry" onClick={() => setAttempt(attempt + 1)}>{t('Повторить')}</button>
        </>
      ) : loading ? <span role="status">{t('Готовлю озвучку…')}</span> : (
        <>
          <button type="button" aria-label={label} onClick={() => {
            if (audio.ended && parts.length > 1) setIndex(0);
            else if (audio.paused) void audio.play().catch(() => showToast(t('Не удалось воспроизвести аудио')));
            else audio.pause();
          }}><Icon name={playing ? 'pause' : 'play'} /></button>
          <div className="speech-progress">
            <span>{t('Озвучка ИИ')}{parts.length > 1 && ' · ' + (index + 1) + '/' + parts.length}</span>
            <input type="range" aria-label={t('Перемотка')} min={0} max={duration} step={0.1} value={position} onKeyDown={(e) => {
              if (e.key.startsWith('Arrow')) e.stopPropagation();
            }} onChange={(e) => {
              audio.currentTime = e.target.valueAsNumber;
              setPosition(audio.currentTime);
            }} />
          </div>
          <span>{time(position)} / {time(duration)}</span>
          <button type="button" aria-label={t('Скорость воспроизведения')} onClick={() => {
            const next = rate === 2 ? 1 : rate + 0.5;
            audio.defaultPlaybackRate = audio.playbackRate = next;
            setRate(next);
          }}>{rate}×</button>
        </>
      )}
      <button type="button" aria-label={t('Закрыть плеер')} onClick={close}><Icon name="close" /></button>
    </div>
  );
}

export function SpeechProvider({ children }: { children: ReactNode }) {
  const { speech: available } = useAppState();
  const [player, setPlayer] = useState<Player | null>(null);
  const active = useRef<Player | null>(null);
  useEffect(() => () => active.current?.dispose(), []);
  useEffect(() => {
    if (!available && active.current) close();
  }, [available]);

  function close() {
    active.current?.dispose();
    active.current = null;
    setPlayer(null);
  }

  function listen(id: string, text: string) {
    if (id === active.current?.id) return close();
    const parts = speechParts(text);
    if (!parts.length) return showToast(t('В ответе нет текста для озвучки'));
    active.current?.dispose();
    active.current = createPlayer(id, parts);
    setPlayer(active.current);
  }

  return (
    <SpeechContext.Provider value={available ? { listen, id: player?.id } : null}>
      {children}
      {player && <Controls key={player.id} player={player} close={close} />}
    </SpeechContext.Provider>
  );
}
