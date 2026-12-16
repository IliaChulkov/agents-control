import { t } from '../i18n.ts';

export function AutoRunCheck({ checked, onChange, testid }: { checked: boolean; onChange: (value: boolean) => void; testid: string }) {
  return (
    <label className="sf-check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} data-testid={testid} />
      <span>{t('Автовыполнение')}</span>
      <span className="sub">{t('Тестирование → ag-review → повторное тестирование, если были правки')}</span>
    </label>
  );
}
