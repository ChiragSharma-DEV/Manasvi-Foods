import React from 'react';

export function EmptyState({
  icon = '🍽️',
  title,
  description,
  action,
}: {
  icon?: string;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="card empty-state stack">
      <div style={{ fontSize: '2.2rem' }} aria-hidden="true">
        {icon}
      </div>
      <strong style={{ fontSize: '1.05rem' }}>{title}</strong>
      <p className="muted" style={{ margin: 0 }}>
        {description}
      </p>
      {action && <div>{action}</div>}
    </div>
  );
}
