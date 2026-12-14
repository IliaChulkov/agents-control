import { t } from '../i18n.ts';
import { useState } from 'react';
import { api } from '../api.ts';
import { SendForm } from './SendForm.tsx';

export function CommitForm({ cardId, onDone }: { cardId: string; onDone?: () => void }) {
  const [push, setPush] = useState(true);
  return (
    <SendForm
      send={(message) => api.commit(cardId, message, push)}
      label={t('Сообщение')}
      placeholder={t('Необязательно: без него агент напишет сам в стиле истории репо')}
      submitLabel={push ? t('Закоммитить и запушить') : t('Закоммитить')}
      hint={push ? t('Агент закоммитит текущие изменения и сделает push') : t('Агент закоммитит текущие изменения, без push')}
      toast={push ? t('Коммит и push: отправлено в сессию') : t('Коммит: отправлено в сессию')}
      testId="card-commit-form"
      fieldTestId="commit-message"
      submitTestId="commit-submit"
      extra={
        <div className="af-row">
          <span className="af-label" />
          <label className="sf-check">
            <input type="checkbox" checked={push} onChange={(e) => setPush(e.target.checked)} data-testid="commit-push" />
            <span>Push</span>
            <span className="sub">{t('после коммита агент запушит ветку')}</span>
          </label>
        </div>
      }
      onDone={onDone}
    />
  );
}
