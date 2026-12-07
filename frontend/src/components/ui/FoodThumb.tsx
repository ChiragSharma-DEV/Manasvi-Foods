import { useState } from 'react';
import { resolveDishPhoto } from '../../data/dishMedia';

const CATEGORY_ART: Record<string, { bg: string; emoji: string }> = {
  'South Indian': { bg: '#E7ECE2', emoji: '🥞' },
  Snacks: { bg: '#EFE4D6', emoji: '🥟' },
  'Rolls & Combos': { bg: '#ECE2DC', emoji: '🌯' },
  Meals: { bg: '#EFE7D8', emoji: '🍛' },
  Beverages: { bg: '#E8E3DA', emoji: '☕' },
};

export function FoodThumb({
  name,
  category,
  imageUrl,
  className = 'food-thumb',
  loading = 'lazy',
}: {
  name: string;
  category: string;
  imageUrl?: string;
  className?: string;
  loading?: 'eager' | 'lazy';
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const art = CATEGORY_ART[category] ?? { bg: '#EFEAE0', emoji: '🍽️' };
  const resolvedSrc = resolveDishPhoto(name, category, imageUrl);

  if (resolvedSrc && !imgFailed) {
    return (
      <img
        src={resolvedSrc}
        alt={name}
        loading={loading}
        decoding="async"
        className={className}
        onError={() => setImgFailed(true)}
      />
    );
  }

  return (
    <div
      className="food-thumb-fallback"
      style={{ background: art.bg }}
      aria-hidden="true"
    >
      <span>{art.emoji}</span>
    </div>
  );
}
