import { t } from '../i18n.ts';
import { api } from '../api.ts';
import { saveHome } from './ColumnMenu.tsx';
import { Icon } from './Icon.tsx';

export interface HiddenColumn {
  id: number | 'all';
  name: string;
  count: number;
}

export function HiddenColumns({ hidden }: { hidden: HiddenColumn[] }) {
  if (hidden.length === 0) return null;
  const show = (id: number | 'all') => void saveHome(() => api.homeUpdate(id, { hidden: false }), t('Не удалось показать колонку'));
  return (
    <div className="kb-chips pb-hidden" role="group" aria-label={t('Скрытые колонки')} data-testid="pb-hidden-columns">
      <span className="sub">{t('скрыты:')}</span>
      {hidden.map((c) => (
        <button key={c.id} type="button" className="fchip" onClick={() => show(c.id)} title={t('Показать колонку «{name}»', { name: c.name })} data-testid={`pb-show-${c.id}`}>
          <Icon name="show" />
          {c.name}
          <span className="fchip-n">{c.count}</span>
        </button>
      ))}
    </div>
  );
}
