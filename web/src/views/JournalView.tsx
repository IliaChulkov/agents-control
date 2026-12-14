import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import type { Journal, JournalProject } from '../../../shared/types.ts';
import { ApiError, api } from '../api.ts';
import { dayStart, hm, plural } from '../format.ts';
import { useHotkeys } from '../hotkeys.ts';
import { locale, t } from '../i18n.ts';
import { useAppState } from '../store.ts';
import { showToast } from '../toast.ts';
import { TicketTitle, ticketMarkdown, useTicketLinks } from '../components/TicketTitle.tsx';
import type { TicketLinks } from '../../../shared/tickets.ts';

const DAY = 24 * 3600 * 1000;
const KEEP_DAYS = 7;

function parseDay(value: string | null): number | null {
  const m = value ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  if (!m) return null;
  const time = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  return Number.isNaN(time) ? null : time;
}

function dayParam(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function dayLabel(ts: number, today: number): string {
  const date = new Date(ts).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' });
  if (ts === today) return t('Сегодня, {date}', { date });
  if (ts === dayStart(today - 1)) return t('Вчера, {date}', { date });
  return date[0].toUpperCase() + date.slice(1);
}

function countsText(counts: Record<string, number>): string {
  return Object.entries(counts)
    .map(([k, n]) => `${k} ${n}`)
    .join(', ');
}

export function journalMarkdown(j: Journal, label: string, links: TicketLinks = {}): string {
  const out: string[] = [`# ${label}`];
  for (const p of j.projects) {
    out.push('', `## ${p.name}`);
    for (const s of p.sessions) out.push(`- ${ticketMarkdown(s.title, links)} (${s.prompts} ${plural(s.prompts, 'запрос', 'запроса', 'запросов')}, ${hm(s.firstAt)}-${hm(s.lastAt)})`);
    if (p.commits.length) out.push('', t('Коммиты:'), ...p.commits.map((c) => `- ${c.url ? `[${c.hash}](${c.url})` : c.hash} ${c.subject}`));
    if (p.tasks.length) out.push('', t('Готовые подзадачи:'), ...p.tasks.map((task) => `- ${task.extId} ${task.title}`));
    if (p.votes.length) out.push('', t('Решения:'), ...p.votes.map((v) => `- ${v.title}${countsText(v.counts) ? `: ${countsText(v.counts)}` : ''}`));
  }
  if (!j.projects.length) out.push('', t('Записей нет'));
  return out.join('\n');
}

function Project({ p }: { p: JournalProject }) {
  return (
    <section data-testid={`journal-project-${p.name}`}>
      <h2>
        {p.name}
        <span className="h2-aside">
          {[
            p.sessions.length ? `${p.sessions.length} ${plural(p.sessions.length, 'сессия', 'сессии', 'сессий')}` : '',
            p.commits.length ? `${p.commits.length} ${plural(p.commits.length, 'коммит', 'коммита', 'коммитов')}` : '',
          ]
            .filter(Boolean)
            .join(', ')}
        </span>
      </h2>
      <div className="panel">
        {p.sessions.map((s) => (
          <Link key={s.id} to={`/cards/${encodeURIComponent(s.id)}`} className="vrow" data-testid={`journal-session-${s.id}`}>
            <span className="vrow-main">
              <span className="vrow-title">
                <TicketTitle title={s.title} />
              </span>
              <span className="vrow-sub">
                <span>
                  {s.prompts} {plural(s.prompts, 'запрос', 'запроса', 'запросов')}, {s.answers} {plural(s.answers, 'ответ', 'ответа', 'ответов')}
                </span>
                {s.ended && <span>{t('сессия закрыта')}</span>}
              </span>
            </span>
            <span className="time">
              {hm(s.firstAt)}–{hm(s.lastAt)}
            </span>
          </Link>
        ))}
        {p.commits.length > 0 && (
          <table className="table table-log">
            <tbody>
              {p.commits.map((c) => (
                <tr key={c.hash}>
                  <td>
                    {c.url ? (
                      <a href={c.url} target="_blank" rel="noopener noreferrer">
                        <code className="h">{c.hash}</code>
                      </a>
                    ) : (
                      <code className="h">{c.hash}</code>
                    )}
                  </td>
                  <td>{c.subject}</td>
                  <td className="sub nowrap">
                    {c.author}, {hm(c.at)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {p.tasks.map((task) => (
          <div key={`${task.cardId}:${task.extId}`} className="vrow jr-row">
            <span className="vrow-main">
              <span className="vrow-title">
                <span className="tpill ok">{t('готово')}</span> {task.extId} {task.title}
              </span>
            </span>
            {task.cardId && (
              <Link to={`/cards/${encodeURIComponent(task.cardId)}`} className="linkbtn">
                {t('карточка')}
              </Link>
            )}
            <span className="time">{hm(task.doneAt)}</span>
          </div>
        ))}
        {p.votes.map((v) => (
          <Link key={v.id} to={`/votes/${encodeURIComponent(v.id)}`} className="vrow">
            <span className="vrow-main">
              <span className="vrow-title">{v.title}</span>
              <span className="vrow-sub">
                <span>{t('решения: {counts}', { counts: countsText(v.counts) || t('только комментарии') })}</span>
              </span>
            </span>
            <span className="vpill vpill-answered">{t('голосование')}</span>
            <span className="time">{hm(v.answeredAt)}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}

export function JournalView() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { epoch } = useAppState();
  const links = useTicketLinks();
  const today = dayStart(Date.now());
  const day = Math.min(parseDay(params.get('d')) ?? today, today);
  const [data, setData] = useState<Journal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let dead = false;
    setError(null);
    api.journal(day, dayStart(day + DAY + 2 * 3600 * 1000)).then(
      (j) => !dead && setData(j),
      (e) => !dead && setError(e instanceof ApiError ? e.message : t('Не удалось загрузить журнал')),
    );
    return () => {
      dead = true;
    };
  }, [day, epoch, tick]);

  const go = (ts: number) => {
    if (Math.min(ts, today) === day) {
      setTick((n) => n + 1);
      return;
    }
    const next = new URLSearchParams(params);
    if (ts >= today) next.delete('d');
    else next.set('d', dayParam(ts));
    setData(null);
    setParams(next, { replace: true });
  };
  const prev = () => go(dayStart(day - 12 * 3600 * 1000));
  const next = () => day < today && go(dayStart(day + DAY + 2 * 3600 * 1000));
  const label = dayLabel(day, today);
  const copy = () => {
    if (!data) return;
    navigator.clipboard.writeText(journalMarkdown(data, label, links)).then(
      () => showToast(t('День скопирован как markdown')),
      () => showToast(t('Не удалось скопировать')),
    );
  };

  useHotkeys([
    { keys: 'h', run: prev },
    { keys: 'arrowleft', run: prev },
    { keys: 'l', run: next },
    { keys: 'arrowright', run: next },
    { keys: 't', run: () => go(today) },
    { keys: 'c', run: copy, when: !!data },
    { keys: 'r', run: () => setTick((n) => n + 1) },
    { keys: 'escape', run: () => navigate('/') },
  ]);

  const totals = data?.totals;
  const old = today - day >= KEEP_DAYS * DAY;

  return (
    <div className="votes-page jr" data-testid="journal">
      <div className="jr-bar">
        <h1 className="page-title" data-testid="journal-day">
          {label}
        </h1>
        <div className="jr-nav">
          <button type="button" className="btn btn-sm" onClick={prev} title={t('День назад (H)')} data-testid="journal-prev">
            ←
          </button>
          <button type="button" className="btn btn-sm" onClick={() => go(today)} disabled={day === today} title={t('Сегодня (T)')} data-testid="journal-today">
            {t('Сегодня')}
          </button>
          <button type="button" className="btn btn-sm" onClick={next} disabled={day >= today} title={t('День вперед (L)')} data-testid="journal-next">
            →
          </button>
          <button type="button" className="btn btn-sm" onClick={copy} disabled={!data} title={t('Скопировать день как markdown: для стендапа или релиз-ноута (C)')} data-testid="journal-copy">
            {t('Скопировать')}
          </button>
        </div>
      </div>
      {totals && (
        <div className="sub" data-testid="journal-totals">
          {totals.sessions} {plural(totals.sessions, 'сессия', 'сессии', 'сессий')}, {totals.prompts} {plural(totals.prompts, 'запрос', 'запроса', 'запросов')}, {totals.commits}{' '}
          {plural(totals.commits, 'коммит', 'коммита', 'коммитов')}, {totals.tasks} {plural(totals.tasks, 'подзадача готова', 'подзадачи готовы', 'подзадач готово')}, {totals.votes}{' '}
          {plural(totals.votes, 'голосование', 'голосования', 'голосований')}
        </div>
      )}
      {error && <div className="empty empty-big">{error}</div>}
      {!error && !data && <div className="empty empty-big">{t('Загрузка')}</div>}
      {data && data.projects.length === 0 && (
        <div className="empty empty-big" data-testid="journal-empty">
          {old ? t('За этот день записей нет. Сессии видны в журнале {days} дней', { days: KEEP_DAYS }) : t('За этот день записей нет')}
        </div>
      )}
      {data?.projects.map((p) => <Project key={p.projectId ?? 'none'} p={p} />)}
      {data && data.projects.length > 0 && <div className="sub foot">{t('Сессии видны в журнале {days} дней, коммиты, подзадачи и голосования дольше', { days: KEEP_DAYS })}</div>}
    </div>
  );
}
