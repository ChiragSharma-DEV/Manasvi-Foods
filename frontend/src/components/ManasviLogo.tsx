export function ManasviLogo({
  name = 'Manasvi Foods',
  logoUrl,
}: {
  name?: string;
  logoUrl?: string;
}) {
  return (
    <div className="brand">
      {logoUrl ? (
        <img src={logoUrl} alt={`${name} logo`} width={32} height={32} style={{ borderRadius: 8, objectFit: 'cover' }} />
      ) : (
        <svg
          width="32"
          height="32"
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          style={{ flexShrink: 0 }}
        >
          <rect width="64" height="64" rx="16" fill="var(--primary)" />
          <path d="M18 34C18 42.8366 24.268 50 32 50C39.732 50 46 42.8366 46 34H18Z" fill="#FEF3C7" />
          <path d="M14 31H50" stroke="#FDE68A" strokeWidth="4" strokeLinecap="round" />
          <path d="M24 23C24 19 27 18 27 14" stroke="#FEF3C7" strokeWidth="3" strokeLinecap="round" />
          <path d="M32 22C32 17 35 16 35 12" stroke="#FDE68A" strokeWidth="3" strokeLinecap="round" />
          <path d="M40 23C40 19 43 18 43 14" stroke="#FEF3C7" strokeWidth="3" strokeLinecap="round" />
          <circle cx="48" cy="18" r="6" fill="#15803D" />
        </svg>
      )}
      <span className="brand-wordmark">{name}</span>
    </div>
  );
}
