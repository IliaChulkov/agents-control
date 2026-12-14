import { t } from '../i18n.ts';
import { api } from '../api.ts';
import { useAppState } from '../store.ts';
import { SendForm } from './SendForm.tsx';

/** Sends the knowledge base request. The text starts as `kb.prompt` of config.json and can be changed for this send. */
export function KbForm({ cardId, onDone }: { cardId: string; onDone?: () => void }) {
  const { home } = useAppState();
  return (
    <SendForm
      send={(prompt) => api.kb(cardId, prompt)}
      initial={home?.kbPrompt ?? ''}
      label={t('Промпт')}
      submitLabel={t('Отправить')}
      hint={t('Текст уйдет в сессию как сообщение, пустой - промпт из kb.prompt в config.json')}
      toast={t('Обновить KB: отправлено в сессию')}
      testId="card-kb-form"
      fieldTestId="kb-prompt"
      submitTestId="kb-submit"
      onDone={onDone}
    />
  );
}
