import type { PrereviewItem } from '../../../shared/types.ts';
import { Icon } from '../components/Icon.tsx';
import type { BotAction } from './prereview.ts';
import { t } from '../i18n.ts';

const TONE: Record<PrereviewItem['severity'], string> = { HIGH: 'high', MEDIUM: 'med', LOW: 'low' };

export function BotNote({ item, onAction, where, editable = true }: { item: PrereviewItem; onAction: (item: PrereviewItem, action: BotAction) => void; where?: string; editable?: boolean }) {
  const range = item.line != null && item.from != null ? t('строки {from}–{to}', { from: item.from, to: item.line }) : item.line != null ? t('строка {n}', { n: item.line }) : null;
  return (
    <div className="dv-bot" data-testid="diff-bot-note" data-severity={item.severity}>
      <div className="dv-bot-head">
        <span className="dv-bot-who">
          <Icon name="review" /> {t('ревьюер')}
        </span>
        <span className={`dv-bot-sev tone-${TONE[item.severity]}`}>{item.severity}</span>
        {(where || range) && <span className="dv-bot-where">{where ?? range}</span>}
        <span className="dv-bot-acts">
          <button type="button" className="linkbtn" onClick={() => onAction(item, 'accept')} title={t('Добавить в мои замечания как есть')} data-testid="diff-bot-accept">
            {t('принять')}
          </button>
          {editable && (
            <button type="button" className="linkbtn" onClick={() => onAction(item, 'edit')} title={t('Открыть в поле замечания и поправить')} data-testid="diff-bot-edit">
              {t('изменить')}
            </button>
          )}
          <button type="button" className="linkbtn" onClick={() => onAction(item, 'drop')} title={t('Выкинуть этот черновик')} data-testid="diff-bot-drop">
            {t('выкинуть')}
          </button>
        </span>
      </div>
      <div className="dv-bot-text">{item.text}</div>
    </div>
  );
}
