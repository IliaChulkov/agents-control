export const MOBILE = '(max-width: 760px) and (pointer: coarse)';

export function isMobile(): boolean {
  return window.matchMedia?.(MOBILE).matches ?? false;
}

export function isTouch(): boolean {
  return window.matchMedia?.('(hover: none) and (pointer: coarse)').matches ?? false;
}

export function trackViewport(): void {
  const vv = window.visualViewport;
  if (!vv) return;
  const root = document.documentElement;
  let full = window.innerHeight;
  let width = window.innerWidth;
  const sync = () => {
    if (window.innerWidth !== width) {
      width = window.innerWidth;
      full = window.innerHeight;
    }
    full = Math.max(full, window.innerHeight);
    const h = Math.round(vv.height);
    root.style.setProperty('--app-h', `${h}px`);
    root.style.setProperty('--app-top', `${Math.max(0, Math.round(vv.offsetTop))}px`);
    root.classList.toggle('kb-open', isTouch() && h < full * 0.78);
  };
  sync();
  vv.addEventListener('resize', sync);
  vv.addEventListener('scroll', sync);
}
