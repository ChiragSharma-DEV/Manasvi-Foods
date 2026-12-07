export function Toast({
  type,
  message,
  onDismiss,
}: {
  type: 'success' | 'error' | 'info';
  message: string;
  onDismiss?: () => void;
}) {
  const cls =
    type === 'success' ? 'alert-success' : type === 'error' ? 'alert-error' : 'alert-info';
  return (
    <div className={`alert ${cls} row`} role="status" aria-live="polite">
      <span>{message}</span>
      {onDismiss && (
        <button
          type="button"
          className="btn btn-outline btn-sm"
          aria-label="Dismiss notification"
          onClick={onDismiss}
        >
          ✕
        </button>
      )}
    </div>
  );
}
