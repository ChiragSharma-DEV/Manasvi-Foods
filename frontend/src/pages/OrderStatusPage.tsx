import { useEffect, useRef, useState } from 'react';
import { api, formatRupees } from '../api';
import { QrDisplay } from '../components/QrDisplay';
import { Badge, Button, Card, EmptyState, Modal, Skeleton, Stepper, Toast } from '../components/ui';
import { useI18n } from '../i18n/translations';
import { Order, OrderStatus } from '../types';
import { notifyBrowserOrderReady } from '../utils/alerts';

export function OrderStatusPage({
  canteenName,
  orderId,
  initialOrder,
  recentOrderIds,
  studentToken,
  onSelectOrder,
  onOrderNew,
  onReorder,
}: {
  canteenName: string;
  orderId: string | null;
  initialOrder: Order | null;
  recentOrderIds: string[];
  studentToken: string | null;
  onSelectOrder: (id: string) => void;
  onOrderNew: () => void;
  onReorder: (order: Order) => void;
}) {
  const { t } = useI18n();
  const [order, setOrder] = useState<Order | null>(initialOrder);
  const [error, setError] = useState<string | null>(null);
  const [showKitchenCopy, setShowKitchenCopy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [confirmDoneOpen, setConfirmDoneOpen] = useState(false);
  const [markingDone, setMarkingDone] = useState(false);
  const [handoverError, setHandoverError] = useState<string | null>(null);
  const prevStatusRef = useRef<OrderStatus | null>(initialOrder?.status ?? null);

  const steps = [
    { key: 'PAID', label: t('stepPaid') },
    { key: 'PREPARING', label: t('stepPreparing') },
    { key: 'READY', label: t('stepReady') },
    { key: 'COLLECTED', label: t('stepCollected') },
  ];

  useEffect(() => {
    if (!orderId) return;
    let active = true;

    const load = async () => {
      try {
        const res = await api.getOrder(orderId);
        if (active) {
          if (
            prevStatusRef.current &&
            prevStatusRef.current !== 'READY' &&
            res.order.status === 'READY' &&
            res.order.tokenNo
          ) {
            notifyBrowserOrderReady(res.order.tokenNo, canteenName);
          }
          prevStatusRef.current = res.order.status;
          setOrder(res.order);
          setError(null);
        }
      } catch (err) {
        if (active) setError((err as Error).message);
      }
    };

    void load();
    const interval = setInterval(load, 3500);
    const es = new EventSource('/api/events');
    es.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(ev.data) as { orderId?: string };
        if (!parsed.orderId || parsed.orderId === orderId) {
          void load();
        }
      } catch {
        // ignore
      }
    };

    return () => {
      active = false;
      clearInterval(interval);
      es.close();
    };
  }, [orderId, canteenName]);

  const handleCancelOrder = async () => {
    if (!order) return;
    setCancelling(true);
    setError(null);
    try {
      const res = await api.cancelOrderByStudent(order.id, 'Cancelled by student', studentToken);
      setOrder(res.order);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setCancelling(false);
    }
  };

  const handleConfirmHandoverDone = async () => {
    if (!order) return;
    setMarkingDone(true);
    setHandoverError(null);
    try {
      const res = await api.markInstantOrderDone(order.id, studentToken);
      setOrder(res.order);
      setConfirmDoneOpen(false);
    } catch (err) {
      setHandoverError((err as Error).message);
    } finally {
      setMarkingDone(false);
    }
  };

  const requestPushPermission = () => {
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      void Notification.requestPermission();
    }
  };

  if (!orderId) {
    return (
      <EmptyState
        icon="🎟️"
        title="No Active Token Selected"
        description={
          recentOrderIds.length === 0
            ? "You haven't placed an order on this device yet."
            : 'Pick a recent order or browse the menu to place a new one.'
        }
        action={
          <div className="stack">
            {recentOrderIds.map((id) => (
              <Button key={id} variant="outline" onClick={() => onSelectOrder(id)}>
                View Order {id.slice(0, 8)}…
              </Button>
            ))}
            <Button onClick={onOrderNew}>{t('orderFood')}</Button>
          </div>
        }
      />
    );
  }

  if (error) {
    return <Toast type="error" message={error} />;
  }

  if (!order) {
    return <Skeleton count={3} height={90} />;
  }

  const collectCoupon = order.coupons.find((c) => c.type === 'COLLECT');
  const orderCoupon = order.coupons.find((c) => c.type === 'ORDER');
  const isInstantOrder = order.requiresCoupon === false;
  const canStudentCancel = order.status === 'PENDING_PAYMENT' || order.status === 'PAID';

  if (isInstantOrder) {
    const isHandedOver = order.status === 'COLLECTED';
    const isPaid = order.status === 'PAID';
    const isCancelled = order.status === 'CANCELLED';

    return (
      <div className="stack">
        <div
          className="token-hero"
          style={{
            background: isHandedOver
              ? 'linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%)'
              : isCancelled
                ? 'linear-gradient(135deg, #fef2f2 0%, #fee2e2 100%)'
                : 'linear-gradient(135deg, #fffbeb 0%, #fef3c7 100%)',
            border: isHandedOver ? '2px solid #059669' : isCancelled ? '2px solid #dc2626' : '2px solid #d97706',
          }}
        >
          <div style={{ fontWeight: 700, fontSize: '0.84rem', color: isHandedOver ? '#065f46' : isCancelled ? '#991b1b' : '#78350f' }}>
            {canteenName.toUpperCase()} • ⚡ {t('instantBadge').toUpperCase()}
          </div>
          <div
            className="token-number"
            style={{
              fontSize: '2.2rem',
              letterSpacing: '0.02em',
              color: isHandedOver ? '#047857' : isCancelled ? '#b91c1c' : '#92400e',
            }}
          >
            {isHandedOver ? '✓ DONE' : isCancelled ? 'CANCELLED' : 'PAID'}
          </div>
          <div className="row" style={{ justifyContent: 'center', gap: 8 }}>
            <Badge tone={order.status}>
              {isHandedOver ? t('instantDoneBadge') : isPaid ? t('instantShowStaff') : order.status}
            </Badge>
          </div>
          <div style={{ marginTop: 10, fontSize: '0.88rem', color: isHandedOver ? '#065f46' : '#78350f' }}>
            {isHandedOver && order.collectedAt
              ? `Handed over at ${new Date(order.collectedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
              : isPaid
                ? t('instantNoCouponHint')
                : order.cancelReason ?? ''}
          </div>
        </div>

        {handoverError && <Toast type="error" message={handoverError} />}

        <Card className="stack">
          <div className="row">
            <strong>Transaction Receipt</strong>
            <span className="muted" style={{ fontSize: '0.82rem' }}>
              Ref: {order.id.slice(0, 8).toUpperCase()}
            </span>
          </div>
          <div style={{ background: 'var(--surface-alt)', padding: 12, borderRadius: 10, border: '1px solid var(--border)' }}>
            {order.items.map((item) => (
              <div key={item.id} className="row" style={{ padding: '4px 0' }}>
                <span style={{ fontSize: '1.05rem' }}>
                  <strong>{item.quantity}×</strong> {item.itemName}
                </span>
                <strong>{formatRupees(item.lineTotalPaise)}</strong>
              </div>
            ))}
            <hr style={{ border: 'none', borderTop: '1px dashed var(--border)', margin: '8px 0' }} />
            {(order.taxPaise ?? 0) > 0 && (
              <>
                <div className="row" style={{ fontSize: '0.84rem', color: 'var(--muted)' }}>
                  <span>Subtotal</span>
                  <span>{formatRupees(order.subtotalPaise ?? order.totalPaise - (order.taxPaise ?? 0))}</span>
                </div>
                <div className="row" style={{ fontSize: '0.84rem', color: 'var(--muted)' }}>
                  <span>CGST ({((order.gstRateBps ?? 0) / 200).toFixed(1)}%)</span>
                  <span>{formatRupees(order.cgstPaise ?? 0)}</span>
                </div>
                <div className="row" style={{ fontSize: '0.84rem', color: 'var(--muted)' }}>
                  <span>SGST ({((order.gstRateBps ?? 0) / 200).toFixed(1)}%)</span>
                  <span>{formatRupees(order.sgstPaise ?? 0)}</span>
                </div>
              </>
            )}
            <div className="row">
              <strong>Total Paid</strong>
              <strong style={{ fontSize: '1.2rem' }}>{formatRupees(order.totalPaise)}</strong>
            </div>
            {order.paidAt && (
              <div className="muted" style={{ fontSize: '0.8rem', marginTop: 6 }}>
                Paid: {new Date(order.paidAt).toLocaleString()}
              </div>
            )}
          </div>

          {isPaid && (
            <Button
              variant="green"
              onClick={() => {
                setHandoverError(null);
                setConfirmDoneOpen(true);
              }}
              style={{ width: '100%', padding: '14px 18px', fontSize: '1.05rem', fontWeight: 800 }}
            >
              {t('staffOnlyDoneBtn')}
            </Button>
          )}
        </Card>

        <div className="row">
          <Button variant="outline" onClick={onOrderNew}>
            {t('placeAnother')}
          </Button>
          <Button onClick={() => onReorder(order)}>{t('reorderLast')}</Button>
          {canStudentCancel && (
            <Button variant="danger" loading={cancelling} onClick={handleCancelOrder}>
              {cancelling ? 'Cancelling…' : t('cancelRefund')}
            </Button>
          )}
        </div>

        <Modal
          open={confirmDoneOpen}
          title={t('staffConfirmTitle')}
          disableClose={markingDone}
          onClose={() => setConfirmDoneOpen(false)}
        >
          <div className="stack">
            <Toast type="info" message={t('staffConfirmBody')} />
            {handoverError && <Toast type="error" message={handoverError} />}
            <div style={{ background: 'var(--surface-alt)', padding: 12, borderRadius: 10 }}>
              {order.items.map((item) => (
                <div key={item.id} className="row" style={{ padding: '2px 0' }}>
                  <span>
                    <strong>{item.quantity}×</strong> {item.itemName}
                  </span>
                  <span>{formatRupees(item.lineTotalPaise)}</span>
                </div>
              ))}
            </div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <Button variant="outline" disabled={markingDone} onClick={() => setConfirmDoneOpen(false)}>
                {t('cancelAction')}
              </Button>
              <Button variant="green" loading={markingDone} onClick={handleConfirmHandoverDone}>
                {markingDone ? 'Marking DONE…' : t('staffConfirmAction')}
              </Button>
            </div>
          </div>
        </Modal>
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="token-hero">
        <div style={{ fontWeight: 700, fontSize: '0.84rem', color: '#78350f' }}>
          {canteenName.toUpperCase()} • {t('dailyToken')} ({order.tokenDate ?? 'Pending'})
        </div>
        <div className="token-number">#{order.tokenNo ?? '—'}</div>
        <div className="row" style={{ justifyContent: 'center', gap: 8 }}>
          <Badge tone={order.status}>
            {order.status === 'READY' ? 'READY FOR PICKUP!' : order.status}
          </Badge>
          {order.pickupSlotLabel && <Badge tone="PAID">Slot: {order.pickupSlotLabel}</Badge>}
        </div>

        {order.estimatedReadyAt && (order.status === 'PAID' || order.status === 'PREPARING') && (
          <div style={{ marginTop: 8, fontSize: '0.86rem', color: '#78350f' }}>
            Estimated Ready Time:{' '}
            <strong>
              {new Date(order.estimatedReadyAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </strong>
          </div>
        )}

        {order.status !== 'CANCELLED' && <Stepper steps={steps} currentStep={order.status} />}
      </div>

      {order.status === 'CANCELLED' && (
        <Toast
          type="error"
          message={`Order Cancelled${order.cancelReason ? `: ${order.cancelReason}` : ''}. ${
            order.refundStatus === 'REFUNDED'
              ? `Refund of ${formatRupees(order.refundAmountPaise)} processed (${order.gatewayRefundId ?? 'OK'}).`
              : ''
          }`}
        />
      )}

      {order.status === 'READY' && <Toast type="success" message={t('readyAlert')} />}

      {(order.status === 'PAID' || order.status === 'PREPARING') &&
        typeof Notification !== 'undefined' &&
        Notification.permission === 'default' && (
          <Button variant="outline" size="sm" onClick={requestPushPermission}>
            🔔 Enable browser alert when order is READY
          </Button>
        )}

      {collectCoupon && (
        <div className="coupon-ticket stack" style={{ opacity: collectCoupon.invalidatedAt ? 0.6 : 1 }}>
          <div className="row">
            <strong>{t('studentCopy')}</strong>
            <Badge tone={collectCoupon.invalidatedAt ? 'FAILED' : 'READY'}>
              {collectCoupon.invalidatedAt ? 'INVALIDATED' : `Token #${collectCoupon.tokenNo}`}
            </Badge>
          </div>
          <QrDisplay value={collectCoupon.qrCode} size={180} />
          <div className="qr-code-text">{collectCoupon.qrCode}</div>
          <div style={{ background: '#f8fafc', padding: 12, borderRadius: 10, border: '1px solid #e2e8f0' }}>
            {order.items.map((item) => (
              <div key={item.id} className="row" style={{ padding: '2px 0' }}>
                <span>
                  {item.quantity}× {item.itemName}
                </span>
                <span>{formatRupees(item.lineTotalPaise)}</span>
              </div>
            ))}
            <hr style={{ border: 'none', borderTop: '1px dashed #cbd5e1', margin: '8px 0' }} />
            {(order.taxPaise ?? 0) > 0 && (
              <>
                <div className="row" style={{ fontSize: '0.84rem', color: '#475569' }}>
                  <span>Subtotal</span>
                  <span>{formatRupees(order.subtotalPaise ?? order.totalPaise - (order.taxPaise ?? 0))}</span>
                </div>
                <div className="row" style={{ fontSize: '0.84rem', color: '#475569' }}>
                  <span>CGST ({((order.gstRateBps ?? 0) / 200).toFixed(1)}%)</span>
                  <span>{formatRupees(order.cgstPaise ?? 0)}</span>
                </div>
                <div className="row" style={{ fontSize: '0.84rem', color: '#475569' }}>
                  <span>SGST ({((order.gstRateBps ?? 0) / 200).toFixed(1)}%)</span>
                  <span>{formatRupees(order.sgstPaise ?? 0)}</span>
                </div>
              </>
            )}
            <div className="row">
              <strong>Total Paid</strong>
              <strong>{formatRupees(order.totalPaise)}</strong>
            </div>
          </div>
          <div style={{ textAlign: 'center', fontSize: '0.8rem', color: '#475569' }}>
            Bright white QR background for instant counter scanning. Paper coupons also print at the counter.
          </div>
        </div>
      )}

      {orderCoupon && (
        <Card className="stack">
          <div className="row">
            <strong>{t('kitchenCopy')}</strong>
            <Button variant="outline" size="sm" onClick={() => setShowKitchenCopy((v) => !v)}>
              {showKitchenCopy ? 'Hide' : 'Preview'}
            </Button>
          </div>
          {showKitchenCopy && (
            <div className="coupon-ticket stack" style={{ borderColor: '#18181b' }}>
              <div className="row" style={{ background: '#18181b', color: '#fff', padding: '6px 10px', borderRadius: 6 }}>
                <strong>KITCHEN COPY</strong>
                <span>Token #{orderCoupon.tokenNo}</span>
              </div>
              {order.items.map((item) => (
                <div key={item.id}>
                  <strong>
                    {item.quantity}× {item.itemName}
                  </strong>
                </div>
              ))}
              <QrDisplay value={orderCoupon.qrCode} size={120} />
              <div className="qr-code-text">{orderCoupon.qrCode}</div>
            </div>
          )}
        </Card>
      )}

      <div className="row">
        <Button variant="outline" onClick={onOrderNew}>
          {t('placeAnother')}
        </Button>
        <Button onClick={() => onReorder(order)}>{t('reorderLast')}</Button>
        {canStudentCancel && (
          <Button variant="danger" loading={cancelling} onClick={handleCancelOrder}>
            {cancelling ? 'Cancelling…' : t('cancelRefund')}
          </Button>
        )}
      </div>
    </div>
  );
}
