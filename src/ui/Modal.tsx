import { useEffect, type ReactNode } from 'react';

export function Modal({
  children,
  onClose,
  wide = false,
  tone,
}: {
  children: ReactNode;
  onClose?: () => void;
  wide?: boolean;
  tone?: 'secret' | 'danger' | 'success';
}) {
  useEffect(() => {
    if (!onClose) return;
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className={`modal${wide ? ' wide' : ''}${tone ? ` tone-${tone}` : ''}`}
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal
      >
        {children}
      </div>
    </div>
  );
}
