function svgIcon(count: number): string {
  const label = count > 9 ? '9+' : String(count);
  const badge =
    count > 0
      ? '<circle cx="22" cy="10" r="9.5" fill="#e0620d" stroke="#fff" stroke-width="2"/>' +
        `<text x="22" y="14" text-anchor="middle" font-family="-apple-system,Helvetica,Arial,sans-serif" font-size="${label.length > 1 ? 10 : 12}" font-weight="700" fill="#fff">${label}</text>`
      : '';
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
    '<rect width="32" height="32" rx="8" fill="#1f2531"/>' +
    '<rect x="6" y="9" width="5" height="16" rx="1.5" fill="#9aa6c4"/>' +
    '<rect x="13.5" y="9" width="5" height="11" rx="1.5" fill="#9aa6c4"/>' +
    '<rect x="21" y="9" width="5" height="7" rx="1.5" fill="#9aa6c4"/>' +
    badge +
    '</svg>';
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export function appName(): string {
  return document.querySelector<HTMLMetaElement>('meta[name="agc-app-name"]')?.content || 'agents';
}

let last = -1;

export function applyAttention(count: number) {
  const name = appName();
  document.title = count > 0 ? `(${count}) ${name}` : name;
  if (count === last) return;
  last = count;
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.append(link);
  }
  link.type = 'image/svg+xml';
  link.href = svgIcon(count);
}
