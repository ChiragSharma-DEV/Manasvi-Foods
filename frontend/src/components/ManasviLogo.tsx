export function ManasviLogo({
  name = 'Manasvi Foods',
  logoUrl,
}: {
  name?: string;
  logoUrl?: string;
}) {
  const src = logoUrl || '/logo.png';
  return (
    <div className="brand">
      <img
        src={src}
        alt={`${name} logo`}
        width={40}
        height={40}
        style={{
          borderRadius: '9999px',
          objectFit: 'contain',
          background: '#ffffff',
          flexShrink: 0,
        }}
      />
      <span className="brand-wordmark">{name}</span>
    </div>
  );
}
