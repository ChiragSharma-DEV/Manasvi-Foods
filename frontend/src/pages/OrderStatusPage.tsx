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
  const [confirmDoneOpen, setConfirmDoneOpen] = useState(false);
  const [markingDone, setMarkingDone] = useState(false);
  const [handoverError, setHandoverError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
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
      if (active) setSyncing(true);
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
          setLastSyncedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
          setError(null);
        }
      } catch (err) {
        if (active) setError((err as Error).message);
      } finally {
        if (active) setSyncing(false);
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
  const instantItems = order.items.filter((i) => Boolean(i.isInstant));
  const kitchenItems = order.items.filter((i) => !i.isInstant);
  const isPureInstantOrder = order.requiresCoupon === false;
  const isMixedOrder = !isPureInstantOrder && instantItems.length > 0 && kitchenItems.length > 0;
  const hasInstantCopy = isPureInstantOrder || isMixedOrder;
  const isInstantDone =
    order.instantStatus === 'DONE' || (isPureInstantOrder && order.status === 'COLLECTED');
  const canTapInstantDone =
    hasInstantCopy &&
    !isInstantDone &&
    order.status !== 'PENDING_PAYMENT' &&
    order.status !== 'CANCELLED';
  const instantTimestamp = order.instantCollectedAt ?? order.collectedAt;
  const instantSubtotal = instantItems.reduce((sum, i) => sum + i.lineTotalPaise, 0);
  const kitchenSubtotal = kitchenItems.reduce((sum, i) => sum + i.lineTotalPaise, 0);

  const renderInstantCopyCard = () => (
    <div className="stack">
      <div
        className="token-hero"
        style={{
          background: isInstantDone
            ? 'linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%)'
            : order.status === 'CANCELLED'
              ? 'linear-gradient(135deg, #fef2f2 0%, #fee2e2 100%)'
              : 'linear-gradient(135deg, #fffbeb 0%, #fef3c7 100%)',
          border: isInstantDone
            ? '2px solid #059669'
            : order.status === 'CANCELLED'
              ? '2px solid #dc2626'
              : '2px solid #d97706',
        }}
      >
        <div
          style={{
            fontWeight: 700,
            fontSize: '0.84rem',
            color: isInstantDone ? '#065f46' : order.status === 'CANCELLED' ? '#991b1b' : '#78350f',
          }}
        >
          {canteenName.toUpperCase()} • {isMixedOrder ? 'COPY 1 OF 2 — ' : ''}⚡ {t('instantBadge').toUpperCase()}
        </div>
        <div
          className="token-number"
          style={{
            fontSize: '2.1rem',
            letterSpacing: '0.02em',
            color: isInstantDone ? '#047857' : order.status === 'CANCELLED' ? '#b91c1c' : '#92400e',
          }}
        >
          {isInstantDone ? '✓ DONE' : order.status === 'CANCELLED' ? 'CANCELLED' : 'PAID'}
        </div>
        <div className="row" style={{ justifyContent: 'center', gap: 8 }}>
          <Badge tone={isInstantDone ? 'COLLECTED' : order.status}>
            {isInstantDone ? t('instantDoneBadge') : canTapInstantDone ? t('instantShowStaff') : order.status}
          </Badge>
        </div>
        <div style={{ marginTop: 10, fontSize: '0.88rem', color: isInstantDone ? '#065f46' : '#78350f' }}>
          {isInstantDone && instantTimestamp
            ? `Handed over at ${new Date(instantTimestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
            : canTapInstantDone
              ? t('instantNoCouponHint')
              : order.cancelReason ?? ''}
        </div>
        <div style={{ marginTop: 6, fontSize: '0.72rem', opacity: 0.78, fontWeight: 600 }}>
          {syncing ? 'Syncing live status…' : lastSyncedAt ? `● Live · Saved ${lastSyncedAt}` : ''}
        </div>
      </div>

      {handoverError && <Toast type="error" message={handoverError} />}

      <Card className="stack">
        <div className="row">
          <strong>{isMixedOrder ? 'Instant Counter-Grab Items' : 'Transaction Receipt'}</strong>
          <span className="muted" style={{ fontSize: '0.82rem' }}>
            Ref: {order.id.slice(0, 8).toUpperCase()}
          </span>
        </div>
        <div style={{ background: 'var(--surface-alt)', padding: 12, borderRadius: 10, border: '1px solid var(--border)' }}>
          {(isMixedOrder ? instantItems : order.items).map((item) => (
            <div key={item.id} className="row" style={{ padding: '4px 0' }}>
              <span style={{ fontSize: '1.05rem' }}>
                <strong>{item.quantity}×</strong> {item.itemName}
              </span>
              <strong>{formatRupees(item.lineTotalPaise)}</strong>
            </div>
          ))}
          <hr style={{ border: 'none', borderTop: '1px dashed var(--border)', margin: '8px 0' }} />
          {!isMixedOrder && (order.taxPaise ?? 0) > 0 && (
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
            <strong>{isMixedOrder ? 'Instant Items Subtotal' : 'Total Paid'}</strong>
            <strong style={{ fontSize: '1.15rem' }}>
              {formatRupees(isMixedOrder ? instantSubtotal : order.totalPaise)}
            </strong>
          </div>
          {!isMixedOrder && order.paidAt && (
            <div className="muted" style={{ fontSize: '0.8rem', marginTop: 6 }}>
              Paid: {new Date(order.paidAt).toLocaleString()}
            </div>
          )}
        </div>

        {canTapInstantDone && (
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
    </div>
  );

  const doneConfirmModal = (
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
          {(isMixedOrder ? instantItems : order.items).map((item) => (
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
  );

  if (isPureInstantOrder) {
    return (
      <div className="stack">
        {renderInstantCopyCard()}
        <div className="row">
          <Button variant="outline" onClick={onOrderNew}>
            {t('placeAnother')}
          </Button>
          <Button onClick={() => onReorder(order)}>{t('reorderLast')}</Button>
        </div>
        {doneConfirmModal}
      </div>
    );
  }

  return (
    <div className="stack">
      {isMixedOrder && renderInstantCopyCard()}

      <div className="token-hero">
        <div style={{ fontWeight: 700, fontSize: '0.84rem', color: '#78350f' }}>
          {canteenName.toUpperCase()} • {isMixedOrder ? 'COPY 2 OF 2 — KITCHEN ' : ''}{t('dailyToken')} ({order.tokenDate ?? 'Pending'})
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
        <div style={{ marginTop: 6, fontSize: '0.72rem', opacity: 0.78, fontWeight: 600 }}>
          {syncing ? 'Syncing live status…' : lastSyncedAt ? `● Live · Saved ${lastSyncedAt}` : ''}
        </div>
      </div>

      {order.status === 'CANCELLED' && (
        <Toast
          type="error"
          message={`Order Cancelled${order.cancelReason ? `: ${order.cancelReason}` : ''}.`}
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
            <strong>{isMixedOrder ? 'KITCHEN MEAL — ' : ''}{t('studentCopy')}</strong>
            <Badge tone={collectCoupon.invalidatedAt ? 'FAILED' : 'READY'}>
              {collectCoupon.invalidatedAt ? 'INVALIDATED' : `Token #${collectCoupon.tokenNo}`}
            </Badge>
          </div>
          <QrDisplay value={collectCoupon.qrCode} size={180} />
          <div className="qr-code-text">{collectCoupon.qrCode}</div>
          <div style={{ background: '#f8fafc', padding: 12, borderRadius: 10, border: '1px solid #e2e8f0' }}>
            {(isMixedOrder ? kitchenItems : order.items).map((item) => (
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
              <strong>{isMixedOrder ? 'Kitchen Meal Total (Order Paid Total: ' + formatRupees(order.totalPaise) + ')' : 'Total Paid'}</strong>
              <strong>{formatRupees(isMixedOrder ? kitchenSubtotal : order.totalPaise)}</strong>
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
              {(isMixedOrder ? kitchenItems : order.items).map((item) => (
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
      </div>
      {isMixedOrder && doneConfirmModal}
    </div>
  );
}
