import { t } from '../i18n.ts';
import type { Card } from '../../../shared/types.ts';
import { kbState } from '../../../shared/kb.ts';
import { ago, clock } from '../format.ts';
import { Icon } from './Icon.tsx';

export function KbMarker({ card, now, full = false }: { card: Card; now: number; full?: boolean }) {
  const state = kbState(card, now);
  if (state === 'none') return null;
  if (state === 'pending') {
    return (
      <span className="kb-mark kb-mark-pending" title={t('Обновляю КБ: запрос ушел в {time}', { time: clock(card.kbRequestedAt) })} data-testid="card-kb-marker" data-state={state}>
        <Icon name="books" />
        {t('обновляю КБ')}
      </span>
    );
  }
  const at = card.kbUpdatedAt as number;
  const title = state === 'stale' ? t('КБ обновлен {time}, после обновления КБ были новые сообщения', { time: clock(at) }) : t('КБ обновлен {time}', { time: clock(at) });
  return (
    <span className={`kb-mark kb-mark-${state}`} title={title} data-testid="card-kb-marker" data-state={state}>
      <Icon name="books" />
      {t('КБ обновлен {time}', { time: full ? clock(at) : ago(at, now) })}
    </span>
  );
}
