import { useState } from 'react';
import type { Card, QueueAction, QueuedMessage } from '../../../shared/types.ts';
import { api, ApiError } from '../api.ts';
import { t } from '../i18n.ts';
import { Icon } from './Icon.tsx';
import { SentImages } from './ImageAttach.tsx';

function QueueEditor({ item, busy, save }: { item: QueuedMessage; busy: boolean; save: (value: string) => void }) {
  const [text, setText] = useState(item.text);
  return (
    <div className="mq-editor">
      <textarea
        className="input"
        aria-label={t('Изменить сообщение')}
        rows={3}
        maxLength={8000}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            if (!busy) save(item.text);
          }
        }}
      />
      <SentImages ids={item.images} />
      <div className="mq-row">
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => save(item.text)}>{t('Отмена')}</button>
        <button type="button" className="btn btn-sm btn-primary" disabled={busy || (!text.trim() && !item.images.length)} onClick={() => save(text)}>{t('Сохранить')}</button>
      </div>
    </div>
  );
}

export function MessageQueue({ card, onChange }: { card: Card; onChange: (items: QueuedMessage[]) => void }) {
  const [folded, setFolded] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const items = card.queue ?? [];
  if (!items.length) return null;
  const sending = items.some((item) => item.state === 'sending');
  const change = async (item: QueuedMessage, action: QueueAction, text?: string) => {
    if (pending) return;
    setPending(true);
    setError('');
    try {
      onChange(await api.changeQueue(card.id, item.id, action, text, action === 'save' ? item.text : undefined));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('Не удалось изменить очередь'));
    } finally {
      setPending(false);
    }
  };
  return (
    <section className="message-queue" data-testid="message-queue" aria-label={t('Очередь')}>
      <button type="button" className="mq-title" aria-expanded={!folded} onClick={() => setFolded(!folded)}>
        <Icon name="chevron" /> {t('Очередь')} · {items.length}
        {items[0].state === 'failed' && <span className="sent-err">{t('Проверь отправку')}</span>}
        {items[0].state === 'paused' && <span>{t('На паузе')}</span>}
      </button>
      <div hidden={folded}>
        {items.map((item, index) => (
          <div key={item.id} className="mq-item" data-testid={`queue-item-${item.id}`}>
            {item.state === 'paused' ? (
              <QueueEditor item={item} busy={pending} save={(value) => void change(item, 'save', value)} />
            ) : (
              <div className="mq-row">
                <span className="mq-index">{index + 1}</span>
                <button type="button" className="mq-text" disabled={pending || item.state === 'sending'} onClick={() => void change(item, 'pause')} title={item.text || t('Изменить сообщение')}>
                  {item.images.length > 0 && <><Icon name="image" /> {item.images.length} </>}
                  {item.text}
                </button>
                {item.state === 'sending' ? <span className="sub">{t('Отправляю')}</span> : (
                  <>
                    {items.length > 1 && <>
                      <button type="button" className="icon-btn mq-up" title={t('Переместить выше')} aria-label={t('Переместить выше')} disabled={pending || !index || items[index - 1]?.state === 'sending'} onClick={() => void change(item, 'up')}><Icon name="chevron" /></button>
                      <button type="button" className="icon-btn mq-down" title={t('Переместить ниже')} aria-label={t('Переместить ниже')} disabled={pending || index === items.length - 1 || items[index + 1]?.state === 'sending'} onClick={() => void change(item, 'down')}><Icon name="chevron" /></button>
                    </>}
                    <button type="button" className="icon-btn" disabled={pending} title={t('Изменить сообщение')} aria-label={t('Изменить сообщение')} onClick={() => void change(item, 'pause')}><Icon name="edit" /></button>
                    <button type="button" className="icon-btn mq-send" disabled={pending || sending || !card.canMessage || card.waitingForInput || !!card.dialog} title={t('Отправить сейчас')} aria-label={t('Отправить сейчас')} onClick={() => void change(item, 'send')}><Icon name="play" /></button>
                    <button type="button" className="icon-btn mq-remove" disabled={pending} title={t('Удалить')} aria-label={t('Удалить')} onClick={() => void change(item, 'remove')}><Icon name="trash" /></button>
                  </>
                )}
              </div>
            )}
            {item.error && <div className="sent-err">{item.error}</div>}
          </div>
        ))}
      </div>
      {error && <div className="sent-err" role="alert">{error}</div>}
    </section>
  );
}
