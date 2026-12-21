import { describe, expect, it } from 'vitest';
import { contextTone } from '../../web/src/format.ts';

describe('context indicator', () => {
  it('uses exact Claude token counts even when the displayed percentage rounds up', () => {
    expect(contextTone('claude', 399_999, 40)).toBe('ctx-ok');
    expect(contextTone('claude', 400_000, 40)).toBe('ctx-warn');
    expect(contextTone('claude', 499_999, 50)).toBe('ctx-warn');
    expect(contextTone('claude', 500_000, 50)).toBe('ctx-high');
  });

  it('keeps earlier warnings for smaller Claude windows', () => {
    expect(contextTone('claude', 150_000, 75)).toBe('ctx-warn');
    expect(contextTone('claude', 180_000, 90)).toBe('ctx-high');
  });

  it('keeps Codex thresholds with and without a reported window', () => {
    expect(contextTone('codex', 500_000, 50)).toBe('ctx-ok');
    expect(contextTone('codex', 750_000, 75)).toBe('ctx-warn');
    expect(contextTone('codex', 900_000, 90)).toBe('ctx-high');
    expect(contextTone('codex', 150_000, null)).toBe('ctx-warn');
    expect(contextTone('codex', 400_000, null)).toBe('ctx-high');
  });
});
