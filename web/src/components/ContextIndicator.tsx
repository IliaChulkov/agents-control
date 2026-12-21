import type { Card } from '../../../shared/types.ts';
import { clock, contextTone, fmtTokens } from '../format.ts';
import { locale, t } from '../i18n.ts';

export function ContextIndicator({ card, tile = false }: { card: Card; tile?: boolean }) {
  const { contextTokens: used, contextWindow: limit, contextModel: model, contextCompactedAt: at } = card;
  if (used == null) {
    return !tile && card.contextCompacted && !card.compacting ? <span data-testid="card-context">{t('контекст сжат')}</span> : null;
  }
  const pct = limit ? Math.round(100 * used / limit) : null;
  const tone = contextTone(card.agent, used, pct);
  if (tile && pct == null && !tone) return null;
  const tokens = limit ? `${fmtTokens(used)} / ${fmtTokens(limit)} · ${pct}%` : fmtTokens(used);
  const title = [
    t('Объем контекста сессии'),
    limit ? `${used.toLocaleString(locale)} / ${limit.toLocaleString(locale)}` : used.toLocaleString(locale),
    model && t('модель {model}', { model }),
    at && t('Последнее сжатие {time}', { time: clock(at) }),
  ].filter(Boolean).join(' · ');
  return (
    <span className={`${tile ? 'kc-ctx' : 'card-ctx'} ${tone}`} title={title} data-testid={tile ? 'tile-context' : 'card-context'}>
      {pct != null && <span className="ctx-ring" style={{ backgroundImage: `conic-gradient(currentColor ${pct}%, var(--line) 0)` }} aria-hidden="true" />}
      {tile ? (pct == null ? tokens : `${pct}%`) : t('контекст {tokens}', { tokens })}
    </span>
  );
}
