import { syncLang } from './i18n.ts';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App.tsx';
import { startStream } from './store.ts';
import { initTheme } from './theme.ts';
import { initHighlight } from './highlight.ts';
import { trackViewport } from './viewport.ts';
import './styles.css';
import './mobile.css';

void syncLang();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void syncLang();
});
initTheme();
initHighlight();
startStream();
trackViewport();

if ('serviceWorker' in navigator && window.isSecureContext) {
  void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
