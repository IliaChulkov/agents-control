import { t } from '../i18n.ts';
import type { MouseEvent, KeyboardEvent } from 'react';
import { splitTicket, ticketUrl, type TicketLinks } from '../../../shared/tickets.ts';
import { useAppState } from '../store.ts';

export function useTicketLinks(): TicketLinks {
  return useAppState().home?.tickets ?? {};
}

export function ticketMarkdown(title: string, links: TicketLinks): string {
  const t = splitTicket(title);
  const url = t && ticketUrl(t, links);
  return t && url ? `[${t.id}](${url})${t.rest ? ` ${t.rest}` : ''}` : title;
}

export function TicketTitle({ title }: { title: string }) {
  const links = useTicketLinks();
  const tk = splitTicket(title);
  const url = tk && ticketUrl(tk, links);
  if (!tk || !url) return <>{title}</>;
  const open = (e: MouseEvent | KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    window.open(url, '_blank', 'noopener,noreferrer');
  };
  return (
    <>
      <span
        className="ticket-link"
        role="link"
        tabIndex={0}
        title={t('Открыть {id} в трекере', { id: tk.id })}
        onClick={open}
        onKeyDown={(e) => {
          if (e.key === 'Enter') open(e);
        }}
        data-testid="ticket-link"
      >
        {tk.id}
      </span>
      {tk.rest ? ` ${tk.rest}` : ''}
    </>
  );
}
