import { useEffect, useRef, type ReactNode } from 'react';

interface OverlayProps {
  /** A side sheet (channel settings) or a centered dialog (app settings, QR code). */
  variant: 'sheet' | 'dialog';
  labelledBy: string;
  onClose: () => void;
  children: ReactNode;
}

/**
 * A modal over the app: backdrop click and Escape close it, focus moves in (to `[data-autofocus]` if there is one)
 * and back to where it was on close.
 */
export function Overlay({ variant, labelledBy, onClose, children }: OverlayProps) {
  const panel = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const target = panel.current?.querySelector<HTMLElement>('[data-autofocus]') ?? panel.current;
    target?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      before?.focus();
    };
  }, []);

  const Panel = variant === 'sheet' ? 'aside' : 'section';
  return (
    <div
      className={variant === 'dialog' ? 'backdrop backdrop-center' : 'backdrop'}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close.current();
      }}
    >
      <Panel ref={panel} className={variant} role="dialog" aria-modal="true" aria-labelledby={labelledBy} tabIndex={-1}>
        {children}
      </Panel>
    </div>
  );
}
