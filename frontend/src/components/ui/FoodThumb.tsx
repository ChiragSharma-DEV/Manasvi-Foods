import { useEffect, useState } from 'react';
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
  loading = 'eager',
}: {
  name: string;
  category: string;
  imageUrl?: string;
  className?: string;
  loading?: 'eager' | 'lazy';
}) {
  const customSrc = imageUrl && imageUrl.trim().length > 0 ? imageUrl.trim() : '';
  const curatedSrc = resolveDishPhoto(name, category);
  const [fallbackTier, setFallbackTier] = useState<'custom' | 'curated' | 'emoji'>(() =>
    customSrc ? 'custom' : curatedSrc ? 'curated' : 'emoji'
  );

  useEffect(() => {
    setFallbackTier(customSrc ? 'custom' : curatedSrc ? 'curated' : 'emoji');
  }, [customSrc, curatedSrc]);

  const art = CATEGORY_ART[category] ?? { bg: '#EFEAE0', emoji: '🍽️' };
  const activeSrc =
    fallbackTier === 'custom' ? customSrc : fallbackTier === 'curated' ? curatedSrc : '';

  if (activeSrc && fallbackTier !== 'emoji') {
    return (
      <img
        src={activeSrc}
        alt={name}
        loading={loading}
        decoding="sync"
        className={className}
        onError={() => {
          if (fallbackTier === 'custom' && curatedSrc && curatedSrc !== customSrc) {
            setFallbackTier('curated');
          } else {
            setFallbackTier('emoji');
          }
        }}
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
