import { t } from '../i18n.ts';
import type { Card } from '../../../shared/types.ts';
import { PIPELINE_LABEL, PIPELINE_MARK, PIPELINE_STATE_LABEL, pipelineShown, relTime, silentFor } from '../format.ts';

export function CardSignals({ card, now }: { card: Card; now: number }) {
  const silent = silentFor(card, now);
  const pipeline = pipelineShown(card) ? card.pipeline : null;
  if (!pipeline && !card.loop && silent == null) return null;
  return (
    <div className="sig" data-testid={`card-signals-${card.id}`}>
      {pipeline?.steps.map((s) => (
        <span key={s.kind} className={`sig-chip sig-${s.state}`} title={t('Автопроверка, {kind}: {state}', { kind: PIPELINE_LABEL[s.kind], state: PIPELINE_STATE_LABEL[s.state] })} data-testid={`card-pipeline-${s.kind}`}>
          {s.state === 'running' ? <span className="adot adot-running" /> : <span className="sig-mark">{PIPELINE_MARK[s.state]}</span>}
          {PIPELINE_LABEL[s.kind]}
        </span>
      ))}
      {card.loop && (
        <span className="sig-chip sig-warn" title={t('Агент {n} раз за этот ход запустил одну команду: {command}', { n: card.loop.count, command: card.loop.text })} data-testid="card-loop">
          {t('по кругу ×{n}', { n: card.loop.count })}
        </span>
      )}
      {silent != null && (
        <span className="sig-chip sig-warn" title={t('Агент в работе, но от него давно нет событий: долгая команда или он завис')} data-testid="card-silent">
          {t('молчит {time}', { time: relTime(now - silent, now) })}
        </span>
      )}
    </div>
  );
}
