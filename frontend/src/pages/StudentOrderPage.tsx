import { useEffect, useMemo, useState } from 'react';
import { api, formatRupees } from '../api';
import { CheckoutModal } from '../components/order/CheckoutModal';
import { DishDetailModal } from '../components/order/DishDetailModal';
import { EditorialHero } from '../components/order/EditorialHero';
import { FeaturedShowcase } from '../components/order/FeaturedShowcase';
import { StudentOtpModal } from '../components/order/StudentOtpModal';
import { Badge, Button, EmptyState, FoodThumb, Skeleton, Toast } from '../components/ui';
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
  const [cart, setCart] = useState<Record<string, number>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('mf_cart') || '{}') as Record<string, number>;
      return saved && typeof saved === 'object' ? saved : {};
    } catch {
      return {};
    }
  });
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [studentName, setStudentName] = useState(() => {
    if (student?.name) return student.name;
    try {
      const d = JSON.parse(localStorage.getItem('mf_student_draft') || '{}') as { name?: string };
      return d.name ?? '';
    } catch {
      return '';
    }
  });
  const [studentPhone, setStudentPhone] = useState(() => {
    if (student?.phone) return student.phone;
    try {
      const d = JSON.parse(localStorage.getItem('mf_student_draft') || '{}') as { phone?: string };
      return d.phone ?? '';
    } catch {
      return '';
    }
  });
  const [selectedSlotId, setSelectedSlotId] = useState<string>('');
  const [cartSavedAt, setCartSavedAt] = useState<string | null>(null);
  const [pendingOrder, setPendingOrder] = useState<Order | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [otpOpen, setOtpOpen] = useState(false);
  const [pastOrders, setPastOrders] = useState<Order[]>([]);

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
    try {
      if (Object.keys(cart).length > 0) {
        localStorage.setItem('mf_cart', JSON.stringify(cart));
        setCartSavedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      } else {
        localStorage.removeItem('mf_cart');
        setCartSavedAt(null);
      }
    } catch {
      // ignore storage quota errors
    }
  }, [cart]);

  useEffect(() => {
    try {
      if (studentName || studentPhone) {
        localStorage.setItem('mf_student_draft', JSON.stringify({ name: studentName, phone: studentPhone }));
      }
    } catch {
      // ignore storage quota errors
    }
  }, [studentName, studentPhone]);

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

  return (
    <div>
      <EditorialHero
        canteenName={canteenName}
        menu={menu}
        hasCartItems={cartSummary.count > 0}
        waitEstimate={waitEstimate}
        student={student}
        onAddToCart={(item) => updateQty(item, 1)}
        onInspectDish={setDetailItem}
        onOpenOtp={() => setOtpOpen(true)}
        onStudentLogout={onStudentLogout}
        onScrollToSection={scrollToSection}
      />

      <FeaturedShowcase
        menu={menu}
        onAddToCart={(item) => updateQty(item, 1)}
        onInspectDish={setDetailItem}
        onScrollToMenu={() => scrollToSection('daily-menu')}
      />

      {/* Full Interactive Counter Menu */}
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
                        {!isOut && item.isInstant && (
                          <Badge tone="READY">⚡ {t('instantBadge')}</Badge>
                        )}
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

      {/* Closing Brand Philosophy & Minimal Footer */}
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

      {cartSummary.count > 0 && (
        <div className="sticky-cart-bar">
          <div>
            <strong>
              {cartSummary.count} {cartSummary.count === 1 ? 'item' : 'items'}
            </strong>{' '}
            • {formatRupees(cartSummary.totalPaise)}
            {cartSavedAt && (
              <div style={{ fontSize: '0.7rem', opacity: 0.85, fontWeight: 600 }}>
                ✓ Draft saved {cartSavedAt}
              </div>
            )}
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

      <DishDetailModal
        item={detailItem}
        canteenName={canteenName}
        cartQty={detailItem ? (cart[detailItem.id] ?? 0) : 0}
        estimatedWaitMinutes={waitEstimate?.estimatedWaitMinutes ?? 5}
        onClose={() => setDetailItem(null)}
        onFilterCategory={(cat) => {
          setSelectedCategory(cat);
          scrollToSection('daily-menu');
        }}
        onUpdateQty={updateQty}
      />

      <StudentOtpModal
        open={otpOpen}
        onClose={() => setOtpOpen(false)}
        onLoggedIn={onStudentLoggedIn}
      />

      <CheckoutModal
        open={checkoutOpen}
        pendingOrder={pendingOrder}
        allowMockPayment={allowMockPayment}
        submitting={submitting}
        checkoutError={checkoutError}
        cartItems={cartSummary.items}
        totalPaise={cartSummary.totalPaise}
        slots={slots}
        selectedSlotId={selectedSlotId}
        estimatedWaitMinutes={waitEstimate?.estimatedWaitMinutes ?? 4}
        studentName={studentName}
        studentPhone={studentPhone}
        onSelectSlot={setSelectedSlotId}
        onChangeName={setStudentName}
        onChangePhone={setStudentPhone}
        onSubmitOrder={handleCreateOrder}
        onMockPaySuccess={handleMockPaySuccess}
        onCancelPending={() => {
          setPendingOrder(null);
          setCheckoutOpen(false);
        }}
        onClose={() => setCheckoutOpen(false)}
      />
    </div>
  );
}
