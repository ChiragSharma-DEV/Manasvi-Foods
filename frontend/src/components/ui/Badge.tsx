import React from 'react';

export function Badge({
  tone = 'neutral',
  className = '',
  children,
}: {
  tone?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return <span className={`badge badge-${tone} ${className}`.trim()}>{children}</span>;
}
