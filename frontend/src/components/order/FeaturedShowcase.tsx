import { formatRupees } from '../../api';
import { findMenuMatch, HERO_EDITORIAL_SLIDES, resolveDishPhoto } from '../../data/dishMedia';
import { useI18n } from '../../i18n/translations';
import { MenuItem } from '../../types';
import { Button } from '../ui';

export function FeaturedShowcase({
  menu,
  onAddToCart,
  onInspectDish,
  onScrollToMenu,
}: {
  menu: MenuItem[];
  onAddToCart: (item: MenuItem) => void;
  onInspectDish: (item: MenuItem) => void;
  onScrollToMenu: () => void;
}) {
  const { t } = useI18n();

  return (
    <section
      id="showcase-favorites"
      className="editorial-showcase"
      aria-label="Signature favourites"
    >
      <div className="editorial-container">
        <div className="editorial-meta-bar">
          <span>From our kitchen, with love</span>
          <span>01 — 04</span>
        </div>

        <div className="editorial-split-head">
          <h2 className="editorial-h2">
            Find your
            <span className="editorial-serif-italic">new favourite.</span>
          </h2>
          <p className="editorial-intro-copy">
            Our campus favourites. A little taste of home. Four plates worth slowing down for between classes.
          </p>
        </div>

        <div className="showcase-grid">
          {HERO_EDITORIAL_SLIDES.map((slide) => {
            const matched = findMenuMatch(menu, slide.matchName);
            const imgSrc = matched
              ? resolveDishPhoto(matched.name, matched.category, matched.imageUrl)
              : slide.image;
            const isOut = matched
              ? !matched.isAvailable ||
                (matched.remainingStock !== null && matched.remainingStock <= 0)
              : false;

            return (
              <article key={slide.indexLabel} className="showcase-item">
                <button
                  type="button"
                  className="showcase-plate-link"
                  aria-label={`Inspect ${matched?.name ?? slide.shortLabel}`}
                  onClick={() => {
                    if (matched) {
                      onInspectDish(matched);
                    } else {
                      onScrollToMenu();
                    }
                  }}
                >
                  <img
                    src={imgSrc}
                    alt={matched?.name ?? slide.shortLabel}
                    loading="lazy"
                    decoding="async"
                  />
                </button>

                <div className="showcase-caption">
                  <span className="showcase-index">{slide.indexLabel} —</span>
                  <div className="showcase-title-row">
                    <h3 className="showcase-dish-name">{matched?.name ?? slide.shortLabel}</h3>
                    {matched && (
                      <strong style={{ fontSize: '0.92rem' }}>
                        {formatRupees(matched.pricePaise)}
                      </strong>
                    )}
                  </div>
                  <div className="showcase-actions">
                    <button
                      type="button"
                      className="hero-inline-link"
                      style={{ fontSize: '0.8rem' }}
                      onClick={() => {
                        if (matched) {
                          onInspectDish(matched);
                        } else {
                          onScrollToMenu();
                        }
                      }}
                    >
                      Discover the dish ↗
                    </button>
                    {matched && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={isOut}
                        onClick={() => onAddToCart(matched)}
                      >
                        {isOut ? t('soldOut') : t('add')}
                      </Button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
