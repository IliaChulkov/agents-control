import { t } from '../i18n.ts';
import { useEffect, useState } from 'react';
import type { Card } from '../../../shared/types.ts';
import { api } from '../api.ts';
import { isTyping, useHotkeys } from '../hotkeys.ts';

export function useSuggestionHint(card: Card, inputTestId: string, send: (hint: string) => void) {
  const [used, setUsed] = useState<string | null>(null);
  const [reply, setReply] = useState<{ id: string; at: number; text: string } | null>(null);
  const { id, stoppedAt } = card;
  const available = card.canMessage && !card.busy && !card.queue?.length;
  const codex = card.agent === 'codex' && available && !card.dialog && (!card.attention || card.attention === 'answered');
  const suggestion = card.agent === 'codex' ? (codex && reply?.id === id && reply.at === stoppedAt ? reply.text : null) : card.suggestion;
  const hint = available && suggestion !== used ? suggestion : null;

  useEffect(() => {
    setUsed(null);
    setReply(null);
    if (!codex || !stoppedAt) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void api.suggestion(id, stoppedAt, controller.signal).then(({ suggestion }) => {
        if (!controller.signal.aborted && suggestion) setReply({ id, at: stoppedAt, text: suggestion });
      }).catch(() => undefined);
    }, 250);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [id, stoppedAt, codex, card.busy]);

  useHotkeys([
    {
      keys: 'alt+enter',
      typing: true,
      once: true,
      when: !!hint,
      run: (e) => {
        if (!hint || (isTyping(e.target) && (e.target as HTMLElement).dataset.testid !== inputTestId)) return;
        send(hint);
      },
    },
  ]);

  return { hint, markUsed: setUsed, suggestionFor: codex && stoppedAt ? stoppedAt : undefined };
}

export function HintBubble({ hint, busy, onSend, testid }: { hint: string; busy: boolean; onSend: (hint: string) => void; testid: string }) {
  return (
    <button type="button" className="hint-bubble" disabled={busy} onClick={() => onSend(hint)} title={t('Отправить подсказку: {hint}', { hint })} aria-keyshortcuts="Alt+Enter" data-testid={testid}>
      <kbd>⌥↵</kbd>
      <span className="hint-text">{hint}</span>
    </button>
  );
}
