import { plural } from '../format.ts';
import { STEP, type Dir, type GapInfo } from './context.ts';
import { t } from '../i18n.ts';

export function GapBar({ gap, busy, onExpand }: { gap: GapInfo; busy: boolean; onExpand: (g: number, dir: Dir) => void }) {
  const { hidden, up, down, index } = gap;
  const btn = (dir: Dir, label: string, title: string) => (
    <button key={dir} type="button" className="dv-gap-btn" disabled={busy} onClick={() => onExpand(index, dir)} title={title} data-testid={`diff-gap-${dir}`}>
      {label}
    </button>
  );
  const all = hidden != null ? btn('all', t('показать все {n} {lines}', { n: hidden, lines: plural(hidden, 'строку', 'строки', 'строк') }), t('Показать все скрытые строки')) : null;
  if (hidden != null && hidden <= STEP) return <span className="dv-gap">{all}</span>;
  return (
    <span className="dv-gap">
      {down && btn('down', t('↓ еще {n}', { n: STEP }), t('Показать {n} строк после куска выше', { n: STEP }))}
      {up && btn('up', t('↑ еще {n}', { n: STEP }), t('Показать {n} строк перед куском ниже', { n: STEP }))}
      {all}
    </span>
  );
}
