import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import type { VoteStatus, VoteSummary } from '../../../shared/types.ts';
import { clock, relTime } from '../format.ts';
import { useNow } from '../hooks.ts';
import { useHotkeys } from '../hotkeys.ts';
import { t } from '../i18n.ts';
import { useAppState } from '../store.ts';

export const VOTE_STATUS_LABEL: Record<VoteStatus, string> = {
  open: t('открыто'),
  answered: t('ответ отправлен'),
  closed: t('закрыто'),
};

function Row({ vote, now, selected }: { vote: VoteSummary; now: number; selected: boolean }) {
  const ref = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  return (
    <Link ref={ref} to={`/votes/${encodeURIComponent(vote.id)}`} className={`vrow vrow-${vote.status}${selected ? ' is-selected' : ''}`} data-testid={`vote-row-${vote.id}`}>
      <span className="vrow-main">
        <span className="vrow-title">{vote.title}</span>
        <span className="vrow-sub">
          {vote.projectName && <span>{vote.projectName}</span>}
          <span>{t('{n} пунктов', { n: vote.items })}</span>
        </span>
      </span>
      <span className={`vpill vpill-${vote.status}`}>{VOTE_STATUS_LABEL[vote.status]}</span>
      <span className="time" title={clock(vote.answeredAt ?? vote.createdAt)}>
        {relTime(vote.answeredAt ?? vote.createdAt, now)}
      </span>
    </Link>
  );
}

export function VotesList() {
  const { votes, loaded } = useAppState();
  const now = useNow();
  const open = votes.filter((v) => v.status === 'open').sort((a, b) => b.createdAt - a.createdAt);
  const rest = votes.filter((v) => v.status !== 'open').sort((a, b) => b.createdAt - a.createdAt);
  const navigate = useNavigate();
  const [selId, setSelId] = useState<string | null>(null);
  const order = [...open, ...rest];
  const idx = selId ? order.findIndex((v) => v.id === selId) : -1;

  const move = (d: number) => {
    if (order.length === 0) return;
    const next = idx < 0 ? (d > 0 ? 0 : order.length - 1) : Math.max(0, Math.min(order.length - 1, idx + d));
    setSelId(order[next].id);
  };
  const openSel = () => {
    if (idx >= 0) navigate(`/votes/${encodeURIComponent(order[idx].id)}`);
  };

  useHotkeys([
    { keys: 'j', run: () => move(1) },
    { keys: 'arrowdown', run: () => move(1) },
    { keys: 'k', run: () => move(-1) },
    { keys: 'arrowup', run: () => move(-1) },
    { keys: 'enter', run: openSel, when: idx >= 0 },
    { keys: 'o', run: openSel, when: idx >= 0 },
    { keys: 'escape', run: () => (idx >= 0 ? setSelId(null) : navigate('/')) },
  ]);

  return (
    <div className="votes-page">
      <h1 className="page-title">{t('Голосования')}</h1>
      {votes.length === 0 && (
        <div className="empty empty-big">
          {loaded ? t('Голосований пока нет. Агент создает их командой agc vote create') : t('Загрузка')}
        </div>
      )}
      {open.length > 0 && (
        <>
          <h2>{t('Ждут ответа')}</h2>
          <div className="panel">
            {open.map((v) => (
              <Row key={v.id} vote={v} now={now} selected={v.id === selId} />
            ))}
          </div>
        </>
      )}
      {rest.length > 0 && (
        <>
          <h2>{t('Остальные')}</h2>
          <div className="panel">
            {rest.map((v) => (
              <Row key={v.id} vote={v} now={now} selected={v.id === selId} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
