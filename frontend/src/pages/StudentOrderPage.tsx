import { useEffect, useMemo, useState } from 'react';
import { api, formatRupees } from '../api';
import { Badge, Button, Card, EmptyState, FoodThumb, Modal, Skeleton, Toast } from '../components/ui';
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
  const [cart, setCart] = useState<Record<string, number>>({});
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [studentName, setStudentName] = useState(student?.name ?? '');
  const [studentPhone, setStudentPhone] = useState(student?.phone ?? '');
  const [selectedSlotId, setSelectedSlotId] = useState<string>('');
  const [pendingOrder, setPendingOrder] = useState<Order | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  const [otpOpen, setOtpOpen] = useState(false);
  const [otpPhone, setOtpPhone] = useState('');
  const [otpName, setOtpName] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [devOtpHint, setDevOtpHint] = useState<string | null>(null);
  const [otpError, setOtpError] = useState<string | null>(null);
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
      const q = search.trim().toLowerCase();
      const searchOk =
        !q || item.name.toLowerCase().includes(q) || item.description.toLowerCase().includes(q);
      return catOk && searchOk;
    });
  }, [menu, selectedCategory, search]);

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

  return (
    <div className="stack">
      <Card className="stack">
        <div className="row">
          <div>
            <h1 style={{ margin: 0, fontSize: '1.25rem' }}>{t('orderHeadline')}</h1>
            <p className="muted" style={{ margin: '2px 0 0' }}>
              {waitEstimate
                ? `Est. prep time: ~${waitEstimate.estimatedWaitMinutes} min (${waitEstimate.activeOrders} active in kitchen)`
                : 'Pay via UPI and get your instant token & counter coupons.'}
            </p>
          </div>
          <div>
            {student ? (
              <div className="row" style={{ gap: 8 }}>
                <Badge tone="READY">
                  {student.name} ({student.phone})
                </Badge>
                <Button variant="outline" size="sm" onClick={onStudentLogout}>
                  {t('signOut')}
                </Button>
              </div>
            ) : (
              <Button variant="outline" size="sm" onClick={() => setOtpOpen(true)}>
                {t('studentSignIn')}
              </Button>
            )}
          </div>
        </div>

        {pastOrders.length > 0 && (
          <div className="row" style={{ background: 'var(--surface-alt)', padding: 10, borderRadius: 10 }}>
            <span className="muted">
              Last order: <strong>Token #{pastOrders[0].tokenNo ?? '—'}</strong> (
              {pastOrders[0].items.map((i) => `${i.quantity}x ${i.itemName}`).join(', ')})
            </span>
            <Button size="sm" onClick={() => handleReorder(pastOrders[0])}>
              {t('reorderLast')}
            </Button>
          </div>
        )}

        <input
          className="input"
          aria-label="Search menu items"
          placeholder={t('searchPlaceholder')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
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
      </Card>

      {menuFromCache && (
        <div
          role="status"
          aria-live="polite"
          style={{
            background: '#FEF3C7',
            color: '#92400E',
            border: '1px solid #F59E0B',
            borderRadius: 10,
            padding: '10px 14px',
            fontWeight: 600,
          }}
        >
          ⚠️ {t('menuOutdatedNotice')}
        </div>
      )}

      {error && <Toast type="error" message={error} onDismiss={() => setError(null)} />}
      {loading && <Skeleton count={4} height={82} />}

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
            const isOut = !item.isAvailable || (item.remainingStock !== null && item.remainingStock <= 0);
            return (
              <div key={item.id} className={`card menu-card ${isOut ? 'sold-out' : ''}`}>
                <FoodThumb name={item.name} category={item.category} imageUrl={item.imageUrl} />
                <div style={{ flex: 1 }}>
                  <div className="row" style={{ justifyContent: 'flex-start', gap: 6 }}>
                    <span
                      role="img"
                      aria-label={item.isVeg ? 'Vegetarian' : 'Non-vegetarian'}
                      style={{
                        width: 13,
                        height: 13,
                        borderRadius: 3,
                        border: `2px solid ${item.isVeg ? '#15803d' : '#b91c1c'}`,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      <span
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: 99,
                          background: item.isVeg ? '#15803d' : '#b91c1c',
                        }}
                      />
                    </span>
                    <h2 className="menu-title">{item.name}</h2>
                    {isOut && <Badge tone="SOLD_OUT">{t('soldOut')}</Badge>}
                    {!isOut && item.isLowStock && item.remainingStock !== null && (
                      <Badge tone="PREPARING">Only {item.remainingStock} left</Badge>
                    )}
                  </div>
                  {item.description && <p className="menu-desc">{item.description}</p>}
                  <div className="menu-price">{formatRupees(item.pricePaise)}</div>
                </div>

                <div>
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
                        className="qty-btn"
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
