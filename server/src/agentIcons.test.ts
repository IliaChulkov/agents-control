import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentIcon } from '../../web/src/components/AgentIcon.tsx';
import { setHideEmptyColumns, setShowAgentIcons, useHideEmptyColumns, useShowAgentIcons } from '../../web/src/viewPrefs.ts';

afterEach(() => vi.unstubAllGlobals());

it('keeps agent icons off by default and saves their visibility separately from empty columns', () => {
  const items = new Map<string, string>();
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('localStorage', { setItem: items.set.bind(items), removeItem: items.delete.bind(items) });
  const read = (useSetting: () => boolean) => renderToStaticMarkup(createElement(() => String(useSetting())));
  expect(read(useShowAgentIcons)).toBe('false');
  expect(read(useHideEmptyColumns)).toBe('true');
  setShowAgentIcons(true);
  expect(items.get('agc:agent-icons')).toBe('show');
  setHideEmptyColumns(false);
  expect(read(useShowAgentIcons)).toBe('true');
  setShowAgentIcons(false);
  expect(items.has('agc:agent-icons')).toBe(false);
  expect(read(useHideEmptyColumns)).toBe('false');
  setHideEmptyColumns(true);
});

it('uses the matching logo and shows other agent names only in the open card', () => {
  const icon = (agent: string, tile = true) => renderToStaticMarkup(createElement(AgentIcon, { agent, tile }));
  expect(icon('claude')).toContain('alt="Claude"');
  expect(icon('codex')).toContain('alt="Codex"');
  for (const agent of ['claude', 'codex']) {
    expect(icon(agent)).toContain('width="12" height="12"');
    expect(icon(agent, false)).toContain('width="16" height="16"');
  }
  expect(icon('kilo')).toBe('');
  expect(icon('codex', false)).toContain('alt="Codex"');
  expect(icon('kilo', false)).toBe('<span>kilo</span>');
});
