import { useEffect, useState } from 'react';
import { formatRupees } from '../../api';
import { findMenuMatch, HERO_EDITORIAL_SLIDES, resolveDishPhoto } from '../../data/dishMedia';
import { useI18n } from '../../i18n/translations';
import { MenuItem, StudentProfile } from '../../types';

export function EditorialHero({
  canteenName,
  menu,
  hasCartItems,
  waitEstimate,
  student,
  onAddToCart,
  onInspectDish,
  onOpenOtp,
  onStudentLogout,
  onScrollToSection,
}: {
  canteenName: string;
  menu: MenuItem[];
  hasCartItems: boolean;
  waitEstimate: { activeOrders: number; estimatedWaitMinutes: number } | null;
  student: StudentProfile | null;
  onAddToCart: (item: MenuItem) => void;
  onInspectDish: (item: MenuItem) => void;
  onOpenOtp: () => void;
  onStudentLogout: () => void;
  onScrollToSection: (id: string) => void;
}) {
  const { t } = useI18n();
  const [activeHeroIdx, setActiveHeroIdx] = useState(0);
  const [railTab, setRailTab] = useState<'overview' | 'ingredients'>('overview');
  const [autoCycle, setAutoCycle] = useState(() => {
    if (
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      return false;
    }
    return true;
  });
  const [heroHovered, setHeroHovered] = useState(false);

  useEffect(() => {
    if (!autoCycle || heroHovered) return;
    const timer = setInterval(() => {
      setActiveHeroIdx((prev) => (prev + 1) % HERO_EDITORIAL_SLIDES.length);
    }, 5500);
    return () => clearInterval(timer);
  }, [autoCycle, heroHovered]);

  const activeSlide = HERO_EDITORIAL_SLIDES[activeHeroIdx];
  const activeHeroItem =
    findMenuMatch(menu, activeSlide.matchName) ?? menu[activeHeroIdx % Math.max(1, menu.length)];
  const heroImageSrc = activeHeroItem
    ? resolveDishPhoto(activeHeroItem.name, activeHeroItem.category, activeHeroItem.imageUrl)
    : activeSlide.image;
  const isHeroItemOut = activeHeroItem
    ? !activeHeroItem.isAvailable ||
      (activeHeroItem.remainingStock !== null && activeHeroItem.remainingStock <= 0)
    : false;

  return (
    <section
      className={`editorial-hero ${hasCartItems ? 'has-cart' : ''}`}
      aria-label="Featured dishes"
      onMouseEnter={() => setHeroHovered(true)}
      onMouseLeave={() => setHeroHovered(false)}
    >
      <div className="hero-ribbon-wrap" aria-hidden="true">
        <svg className="hero-ribbon-svg" viewBox="0 0 1440 760" preserveAspectRatio="none" fill="none">
          <path
            className="hero-ribbon-path"
            d="M-120,620 C240,560 440,220 790,190 C1120,160 1280,30 1560,-40 L1560,180 C1280,250 1120,380 790,410 C450,440 240,730 -120,760 Z"
            fill={activeSlide.ribbonColor}
          />
        </svg>
      </div>

      <div className="editorial-container" style={{ margin: 'auto' }}>
        <div className="hero-grid">
          <div className="hero-stage">
            <div key={`plate-${activeSlide.indexLabel}`} className="hero-plate-frame">
              <img
                src={heroImageSrc}
                alt={activeHeroItem?.name ?? activeSlide.shortLabel}
                className="hero-plate-img"
                loading="eager"
                decoding="async"
              />
            </div>

            <div key={`title-${activeSlide.indexLabel}`} className="hero-title-group">
              <div className="hero-eyebrow">{activeSlide.eyebrow}</div>
              <h1 className="hero-display-title">
                <span>{activeSlide.titleLine1}</span>
                <span>{activeSlide.titleLine2}</span>
              </h1>

              <div className="hero-actions-row">
                {activeHeroItem ? (
                  <button
                    type="button"
                    className="hero-inline-cta"
                    disabled={isHeroItemOut}
                    onClick={() => onAddToCart(activeHeroItem)}
                  >
                    {isHeroItemOut
                      ? t('soldOut')
                      : `+ Add to tray — ${formatRupees(activeHeroItem.pricePaise)}`}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="hero-inline-cta"
                    onClick={() => onScrollToSection('daily-menu')}
                  >
                    Explore full menu
                  </button>
                )}

                {activeHeroItem && (
                  <button
                    type="button"
                    className="hero-inline-link"
                    onClick={() => onInspectDish(activeHeroItem)}
                  >
                    Explore dish ↗
                  </button>
                )}
              </div>
            </div>
          </div>

          <aside className="hero-rail" aria-label="Dish story and live kitchen status">
            <div className="hero-rail-tabs" role="tablist" aria-label="Dish details">
              <button
                type="button"
                role="tab"
                aria-selected={railTab === 'overview'}
                className={`hero-rail-tab ${railTab === 'overview' ? 'active' : ''}`}
                onClick={() => setRailTab('overview')}
              >
                Overview
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={railTab === 'ingredients'}
                className={`hero-rail-tab ${railTab === 'ingredients' ? 'active' : ''}`}
                onClick={() => setRailTab('ingredients')}
              >
                Ingredients
              </button>
            </div>

            <div className="hero-rail-badge-row">
              <span className="hero-index-pill" style={{ backgroundColor: activeSlide.badgeBg }}>
                {activeSlide.indexLabel}
              </span>
              <div>
                <div className="hero-rail-kicker">{activeSlide.badgeTag}</div>
                <div style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
                  {activeSlide.prepNote}
                </div>
              </div>
            </div>

            <h2 className="hero-rail-heading">{activeSlide.editorialHeading}</h2>
            <p className="hero-rail-copy">
              {railTab === 'overview' ? activeSlide.overviewText : activeSlide.ingredientsText}
            </p>

            <div className="hero-rail-meta">
              <span>
                {waitEstimate
                  ? `Kitchen: ~${waitEstimate.estimatedWaitMinutes} min · ${waitEstimate.activeOrders} active`
                  : `${canteenName} · Fresh counter`}
              </span>
              {student ? (
                <button
                  type="button"
                  className="hero-inline-link"
                  onClick={onStudentLogout}
                  style={{ fontSize: '0.78rem' }}
                >
                  Hi {student.name.split(' ')[0]} · {t('signOut')}
                </button>
              ) : (
                <button
                  type="button"
                  className="hero-inline-link"
                  onClick={onOpenOtp}
                  style={{ fontSize: '0.78rem' }}
                >
                  {t('studentSignIn')}
                </button>
              )}
            </div>
          </aside>
        </div>
      </div>

      <div className="editorial-container hero-dock">
        <div className="hero-thumbs-row" role="tablist" aria-label="Select featured dish">
          {HERO_EDITORIAL_SLIDES.map((slide, idx) => {
            const matched = findMenuMatch(menu, slide.matchName);
            const thumbSrc = matched
              ? resolveDishPhoto(matched.name, matched.category, matched.imageUrl)
              : slide.image;
            const isActive = idx === activeHeroIdx;
            return (
              <button
                key={slide.indexLabel}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={`hero-thumb-btn ${isActive ? 'active' : ''}`}
                onClick={() => {
                  setActiveHeroIdx(idx);
                  setAutoCycle(false);
                }}
              >
                <span className="hero-thumb-circle">
                  <img src={thumbSrc} alt="" loading="eager" decoding="async" />
                </span>
                <span className="hero-thumb-label">{slide.shortLabel}</span>
              </button>
            );
          })}
          <button
            type="button"
            className="hero-cycle-btn"
            aria-label={autoCycle ? 'Pause dish rotation' : 'Play dish rotation'}
            title={autoCycle ? 'Pause rotation' : 'Resume rotation'}
            onClick={() => setAutoCycle((c) => !c)}
          >
            {autoCycle ? '⏸' : '▶'}
          </button>
        </div>

        <div className="hero-bottom-bar">
          <button
            type="button"
            className="hero-inline-link"
            onClick={() => onScrollToSection('daily-menu')}
            style={{ borderBottom: 'none', padding: 0 }}
          >
            Our menu ↓
          </button>
          <span>Fresh campus plates · Instant UPI &amp; token coupons</span>
          <button
            type="button"
            className="hero-inline-link"
            onClick={() => onScrollToSection('showcase-favorites')}
            aria-label="Scroll to favourites"
            style={{ borderBottom: 'none', padding: 0 }}
          >
            ↓
          </button>
        </div>
      </div>
    </section>
  );
}
