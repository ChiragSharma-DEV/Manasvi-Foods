export function Skeleton({
  height = 20,
  width = '100%',
  count = 1,
}: {
  height?: number;
  width?: string;
  count?: number;
}) {
  return (
    <div className="stack" aria-busy="true" aria-label="Loading">
      {Array.from({ length: count }, (_, idx) => (
        <div key={idx} className="skeleton-box" style={{ height, width }} />
      ))}
    </div>
  );
}
