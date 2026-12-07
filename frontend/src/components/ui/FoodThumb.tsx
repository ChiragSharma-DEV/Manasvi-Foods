import { useState } from 'react';

const CATEGORY_ART: Record<string, { bg: string; emoji: string }> = {
  'South Indian': { bg: '#FEF3C7', emoji: '🥞' },
  Snacks: { bg: '#FFEDD5', emoji: '🥟' },
  'Rolls & Combos': { bg: '#DCFCE7', emoji: '🌯' },
  Meals: { bg: '#DBEAFE', emoji: '🍛' },
  Beverages: { bg: '#F3E8FF', emoji: '☕' },
};

export function FoodThumb({
  name,
  category,
  imageUrl,
}: {
  name: string;
  category: string;
  imageUrl?: string;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const art = CATEGORY_ART[category] ?? { bg: '#F3EFE8', emoji: '🍽️' };

  if (imageUrl && !imgFailed) {
    return (
      <img
        src={imageUrl}
        alt={name}
        loading="lazy"
        width={64}
        height={64}
        className="food-thumb"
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
