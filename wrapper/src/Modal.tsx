import { useTranslation } from './Preferences';
import { useEffect, useRef, type ReactNode } from 'react';

export function Modal({
  title,
  onClose,
  children,
  stickyHeader = false,
}: {
  title: string;
  onClose(): void;
  children: ReactNode;
  stickyHeader?: boolean;
}) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    const focused = document.activeElement as HTMLElement | null;
    element.showModal();
    return () => {
      element.close();
      focused?.focus();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className="modal"
      aria-labelledby="modal-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={stickyHeader ? 'modal-header sticky' : 'modal-header'}>
        <h2 id="modal-title">{title}</h2>
        <button
          className="icon-button"
          aria-label={t('Close dialog')}
          onClick={onClose}
        >
          ×
        </button>
      </div>
      {children}
    </dialog>
  );
}
