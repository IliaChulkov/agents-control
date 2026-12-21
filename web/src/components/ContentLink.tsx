import type { ComponentPropsWithoutRef } from 'react';
import { Link } from 'react-router';

export function votePath(href: string, origin = globalThis.location?.origin): string | null {
  if (!href.includes('/votes/')) return null;
  try {
    const url = new URL(href, origin);
    if (!/^https?:$/.test(url.protocol) || !/^\/votes\/[a-z0-9_-]+\/?$/i.test(url.pathname)) return null;
    if (url.origin !== origin && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return null;
    return url.pathname + url.search + url.hash;
  } catch {
    return null;
  }
}

export function ContentLink({ href, ...props }: ComponentPropsWithoutRef<'a'> & { href: string }) {
  const to = votePath(href);
  return to ? <Link {...props} to={to} /> : <a {...props} href={href} target="_blank" rel="noopener noreferrer" />;
}
