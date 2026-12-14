import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { VoiceButton, insertText, useVoiceInput } from '../components/VoiceButton.tsx';
import { t } from '../i18n.ts';

const TEMPLATES = [t('почему так?'), t('вынеси в константу'), t('добавь тест'), t('убери'), t('переименуй')];

export const SUGGESTION_MAX_LINES = 30;
export const SUGGESTION_MAX_LINE = 500;

export function suggestionProblem(code: string): string | null {
  const rows = code.split('\n');
  if (rows.length > SUGGESTION_MAX_LINES) return t('Правка длиннее {n} строк', { n: SUGGESTION_MAX_LINES });
  if (rows.some((l) => l.length > SUGGESTION_MAX_LINE)) return t('В правке есть строка длиннее {n} символов', { n: SUGGESTION_MAX_LINE });
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(code)) return t('В правке есть управляющие символы');
  return null;
}

const indentOf = (code: string) => (/^\t/m.test(code) ? '\t' : '  ');

interface Props {
  initial: string;
  onSave: (text: string, suggestion?: string) => void;
  onCancel: () => void;
  onDelete?: () => void;
  suggestable?: boolean;
  initialSuggestion?: string;
  original?: string;
}

export function CommentBox({ initial, onSave, onCancel, onDelete, suggestable = false, initialSuggestion, original = '' }: Props) {
  const [text, setText] = useState(initial);
  const [suggestion, setSuggestion] = useState<string | null>(initialSuggestion ?? null);
  const codeRef = useRef<HTMLTextAreaElement>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const voice = useVoiceInput({ inputRef, onChange: setText, onError: setError });

  const addTemplate = (piece: string) => {
    const el = inputRef.current;
    const value = el?.value ?? text;
    const next = insertText(value, el ? el.selectionStart : value.length, el ? el.selectionEnd : value.length, piece);
    setText(next.text);
    window.requestAnimationFrame(() => {
      const node = inputRef.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(next.caret, next.caret);
    });
  };

  useLayoutEffect(() => {
    const el = codeRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [suggestion]);

  const clean = suggestion == null ? undefined : suggestion.replace(/\r\n?/g, '\n').replace(/\s+$/, '');
  const problem = clean == null ? null : suggestionProblem(clean);
  const canSave = !!text.trim() && !problem;
  const save = () => {
    if (canSave) onSave(text.trim(), clean);
  };

  const addSuggestion = () => {
    setSuggestion(original);
    window.requestAnimationFrame(() => {
      const node = codeRef.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(node.value.length, node.value.length);
    });
  };

  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      save();
    }
  };

  const codeKeys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      const el = e.currentTarget;
      const unit = indentOf(original || el.value);
      el.setRangeText(unit, el.selectionStart, el.selectionEnd, 'end');
      setSuggestion(el.value);
      return;
    }
    keys(e);
  };

  return (
    <div className="dv-edit">
      <textarea
        ref={inputRef}
        className="input"
        rows={3}
        autoFocus
        value={text}
        placeholder={t('Что не так в этой строке')}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={keys}
        data-testid="diff-comment-input"
      />
      {suggestion != null && (
        <div className="dv-sugg-edit">
          <div className="dv-note-label">{t('Предлагаю заменить на')}</div>
          <textarea
            ref={codeRef}
            className="input dv-sugg-input"
            rows={1}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            value={suggestion}
            placeholder={t('Пусто: удалить эти строки')}
            onChange={(e) => setSuggestion(e.target.value)}
            onKeyDown={codeKeys}
            data-testid="diff-suggestion-input"
          />
          {problem && <div className="sent-err">{problem}</div>}
        </div>
      )}
      <div className="dv-chips" data-testid="diff-comment-templates">
        {TEMPLATES.map((t) => (
          <button key={t} type="button" className="dv-chip" onMouseDown={(e) => e.preventDefault()} onClick={() => addTemplate(t)}>
            {t}
          </button>
        ))}
      </div>
      <div className="dv-edit-foot">
        <button type="button" className="btn btn-primary btn-sm" disabled={!canSave} onClick={save} data-testid="diff-comment-save">
          {t('Сохранить')}
        </button>
        <button type="button" className="btn btn-sm" onClick={onCancel}>
          {t('Отмена')}
        </button>
        {onDelete && (
          <button type="button" className="btn btn-sm btn-stop" onClick={onDelete} data-testid="diff-comment-delete">
            {t('Удалить')}
          </button>
        )}
        {suggestable && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => (suggestion == null ? addSuggestion() : setSuggestion(null))}
            title={t('Вставить код строки и поправить его: агент получит точную замену')}
            data-testid="diff-suggest"
          >
            {suggestion == null ? t('предложить правку') : t('убрать правку')}
          </button>
        )}
        <span className="sub">{t('⌘Enter сохранить, Esc отмена')}</span>
        <VoiceButton voice={voice} testid="diff-comment-voice" />
      </div>
      {error && <div className="sent-err">{error}</div>}
    </div>
  );
}
