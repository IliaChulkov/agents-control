import { useSyncExternalStore } from 'react';
import type { BacklogItem, Card, HomeBoard, StreamEvent, VoteSummary } from '../../shared/types.ts';
import { boardMode } from './boardPrefs.ts';
import { api } from './api.ts';
import { handleCardChange } from './notifications.ts';

export interface AppState {
  cards: Record<string, Card>;
  votes: VoteSummary[];
  home: HomeBoard | null;
  backlog: BacklogItem[];
  all: boolean;
  connected: boolean | null;
  speech: boolean;
  loaded: boolean;
  epoch: number;
  cardRev: Record<string, number>;
  taskRev: Record<number, number>;
  voteRev: Record<string, number>;
}

let state: AppState = {
  cards: {},
  votes: [],
  home: null,
  backlog: [],
  all: typeof window !== 'undefined' && boardMode(new URLSearchParams(window.location?.search)) === 'all',
  connected: null,
  speech: false,
  loaded: false,
  epoch: 0,
  cardRev: {},
  taskRev: {},
  voteRev: {},
};

const listeners = new Set<() => void>();

function set(patch: Partial<AppState>) {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function getState(): AppState {
  return state;
}

export function useAppState(): AppState {
  return useSyncExternalStore(subscribe, getState);
}

function bump<K extends string | number>(rev: Record<K, number>, key: K): Record<K, number> {
  return { ...rev, [key]: (rev[key] || 0) + 1 };
}

export function upsertCard(card: Card) {
  const prev = state.cards[card.id];
  set({ cards: { ...state.cards, [card.id]: card }, cardRev: bump(state.cardRev, card.id) });
  if (state.loaded) handleCardChange(prev, card);
}

let cardsSeq = 0;

async function loadCards() {
  const seq = ++cardsSeq;
  const list = await api.cards(state.all);
  if (seq !== cardsSeq) return;
  const next = Object.fromEntries(list.map((c) => [c.id, c]));
  if (state.loaded) {
    for (const c of list) handleCardChange(state.cards[c.id], c);
  }
  set({ cards: next });
}

let homeRev = 0;

function setHome(home: HomeBoard) {
  homeRev++;
  set({ home });
}

export async function updateHome(run: () => Promise<HomeBoard>) {
  const rev = homeRev;
  const home = await run();
  if (rev === homeRev) setHome(home);
}

let healthSeq = 0;
let healthRetry: number | undefined;

async function refreshSpeech(delay = 2000) {
  const seq = ++healthSeq;
  window.clearTimeout(healthRetry);
  try {
    const health = await api.health();
    if (seq === healthSeq) set({ speech: health.speech === true });
  } catch {
    if (seq === healthSeq) healthRetry = window.setTimeout(() => void refreshSpeech(Math.min(delay * 2, 30000)), delay);
  }
}

async function refreshAll() {
  void refreshSpeech();
  const rev = homeRev;
  const [cards, votes, home, backlog] = await Promise.allSettled([loadCards(), api.votes(), api.home(), api.backlog()]);
  const patch: Partial<AppState> = { loaded: true, epoch: state.epoch + 1 };
  if (votes.status === 'fulfilled') patch.votes = votes.value;
  if (backlog.status === 'fulfilled') patch.backlog = backlog.value;
  if (home.status === 'fulfilled' && rev === homeRev) patch.home = home.value;
  if (cards.status === 'rejected' && !state.loaded) patch.cards = {};
  set(patch);
}

export function setAllMode(all: boolean) {
  if (state.all === all) return;
  set({ all });
  loadCards().catch(() => undefined);
}

function handle(event: StreamEvent) {
  switch (event.type) {
    case 'card.updated':
      upsertCard(event.card);
      break;
    case 'card.removed': {
      if (!state.cards[event.id]) break;
      const next = { ...state.cards };
      delete next[event.id];
      set({ cards: next, cardRev: bump(state.cardRev, event.id) });
      break;
    }
    case 'home.updated':
      setHome(event.home);
      break;
    case 'backlog.updated':
      set({ backlog: event.items });
      break;
    case 'task.updated':
      set({ taskRev: bump(state.taskRev, event.projectId) });
      break;
    case 'vote.updated': {
      const exists = state.votes.some((v) => v.id === event.vote.id);
      const votes = exists
        ? state.votes.map((v) => (v.id === event.vote.id ? event.vote : v))
        : [event.vote, ...state.votes];
      const patch: Partial<AppState> = { votes, voteRev: bump(state.voteRev, event.vote.id) };
      if (event.vote.sessionId) patch.cardRev = bump(state.cardRev, event.vote.sessionId);
      set(patch);
      break;
    }
    case 'vote.removed': {
      const patch: Partial<AppState> = { votes: state.votes.filter((v) => v.id !== event.id), voteRev: bump(state.voteRev, event.id) };
      if (event.sessionId) patch.cardRev = bump(state.cardRev, event.sessionId);
      set(patch);
      break;
    }
    default:
      break;
  }
}

let started = false;
let retryTimer: number | undefined;
let source: EventSource | null = null;
let lastSeen = 0;

const STALE_MS = 50_000;

function connect() {
  const es = new EventSource('/api/stream');
  source = es;
  lastSeen = Date.now();
  es.onopen = () => {
    lastSeen = Date.now();
    set({ connected: true });
    void refreshAll();
  };
  es.addEventListener('ping', () => {
    lastSeen = Date.now();
  });
  es.onmessage = (m) => {
    lastSeen = Date.now();
    let event: StreamEvent;
    try {
      event = JSON.parse(m.data) as StreamEvent;
    } catch {
      return;
    }
    handle(event);
  };
  es.onerror = () => {
    set({ connected: false });
    if (es.readyState === EventSource.CLOSED) {
      es.close();
      window.clearTimeout(retryTimer);
      retryTimer = window.setTimeout(connect, 2000);
    }
  };
}

function checkStale() {
  if (!source || source.readyState === EventSource.CLOSED || Date.now() - lastSeen < STALE_MS) return;
  source.close();
  source = null;
  set({ connected: false });
  window.clearTimeout(retryTimer);
  connect();
}

export function startStream() {
  if (started) return;
  started = true;
  connect();
  window.setInterval(checkStale, 10_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkStale();
  });
}
