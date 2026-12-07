import { useEffect, useMemo, useState } from 'react';
import { api, formatRupees } from '../api';
import { Badge, Button, EmptyState, FoodThumb, Modal, Skeleton, Toast } from '../components/ui';
import { HERO_EDITORIAL_SLIDES, resolveDishPhoto } from '../data/dishMedia';
import { useI18n } from '../i18n/translations';
import { MenuItem, Order, PickupSlot, StudentProfile } from '../types';

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void };
  }
}

function loadRazorpayScript(): Promise<boolean> {
  if (window.Razorpay) return Promise.resolve(true);
  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export function StudentOrderPage({
  canteenName,
  allowMockPayment,
  student,
  studentToken,
  reorderCart,
  onClearReorder,
  onStudentLoggedIn,
  onStudentLogout,
  onOrderConfirmed,
}: {
  canteenName: string;
  allowMockPayment: boolean;
  student: StudentProfile | null;
  studentToken: string | null;
  reorderCart: Record<string, number> | null;
  onClearReorder: () => void;
  onStudentLoggedIn: (student: StudentProfile, token: string) => void;
  onStudentLogout: () => void;
  onOrderConfirmed: (order: Order) => void;
}) {
  const { t } = useI18n();
  const [menu, setMenu] = useState<MenuItem[]>([]);
  const [menuFromCache, setMenuFromCache] = useState(false);
  const [slots, setSlots] = useState<PickupSlot[]>([]);
  const [waitEstimate, setWaitEstimate] = useState<{ activeOrders: number; estimatedWaitMinutes: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Editorial Hero & Showcase Interaction State
  const [activeHeroIdx, setActiveHeroIdx] = useState(0);
  const [railTab, setRailTab] = useState<'overview' | 'ingredients'>('overview');
  const [autoCycle, setAutoCycle] = useState(() => {
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return false;
    }
    return true;
  });
  const [heroHovered, setHeroHovered] = useState(false);

  // Menu Filter & Cart State
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [search, setSearch] = useState('');
  const [vegOnly, setVegOnly] = useState(false);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [favorites, setFavorites] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem('mf_favorites') || '{}') as Record<string, boolean>;
    } catch {
      return {};
    }
  });
  const [detailItem, setDetailItem] = useState<MenuItem | null>(null);
  const [cart, setCart] = useState<Record<string, number>>({});
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [studentName, setStudentName] = useState(student?.name ?? '');
  const [studentPhone, setStudentPhone] = useState(student?.phone ?? '');
  const [selectedSlotId, setSelectedSlotId] = useState<string>('');
  const [pendingOrder, setPendingOrder] = useState<Order | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  // Student OTP Login State
  const [otpOpen, setOtpOpen] = useState(false);
  const [otpPhone, setOtpPhone] = useState('');
  const [otpName, setOtpName] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [devOtpHint, setDevOtpHint] = useState<string | null>(null);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [pastOrders, setPastOrders] = useState<Order[]>([]);

  useEffect(() => {
    if (!autoCycle || heroHovered) return;
    const timer = setInterval(() => {
      setActiveHeroIdx((prev) => (prev + 1) % HERO_EDITORIAL_SLIDES.length);
    }, 5500);
    return () => clearInterval(timer);
  }, [autoCycle, heroHovered]);

  useEffect(() => {
    if (student) {
      if (!studentName) setStudentName(student.name);
      if (!studentPhone) setStudentPhone(student.phone);
      api
        .getStudentOrders(studentToken)
        .then((res) => setPastOrders(res.orders))
        .catch(() => undefined);
    } else {
      setPastOrders([]);
    }
  }, [student, studentToken]);

  useEffect(() => {
    if (reorderCart) {
      setCart(reorderCart);
      onClearReorder();
    }
  }, [reorderCart]);

  const fetchMenuAndSlots = async () => {
    try {
      const [menuRes, slotsRes, estRes] = await Promise.all([
        api.getMenu(),
        api.getPickupSlots(),
        api.getQueueEstimate(),
      ]);
      setMenu(menuRes.items);
      setMenuFromCache(menuRes.fromCache || !navigator.onLine);
      setSlots(slotsRes.slots);
      setWaitEstimate(estRes);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchMenuAndSlots();
    const es = new EventSource('/api/events');
    es.onmessage = () => {
      void fetchMenuAndSlots();
    };
    return () => es.close();
  }, []);

  const categories = useMemo(() => {
    const cats = Array.from(new Set(menu.map((m) => m.category)));
    return ['All', ...cats];
  }, [menu]);

  const filteredMenu = useMemo(() => {
    return menu.filter((item) => {
      const catOk = selectedCategory === 'All' || item.category === selectedCategory;
      const vegOk = !vegOnly || item.isVeg;
      const favOk = !favoritesOnly || Boolean(favorites[item.id]);
      const q = search.trim().toLowerCase();
      const searchOk =
        !q || item.name.toLowerCase().includes(q) || item.description.toLowerCase().includes(q);
      return catOk && vegOk && favOk && searchOk;
    });
  }, [menu, selectedCategory, vegOnly, favoritesOnly, favorites, search]);

  const activeSlide = HERO_EDITORIAL_SLIDES[activeHeroIdx];

  const findMenuMatch = (name: string): MenuItem | undefined => {
    const needle = name.toLowerCase();
    return menu.find((m) => m.name.toLowerCase().includes(needle));
  };

  const activeHeroItem = useMemo(
    () => findMenuMatch(activeSlide.matchName) ?? menu[activeHeroIdx % Math.max(1, menu.length)],
    [menu, activeSlide.matchName, activeHeroIdx]
  );

  const toggleFavorite = (id: string) => {
    setFavorites((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      localStorage.setItem('mf_favorites', JSON.stringify(next));
      return next;
    });
  };

  const cartSummary = useMemo(() => {
    let count = 0;
    let totalPaise = 0;
    const items: Array<{ item: MenuItem; qty: number }> = [];
    for (const item of menu) {
      const qty = cart[item.id] ?? 0;
      if (qty > 0) {
        count += qty;
        totalPaise += item.pricePaise * qty;
        items.push({ item, qty });
      }
    }
    return { count, totalPaise, items };
  }, [cart, menu]);

  const updateQty = (item: MenuItem, delta: number) => {
    setCart((prev) => {
      const maxAllowed = item.remainingStock !== null ? Math.min(20, item.remainingStock) : 20;
      const next = Math.max(0, Math.min(maxAllowed, (prev[item.id] ?? 0) + delta));
      if (next === 0) {
        const copy = { ...prev };
        delete copy[item.id];
        return copy;
      }
      return { ...prev, [item.id]: next };
    });
  };

  const scrollToSection = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleRequestOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setOtpError(null);
    try {
      const res = await api.requestStudentOtp(otpPhone);
      setOtpSent(true);
      setDevOtpHint(res.devOtp ?? null);
    } catch (err) {
      setOtpError((err as Error).message);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setOtpError(null);
    try {
      const res = await api.verifyStudentOtp(otpPhone, otpCode, otpName || undefined);
      onStudentLoggedIn(res.student, res.token);
      setOtpOpen(false);
      setOtpSent(false);
      setOtpCode('');
      setDevOtpHint(null);
    } catch (err) {
      setOtpError((err as Error).message);
    }
  };

  const handleReorder = (ord: Order) => {
    const nextCart: Record<string, number> = {};
    for (const oi of ord.items) {
      const menuMatch = menu.find((m) => m.id === oi.menuItemId && m.isAvailable);
      if (menuMatch) {
        nextCart[menuMatch.id] = oi.quantity;
      }
    }
    if (Object.keys(nextCart).length > 0) {
      setCart(nextCart);
      setCheckoutOpen(true);
    }
  };

  const handleCreateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cartSummary.items.length === 0) return;
    setSubmitting(true);
    setCheckoutError(null);

    try {
      const res = await api.createOrder(
        {
          studentName: studentName.trim() || 'Student',
          studentPhone: studentPhone.trim() || undefined,
          pickupSlotId: selectedSlotId || null,
          items: cartSummary.items.map(({ item, qty }) => ({ menuItemId: item.id, quantity: qty })),
        },
        studentToken
      );

      const created = res.order;
      if (created.payment?.provider === 'RAZORPAY' && created.payment.keyId) {
        const loaded = await loadRazorpayScript();
        if (!loaded || !window.Razorpay) {
          throw new Error('Could not load Razorpay Checkout SDK');
        }
        const rzp = new window.Razorpay({
          key: created.payment.keyId,
          amount: created.totalPaise,
          currency: 'INR',
          name: canteenName,
          description: `${canteenName} Order`,
          order_id: created.payment.gatewayOrderId,
          prefill: {
            name: created.studentName,
            contact: created.studentPhone ?? '',
          },
          handler: async (resp: {
            razorpay_order_id: string;
            razorpay_payment_id: string;
            razorpay_signature: string;
          }) => {
            try {
              const confirmed = await api.confirmPayment({
                gatewayOrderId: resp.razorpay_order_id,
                gatewayPaymentId: resp.razorpay_payment_id,
                signature: resp.razorpay_signature,
              });
              setCart({});
              setCheckoutOpen(false);
              setPendingOrder(null);
              onOrderConfirmed(confirmed.order);
            } catch (confirmErr) {
              setCheckoutError((confirmErr as Error).message);
            }
          },
        });
        rzp.open();
      } else if (allowMockPayment) {
        setPendingOrder(created);
      } else {
        setCheckoutError('Online payment gateway is required in production.');
      }
    } catch (err) {
      setCheckoutError((err as Error).message);
      void fetchMenuAndSlots();
    } finally {
      setSubmitting(false);
    }
  };

  const handleMockPaySuccess = async () => {
    if (!pendingOrder?.payment) return;
    setSubmitting(true);
    setCheckoutError(null);
    try {
      const confirmed = await api.mockCompletePayment(pendingOrder.payment.gatewayOrderId);
      setCart({});
      setCheckoutOpen(false);
      setPendingOrder(null);
      onOrderConfirmed(confirmed.order);
    } catch (err) {
      setCheckoutError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const heroImageSrc = activeHeroItem
    ? resolveDishPhoto(activeHeroItem.name, activeHeroItem.category, activeHeroItem.imageUrl)
    : activeSlide.image;

  const isHeroItemOut = activeHeroItem
    ? !activeHeroItem.isAvailable ||
      (activeHeroItem.remainingStock !== null && activeHeroItem.remainingStock <= 0)
    : false;

  return (
    <div>
      {/* ====================================================================
          SECTION 1: IMMERSIVE IMAGE-LED EDITORIAL HERO
          ==================================================================== */}
      <section
        className={`editorial-hero ${cartSummary.count > 0 ? 'has-cart' : ''}`}
        aria-label="Featured dishes"
        onMouseEnter={() => setHeroHovered(true)}
        onMouseLeave={() => setHeroHovered(false)}
      >
        <div className="hero-ribbon-wrap" aria-hidden="true">
          <svg
            className="hero-ribbon-svg"
            viewBox="0 0 1440 760"
            preserveAspectRatio="none"
            fill="none"
          >
            <path
              className="hero-ribbon-path"
              d="M-120,620 C240,560 440,220 790,190 C1120,160 1280,30 1560,-40 L1560,180 C1280,250 1120,380 790,410 C450,440 240,730 -120,760 Z"
              fill={activeSlide.ribbonColor}
            />
          </svg>
        </div>

        <div className="editorial-container" style={{ margin: 'auto' }}>
          <div className="hero-grid">
            {/* Left/Center Stage: Giant Circular Plate + Oversized Stacked Title */}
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
                      onClick={() => updateQty(activeHeroItem, 1)}
                    >
                      {isHeroItemOut
                        ? t('soldOut')
                        : `+ Add to tray — ${formatRupees(activeHeroItem.pricePaise)}`}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="hero-inline-cta"
                      onClick={() => scrollToSection('daily-menu')}
                    >
                      Explore full menu
                    </button>
                  )}

                  {activeHeroItem && (
                    <button
                      type="button"
                      className="hero-inline-link"
                      onClick={() => setDetailItem(activeHeroItem)}
                    >
                      Explore dish ↗
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Right Editorial Info Rail */}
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
                <span
                  className="hero-index-pill"
                  style={{ backgroundColor: activeSlide.badgeBg }}
                >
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
                    onClick={() => setOtpOpen(true)}
                    style={{ fontSize: '0.78rem' }}
                  >
                    {t('studentSignIn')}
                  </button>
                )}
              </div>
            </aside>
          </div>
        </div>

        {/* Bottom Thumbnail Selector Dock + Scroll Cue */}
        <div className="editorial-container hero-dock">
          <div className="hero-thumbs-row" role="tablist" aria-label="Select featured dish">
            {HERO_EDITORIAL_SLIDES.map((slide, idx) => {
              const matched = findMenuMatch(slide.matchName);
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
              onClick={() => scrollToSection('daily-menu')}
              style={{ borderBottom: 'none', padding: 0 }}
            >
              Our menu ↓
            </button>
            <span>Fresh campus plates · Instant UPI &amp; token coupons</span>
            <button
              type="button"
              className="hero-inline-link"
              onClick={() => scrollToSection('showcase-favorites')}
              aria-label="Scroll to favourites"
              style={{ borderBottom: 'none', padding: 0 }}
            >
              ↓
            </button>
          </div>
        </div>
      </section>

      {/* ====================================================================
          SECTION 2: "Find your new favourite." SHOWCASE (Alternating Cream)
          ==================================================================== */}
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
              const matched = findMenuMatch(slide.matchName);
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
                        setDetailItem(matched);
                      } else {
                        scrollToSection('daily-menu');
                      }
                    }}
                  >
                    <img src={imgSrc} alt={matched?.name ?? slide.shortLabel} loading="lazy" decoding="async" />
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
                          if (matched) setDetailItem(matched);
                        }}
                      >
                        Discover the dish ↗
                      </button>
                      {matched && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={isOut}
                          onClick={() => updateQty(matched, 1)}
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

      {/* ====================================================================
          SECTION 3: FULL INTERACTIVE COUNTER MENU (Preserved Ordering Engine)
          ==================================================================== */}
      <section id="daily-menu" className="editorial-menu-section" aria-label="Full canteen menu">
        <div className="editorial-container">
          <div className="editorial-meta-bar">
            <span>{canteenName} · Live Counter</span>
            <span>{menu.length} Dishes</span>
          </div>

          <div className="menu-section-head">
            <div>
              <h2 className="editorial-h2" style={{ fontSize: 'clamp(1.75rem, 3.2vw, 2.5rem)' }}>
                {t('orderHeadline')}
              </h2>
              <p className="muted" style={{ margin: '6px 0 0' }}>
                {waitEstimate
                  ? `Est. prep time: ~${waitEstimate.estimatedWaitMinutes} min · ${waitEstimate.activeOrders} active in kitchen`
                  : 'Pay via UPI and receive your instant token & counter coupons.'}
              </p>
            </div>

            <div className="row" style={{ gap: 8 }}>
              {pastOrders.length > 0 && (
                <Button variant="outline" size="sm" onClick={() => handleReorder(pastOrders[0])}>
                  {t('reorderLast')} (#{pastOrders[0].tokenNo ?? '—'})
                </Button>
              )}
              <button
                type="button"
                className="icon-circle-btn"
                aria-label={favoritesOnly ? 'Show all dishes' : 'Show favorite dishes'}
                aria-pressed={favoritesOnly}
                onClick={() => setFavoritesOnly((f) => !f)}
                style={
                  favoritesOnly
                    ? { background: 'var(--red)', borderColor: 'var(--red)', color: '#ffffff' }
                    : undefined
                }
              >
                {favoritesOnly ? '♥' : '♡'}
              </button>
            </div>
          </div>

          <div className="menu-controls-bar">
            <div className="search-row">
              <div className="search-wrap">
                <span className="search-icon" aria-hidden="true">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="11" cy="11" r="8" />
                    <path d="m21 21-4.3-4.3" />
                  </svg>
                </span>
                <input
                  className="search-input"
                  aria-label="Search menu items"
                  placeholder={t('searchPlaceholder')}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <button
                type="button"
                className={`filter-icon-btn ${vegOnly ? 'veg-active' : ''}`}
                aria-label={vegOnly ? 'Showing Veg only — click to show all' : 'Filter Veg only'}
                aria-pressed={vegOnly}
                title={vegOnly ? 'Veg Only Active' : 'Filter Veg Only'}
                onClick={() => setVegOnly((v) => !v)}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="4" y1="21" x2="4" y2="14" />
                  <line x1="4" y1="10" x2="4" y2="3" />
                  <line x1="12" y1="21" x2="12" y2="12" />
                  <line x1="12" y1="8" x2="12" y2="3" />
                  <line x1="20" y1="21" x2="20" y2="16" />
                  <line x1="20" y1="12" x2="20" y2="3" />
                  <line x1="1" y1="14" x2="7" y2="14" />
                  <line x1="9" y1="8" x2="15" y2="8" />
                  <line x1="17" y1="16" x2="23" y2="16" />
                </svg>
              </button>
            </div>

            <div className="row" style={{ gap: 10 }}>
              <div className="chips" role="tablist" aria-label="Menu categories">
                {categories.map((cat) => (
                  <button
                    key={cat}
                    role="tab"
                    aria-selected={selectedCategory === cat}
                    className={`chip ${selectedCategory === cat ? 'active' : ''}`}
                    onClick={() => setSelectedCategory(cat)}
                  >
                    {cat === 'All' ? t('allCategories') : cat}
                  </button>
                ))}
              </div>
              {vegOnly && <Badge tone="READY">Veg Only</Badge>}
            </div>
          </div>

          {menuFromCache && (
            <div
              role="status"
              aria-live="polite"
              style={{
                background: '#FEF3C7',
                color: '#92400E',
                border: '1px solid #F59E0B',
                borderRadius: 14,
                padding: '10px 14px',
                fontWeight: 600,
                marginBottom: 16,
              }}
            >
              ⚠️ {t('menuOutdatedNotice')}
            </div>
          )}

          {error && <Toast type="error" message={error} onDismiss={() => setError(null)} />}
          {loading && <Skeleton count={4} height={160} />}

          {!loading && filteredMenu.length === 0 ? (
            <EmptyState
              icon="🔍"
              title="No matching dishes"
              description="Try clearing your search or choosing another category."
              action={
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setSearch('');
                    setSelectedCategory('All');
                    setVegOnly(false);
                    setFavoritesOnly(false);
                  }}
                >
                  Show Full Menu
                </Button>
              }
            />
          ) : (
            <div className="grid-2">
              {filteredMenu.map((item) => {
                const qty = cart[item.id] ?? 0;
                const isOut =
                  !item.isAvailable || (item.remainingStock !== null && item.remainingStock <= 0);
                const isFav = Boolean(favorites[item.id]);
                return (
                  <div key={item.id} className={`menu-card dish-card ${isOut ? 'sold-out' : ''}`}>
                    <div
                      className="dish-media-wrap"
                      onClick={() => setDetailItem(item)}
                      role="button"
                      tabIndex={0}
                      aria-label={`View details for ${item.name}`}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setDetailItem(item);
                        }
                      }}
                    >
                      <FoodThumb
                        name={item.name}
                        category={item.category}
                        imageUrl={item.imageUrl}
                      />
                      <span
                        className="dish-veg-badge"
                        role="img"
                        aria-label={item.isVeg ? 'Vegetarian' : 'Non-vegetarian'}
                      >
                        <span
                          style={{
                            width: 12,
                            height: 12,
                            borderRadius: 3,
                            border: `2px solid ${item.isVeg ? '#16a34a' : '#ef231a'}`,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <span
                            style={{
                              width: 6,
                              height: 6,
                              borderRadius: 99,
                              background: item.isVeg ? '#16a34a' : '#ef231a',
                            }}
                          />
                        </span>
                      </span>
                      <button
                        type="button"
                        className={`dish-fav-btn ${isFav ? 'active' : ''}`}
                        aria-label={
                          isFav
                            ? `Remove ${item.name} from favorites`
                            : `Save ${item.name} to favorites`
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleFavorite(item.id);
                        }}
                      >
                        {isFav ? '♥' : '♡'}
                      </button>
                    </div>

                    <div>
                      <div className="row" style={{ gap: 6, alignItems: 'flex-start' }}>
                        <h3
                          className="menu-title"
                          style={{ cursor: 'pointer' }}
                          onClick={() => setDetailItem(item)}
                        >
                          {item.name}
                        </h3>
                        {isOut && <Badge tone="SOLD_OUT">{t('soldOut')}</Badge>}
                        {!isOut && item.isLowStock && item.remainingStock !== null && (
                          <Badge tone="PREPARING">Only {item.remainingStock} left</Badge>
                        )}
                      </div>
                      {item.description && <p className="menu-desc">{item.description}</p>}
                    </div>

                    <div className="dish-footer">
                      <span className="price-pill">{formatRupees(item.pricePaise)}</span>

                      {isOut ? (
                        <Button variant="outline" size="sm" disabled>
                          {t('unavailable')}
                        </Button>
                      ) : qty === 0 ? (
                        <Button size="sm" onClick={() => updateQty(item, 1)}>
                          {t('add')}
                        </Button>
                      ) : (
                        <div className="qty-control">
                          <button
                            type="button"
                            className="qty-btn"
                            aria-label={`Decrease ${item.name} quantity`}
                            onClick={() => updateQty(item, -1)}
                          >
                            −
                          </button>
                          <strong>{qty}</strong>
                          <button
                            type="button"
                            className="qty-btn qty-btn-plus"
                            aria-label={`Increase ${item.name} quantity`}
                            onClick={() => updateQty(item, 1)}
                          >
                            +
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* ====================================================================
          SECTION 4: CLOSING BRAND PHILOSOPHY & MINIMAL FOOTER
          ==================================================================== */}
      <section className="editorial-philosophy" aria-label="Our culinary philosophy">
        <div className="philosophy-inner">
          <div className="hero-eyebrow" style={{ marginBottom: 14 }}>
            The {canteenName} Philosophy
          </div>
          <h2 className="editorial-h2">
            A good day starts
            <span className="editorial-serif-italic">with a great plate.</span>
          </h2>
          <p className="philosophy-copy">
            Food brings the campus to the same table. Honest spices, fresh batches off the tawa, and an effortless token counter built for zero rush.
          </p>
          <button
            type="button"
            className="hero-inline-cta"
            onClick={() => scrollToSection('daily-menu')}
          >
            Meet your next favourite ↗
          </button>
        </div>

        <footer className="editorial-footer">
          <strong style={{ letterSpacing: '0.06em', textTransform: 'uppercase' }}>
            {canteenName}
          </strong>
          <span>Fresh campus kitchen · UPI, pickup slots &amp; live tokens</span>
          <button
            type="button"
            className="hero-inline-link"
            style={{ borderBottom: 'none', padding: 0, fontSize: '0.8rem' }}
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
          >
            Back to top ↑
          </button>
        </footer>
      </section>

      {/* ====================================================================
          STICKY FLOATING CART PILL BAR & PRESERVED MODALS
          ==================================================================== */}
      {cartSummary.count > 0 && (
        <div className="sticky-cart-bar">
          <div>
            <strong>
              {cartSummary.count} {cartSummary.count === 1 ? 'item' : 'items'}
            </strong>{' '}
            • {formatRupees(cartSummary.totalPaise)}
          </div>
          <Button
            size="sm"
            onClick={() => {
              setCheckoutError(null);
              setPendingOrder(null);
              setCheckoutOpen(true);
            }}
          >
            {t('viewCartPay')}
          </Button>
        </div>
      )}

      <Modal
        open={Boolean(detailItem)}
        title={detailItem?.name ?? 'Dish Details'}
        onClose={() => setDetailItem(null)}
      >
        {detailItem && (
          <div className="stack">
            <div className="dish-media-wrap" style={{ height: 210, cursor: 'default' }}>
              <FoodThumb
                name={detailItem.name}
                category={detailItem.category}
                imageUrl={detailItem.imageUrl}
              />
            </div>

            <div className="vendor-banner">
              <div>
                <div style={{ fontWeight: 700, fontSize: '0.95rem' }}>{canteenName}</div>
                <div className="muted" style={{ fontSize: '0.8rem' }}>
                  {detailItem.category} • Fresh Canteen Kitchen
                </div>
              </div>
              <Button
                size="sm"
                onClick={() => {
                  setSelectedCategory(detailItem.category);
                  setDetailItem(null);
                  scrollToSection('daily-menu');
                }}
              >
                View
              </Button>
            </div>

            <div className="detail-stat-grid">
              <div className="detail-stat-tile active">
                <span>🔥</span>
                <strong>Freshly Made</strong>
              </div>
              <div className="detail-stat-tile">
                <span>⏱</span>
                <strong>~{waitEstimate?.estimatedWaitMinutes ?? 5} min</strong>
              </div>
              <div className="detail-stat-tile">
                <span>{detailItem.isVeg ? '🌿' : '🍗'}</span>
                <strong>{detailItem.isVeg ? 'Pure Veg' : 'Non-Veg'}</strong>
              </div>
              <div className="detail-stat-tile">
                <span>♥</span>
                <strong>
                  {detailItem.remainingStock !== null
                    ? `${detailItem.remainingStock} left`
                    : 'In Stock'}
                </strong>
              </div>
            </div>

            <div>
              <h4 style={{ margin: '0 0 4px', fontSize: '0.95rem' }}>Description</h4>
              <p className="muted" style={{ margin: 0, lineHeight: 1.5 }}>
                {detailItem.description ||
                  `Freshly prepared ${detailItem.name} from ${canteenName}'s ${detailItem.category} counter.`}
              </p>
            </div>

            <div className="row" style={{ marginTop: 6 }}>
              <div className="qty-control">
                <button
                  type="button"
                  className="qty-btn"
                  aria-label={`Decrease ${detailItem.name} quantity`}
                  onClick={() => updateQty(detailItem, -1)}
                  disabled={(cart[detailItem.id] ?? 0) === 0}
                >
                  −
                </button>
                <strong style={{ minWidth: 24, textAlign: 'center' }}>
                  {String(cart[detailItem.id] ?? 0).padStart(2, '0')}
                </strong>
                <button
                  type="button"
                  className="qty-btn qty-btn-plus"
                  aria-label={`Increase ${detailItem.name} quantity`}
                  onClick={() => updateQty(detailItem, 1)}
                  disabled={
                    !detailItem.isAvailable ||
                    (detailItem.remainingStock !== null && detailItem.remainingStock <= 0)
                  }
                >
                  +
                </button>
              </div>

              <Button
                style={{ flex: 1 }}
                disabled={
                  !detailItem.isAvailable ||
                  (detailItem.remainingStock !== null && detailItem.remainingStock <= 0)
                }
                onClick={() => {
                  if ((cart[detailItem.id] ?? 0) === 0) {
                    updateQty(detailItem, 1);
                  }
                  setDetailItem(null);
                }}
              >
                {(cart[detailItem.id] ?? 0) > 0
                  ? `Done • ${formatRupees(detailItem.pricePaise * (cart[detailItem.id] ?? 1))}`
                  : `Add to cart • ${formatRupees(detailItem.pricePaise)}`}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={otpOpen} title={t('studentSignIn')} onClose={() => setOtpOpen(false)}>
        {otpError && <Toast type="error" message={otpError} />}
        {!otpSent ? (
          <form className="stack" onSubmit={handleRequestOtp}>
            <div>
              <label className="label">Mobile Number (10 digits)</label>
              <input
                className="input"
                required
                placeholder="9876543210"
                value={otpPhone}
                onChange={(e) => setOtpPhone(e.target.value)}
              />
            </div>
            <div>
              <label className="label">{t('yourName')}</label>
              <input
                className="input"
                placeholder="e.g. Aarav Sharma"
                value={otpName}
                onChange={(e) => setOtpName(e.target.value)}
              />
            </div>
            <Button type="submit">Send OTP</Button>
          </form>
        ) : (
          <form className="stack" onSubmit={handleVerifyOtp}>
            {devOtpHint && (
              <Toast type="info" message={`Mock SMS OTP (dev/demo): ${devOtpHint}`} />
            )}
            <div>
              <label className="label">Enter 6-digit OTP</label>
              <input
                className="input"
                required
                placeholder="123456"
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value)}
              />
            </div>
            <Button variant="green" type="submit">
              Verify &amp; Sign In
            </Button>
          </form>
        )}
      </Modal>

      <Modal
        open={checkoutOpen}
        title={pendingOrder ? 'Mock UPI Payment' : t('confirmOrder')}
        disableClose={submitting}
        onClose={() => setCheckoutOpen(false)}
      >
        {checkoutError && <Toast type="error" message={checkoutError} />}
        {!pendingOrder ? (
          <form className="stack" onSubmit={handleCreateOrder}>
            <div className="card" style={{ background: 'var(--surface-alt)' }}>
              {cartSummary.items.map(({ item, qty }) => (
                <div key={item.id} className="row" style={{ padding: '4px 0' }}>
                  <span>
                    {qty}× {item.name}
                  </span>
                  <strong>{formatRupees(item.pricePaise * qty)}</strong>
                </div>
              ))}
              <hr style={{ border: 'none', borderTop: '1px dashed var(--border)', margin: '8px 0' }} />
              <div className="row">
                <strong>Total (server-verified)</strong>
                <strong>{formatRupees(cartSummary.totalPaise)}</strong>
              </div>
            </div>

            <div>
              <label className="label">{t('pickupSlotLabel')}</label>
              <select
                className="select"
                value={selectedSlotId}
                onChange={(e) => setSelectedSlotId(e.target.value)}
              >
                <option value="">
                  Immediate / Counter Queue (~{waitEstimate?.estimatedWaitMinutes ?? 4} min)
                </option>
                {slots.map((slot) => (
                  <option key={slot.id} value={slot.id} disabled={slot.remainingCapacity <= 0}>
                    {slot.label} ({slot.remainingCapacity > 0 ? `${slot.remainingCapacity} left` : 'FULL'})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="label">{t('yourName')}</label>
              <input
                className="input"
                required
                placeholder="e.g. Aarav Sharma"
                value={studentName}
                onChange={(e) => setStudentName(e.target.value)}
              />
            </div>

            <div>
              <label className="label">{t('phoneLabel')}</label>
              <input
                className="input"
                placeholder="e.g. 9876543210"
                value={studentPhone}
                onChange={(e) => setStudentPhone(e.target.value)}
              />
            </div>

            <Button type="submit" loading={submitting}>
              {submitting ? 'Creating Order…' : `${t('proceedToPay')} ${formatRupees(cartSummary.totalPaise)}`}
            </Button>
          </form>
        ) : allowMockPayment ? (
          <div className="stack">
            <Toast type="info" message={`Test Mode (Mock Payment Provider). Order ID: ${pendingOrder.id.slice(0, 8)}`} />
            <div className="card" style={{ background: 'var(--surface-alt)', textAlign: 'center' }}>
              <div className="muted">Amount Payable via UPI</div>
              <div style={{ fontSize: '2rem', fontWeight: 900 }}>
                {formatRupees(pendingOrder.totalPaise)}
              </div>
              <div className="muted">Gateway Order: {pendingOrder.payment?.gatewayOrderId}</div>
            </div>
            <Button variant="green" loading={submitting} onClick={handleMockPaySuccess}>
              {submitting ? 'Confirming Payment…' : 'Simulate UPI Payment Success'}
            </Button>
            <Button
              variant="outline"
              disabled={submitting}
              onClick={() => {
                setPendingOrder(null);
                setCheckoutOpen(false);
              }}
            >
              Cancel
            </Button>
          </div>
        ) : (
          <Toast type="error" message="Simulated payments are disabled in production. Please use Razorpay checkout." />
        )}
      </Modal>
    </div>
  );
}
