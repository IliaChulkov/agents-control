const TICKET = /^\s*(?:([A-Z][A-Z0-9]*-\d+)|#(\d+))(?![\w-])/;

export type TicketLinks = Record<string, string>;

export interface TitleTicket {
  id: string;
  prefix: string;
  n: string;
  rest: string;
}

export function splitTicket(title: string): TitleTicket | null {
  const m = title.match(TICKET);
  if (!m) return null;
  const rest = title.slice(m[0].length).replace(/^[\s:.,—–-]+/, '');
  if (m[1]) {
    const dash = m[1].lastIndexOf('-');
    return { id: m[1], prefix: m[1].slice(0, dash), n: m[1].slice(dash + 1), rest };
  }
  return { id: `#${m[2]}`, prefix: '#', n: m[2], rest };
}

export function ticketUrl(ticket: Pick<TitleTicket, 'id' | 'prefix' | 'n'>, links: TicketLinks | null | undefined): string | null {
  const template = links?.[ticket.prefix];
  if (!template) return null;
  return template.replaceAll('{id}', encodeURIComponent(ticket.id)).replaceAll('{n}', ticket.n);
}
