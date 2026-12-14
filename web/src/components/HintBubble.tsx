import { t } from '../i18n.ts';
import { useEffect, useState } from 'react';
import type { Card } from '../../../shared/types.ts';
import { isTyping, useHotkeys } from '../hotkeys.ts';

export function useSuggestionHint(card: Card, inputTestId: string, send: (hint: string) => void) {
  const [used, setUsed] = useState<string | null>(null);
  const hint = card.canMessage && card.suggestion && !card.busy && card.suggestion !== used ? card.suggestion : null;

  useEffect(() => {
    if (card.busy) setUsed(null);
  }, [card.busy]);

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

  return { hint, markUsed: setUsed };
}

export function HintBubble({ hint, busy, onSend, testid }: { hint: string; busy: boolean; onSend: (hint: string) => void; testid: string }) {
  return (
    <button type="button" className="hint-bubble" disabled={busy} onClick={() => onSend(hint)} title={t('Отправить подсказку Claude: {hint}', { hint })} aria-keyshortcuts="Alt+Enter" data-testid={testid}>
      <kbd>⌥↵</kbd>
      <span className="hint-text">{hint}</span>
    </button>
  );
}
