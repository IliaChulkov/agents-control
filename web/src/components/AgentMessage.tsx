import { useEffect, useRef, useState, type HTMLAttributes } from 'react';
import { isTouch } from '../viewport.ts';
import { CopyButton } from './Md.tsx';
import { SpeechButton } from './Speech.tsx';

export function AgentMessage({ text, children, className = '', ...props }: HTMLAttributes<HTMLDivElement> & { text?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const dismiss = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  return (
    <div
      {...props}
      ref={ref}
      className={`agent-message ${className}`}
      onClick={(e) => {
        if (!text || !isTouch() || (e.target as Element).closest('a, button') || window.getSelection()?.type === 'Range') return;
        setOpen((shown) => !shown);
      }}
    >
      {children}
      {text && (
        <div className={open ? 'message-actions is-open' : 'message-actions'}>
          <SpeechButton text={text} />
          <CopyButton text={text} className="chat-copy" />
        </div>
      )}
    </div>
  );
}
