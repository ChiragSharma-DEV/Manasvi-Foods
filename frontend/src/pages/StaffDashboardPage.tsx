import { useEffect, useMemo, useRef, useState } from 'react';
import { api, formatRupees } from '../api';
import { Badge, Button, Card, EmptyState, Skeleton, Toast } from '../components/ui';
import { useI18n } from '../i18n/translations';
import { AuthUser, DailySummary, MenuItem, Order, PrintJob } from '../types';
import { playNotificationChime } from '../utils/alerts';

function getOrderWaitMinutes(order: Order): number {
  const ref = order.paidAt || order.createdAt;
  return Math.max(0, Math.floor((Date.now() - new Date(ref).getTime()) / 60000));
}

export function StaffLoginCard({
  onLoggedIn,
}: {
  onLoggedIn: (token: string, user: AuthUser) => void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await api.login(username, password);
      onLoggedIn(res.token, res.user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Card className="stack" style={{ maxWidth: 420, margin: '24px auto' }}>
      <h2 style={{ margin: 0 }}>Staff / Manager / Owner Sign In</h2>
      <p className="muted" style={{ margin: 0 }}>
        Sign in to manage the live Kanban queue, verify pickup coupons, and view daily sales.
      </p>
      {error && <Toast type="error" message={error} />}
      <form className="stack" onSubmit={handleSubmit}>
        <div>
          <label className="label">Username</label>
          <input
            className="input"
            required
            placeholder="staff, manager, or admin"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </div>
        <div>
          <label className="label">Password</label>
          <input
            className="input"
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        <Button variant="dark" type="submit" loading={loading}>
          {loading ? 'Signing in…' : 'Sign In'}
        </Button>
      </form>
    </Card>
  );
}

export function StaffDashboardPage({
  token,
  user,
  onLogout,
}: {
  token: string;
  user: AuthUser;
  onLogout: () => void;
}) {
  const { t } = useI18n();
  const [orders, setOrders] = useState<Order[]>([]);
  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);
  const [printJobs, setPrintJobs] = useState<PrintJob[]>([]);
  const [summary, setSummary] = useState<DailySummary | null>(null);
  const [agentOnline, setAgentOnline] = useState<boolean | null>(null);
  const [subTab, setSubTab] = useState<'queue' | 'cash' | 'prints' | 'summary'>('queue');
  const [showCompleted, setShowCompleted] = useState(false);
  const [cashCart, setCashCart] = useState<Record<string, number>>({});
  const [cashStudentName, setCashStudentName] = useState('');
  const [cashSubmitting, setCashSubmitting] = useState(false);
  const [lastCashOrder, setLastCashOrder] = useState<Order | null>(null);
  const [verifyInput, setVerifyInput] = useState('');
  const [verifiedOrder, setVerifiedOrder] = useState<Order | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [collectingVerified, setCollectingVerified] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const scannerInputRef = useRef<HTMLInputElement>(null);
  const prevPaidCountRef = useRef<number | null>(null);

  const refreshAll = async () => {
    setSyncing(true);
    try {
      const [qRes, pRes, sRes, mRes, aRes] = await Promise.all([
        api.getQueue(token),
        api.getPrintJobs(token),
        api.getSummary(token),
        api.getMenu(),
        api.getPrintAgentStatus(token).catch(() => ({ online: false, agents: [] })),
      ]);
      const paidCount = qRes.orders.filter((o) => o.status === 'PAID').length;
      if (prevPaidCountRef.current !== null && paidCount > prevPaidCountRef.current) {
        playNotificationChime('new_order');
      }
      prevPaidCountRef.current = paidCount;

      setOrders(qRes.orders);
      setPrintJobs(pRes.jobs);
      setSummary(sRes.summary);
      setMenuItems(mRes.items);
      setAgentOnline(aRes.online);
      setLastSyncedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setInitialLoading(false);
      setSyncing(false);
    }
  };

  useEffect(() => {
    scannerInputRef.current?.focus();
    void refreshAll();
    const interval = setInterval(refreshAll, 4000);
    const es = new EventSource('/api/events');
    es.onmessage = () => {
      void refreshAll();
    };
    return () => {
      clearInterval(interval);
      es.close();
    };
  }, [token]);

  // Keyboard shortcuts for fast counter operations
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === '/') {
        e.preventDefault();
        scannerInputRef.current?.focus();
      } else if (e.key === '1') setSubTab('queue');
      else if (e.key === '2') setSubTab('cash');
      else if (e.key === '3') setSubTab('prints');
      else if (e.key === '4') setSubTab('summary');
      else if (e.key.toLowerCase() === 'r') void refreshAll();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [token]);

  const paidOrders = useMemo(() => orders.filter((o) => o.status === 'PAID'), [orders]);
  const preparingOrders = useMemo(() => orders.filter((o) => o.status === 'PREPARING'), [orders]);
  const readyOrders = useMemo(() => orders.filter((o) => o.status === 'READY'), [orders]);
  const completedOrders = useMemo(
    () => orders.filter((o) => o.status === 'COLLECTED' || o.status === 'CANCELLED'),
    [orders]
  );

  const failedJobsCount = useMemo(
    () => printJobs.filter((j) => j.status === 'FAILED').length,
    [printJobs]
  );

  const lowStockItems = useMemo(
    () => menuItems.filter((m) => m.isLowStock && m.remainingStock !== null),
    [menuItems]
  );

  const handleStatusChange = async (orderId: string, nextStatus: 'PREPARING' | 'READY' | 'COLLECTED') => {
    setBusyOrderId(orderId);
    setBusyAction(nextStatus);
    setFeedback(null);
    try {
      const res = await api.updateOrderStatus(token, orderId, nextStatus);
      setFeedback({
        type: 'success',
        text:
          res.order.requiresCoupon === false
            ? `Saved: Instant order marked ${res.order.status}`
            : `Saved: Token #${res.order.tokenNo} marked ${res.order.status}`,
      });
      await refreshAll();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setBusyOrderId(null);
      setBusyAction(null);
    }
  };

  const handleVerifyLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verifyInput.trim()) return;
    setLookupLoading(true);
    setFeedback(null);
    try {
      const res = await api.verifyLookup(token, verifyInput.trim());
      setVerifiedOrder(res.order);
    } catch (err) {
      setVerifiedOrder(null);
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setLookupLoading(false);
    }
  };

  const handleCollectVerified = async () => {
    if (!verifiedOrder) return;
    setCollectingVerified(true);
    setFeedback(null);
    try {
      const inputTrimmed = verifyInput.trim();
      const payload =
        inputTrimmed.startsWith('MF-') || inputTrimmed.startsWith('CC-')
          ? { qrCode: inputTrimmed }
          : { orderId: verifiedOrder.id };
      const res = await api.collectOrder(token, payload);
      setVerifiedOrder(res.order);
      setVerifyInput('');
      scannerInputRef.current?.focus();
      setFeedback({
        type: 'success',
        text: `Saved: Token #${res.order.tokenNo} verified & marked COLLECTED!`,
      });
      await refreshAll();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setCollectingVerified(false);
    }
  };

  const handleReprint = async (orderId: string) => {
    setBusyOrderId(orderId);
    setBusyAction('REPRINT');
    setFeedback(null);
    try {
      await api.reprintOrder(token, orderId);
      setFeedback({ type: 'success', text: 'Reprint jobs queued for ORDER & COLLECT coupons.' });
      await refreshAll();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setBusyOrderId(null);
      setBusyAction(null);
    }
  };

  const handleRetryJob = async (jobId: string) => {
    setBusyJobId(jobId);
    setFeedback(null);
    try {
      await api.retryPrintJob(token, jobId);
      setFeedback({ type: 'success', text: 'Saved: Print job re-queued.' });
      await refreshAll();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setBusyJobId(null);
    }
  };

  const cashTotalPaise = useMemo(() => {
    return menuItems.reduce((acc, item) => acc + item.pricePaise * (cashCart[item.id] ?? 0), 0);
  }, [menuItems, cashCart]);

  const updateCashQty = (id: string, delta: number) => {
    setCashCart((prev) => {
      const next = Math.max(0, Math.min(20, (prev[id] ?? 0) + delta));
      if (next === 0) {
        const copy = { ...prev };
        delete copy[id];
        return copy;
      }
      return { ...prev, [id]: next };
    });
  };

  const handleCreateCashOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    const items = Object.entries(cashCart)
      .filter(([, qty]) => qty > 0)
      .map(([menuItemId, quantity]) => ({ menuItemId, quantity }));
    if (items.length === 0) return;

    setCashSubmitting(true);
    setFeedback(null);
    try {
      const res = await api.createCashOrder(token, {
        studentName: cashStudentName.trim() || 'Walk-in Student',
        items,
      });
      setLastCashOrder(res.order);
      setCashCart({});
      setCashStudentName('');
      setFeedback({
        type: 'success',
        text: `Cash Order confirmed! Token #${res.order.tokenNo} — 2 coupons queued for printing.`,
      });
      await refreshAll();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setCashSubmitting(false);
    }
  };

  const renderOrderCard = (order: Order) => {
    const waitMin = getOrderWaitMinutes(order);
    const urgencyClass =
      order.status === 'PAID' || order.status === 'PREPARING'
        ? waitMin >= 15
          ? 'order-urgent-red'
          : waitMin >= 8
            ? 'order-urgent-amber'
            : ''
        : '';

    return (
      <div key={order.id} className={`card stack ${urgencyClass}`}>
        <div className="row">
          <div>
            <strong style={{ fontSize: '1.25rem' }}>
              {order.requiresCoupon === false ? '⚡ Instant (No Coupon)' : `Token #${order.tokenNo}`}
            </strong>
            <div className="muted">
              {order.studentName} • {waitMin}m ago
            </div>
            {order.pickupSlotLabel && <Badge tone="PAID">{order.pickupSlotLabel}</Badge>}
            {order.requiresCoupon !== false && order.instantStatus && order.instantStatus !== 'NONE' && (
              <Badge tone={order.instantStatus === 'DONE' ? 'COLLECTED' : 'PREPARING'}>
                {order.instantStatus === 'DONE' ? '⚡ Instant: ✓ Done' : '⚡ Instant: Pending'}
              </Badge>
            )}
          </div>
          <Badge tone={order.status}>{order.status}</Badge>
        </div>

        <div className="card" style={{ background: 'var(--surface-alt)', padding: 10 }}>
          {(order.requiresCoupon !== false && order.items.some((i) => !i.isInstant)
            ? order.items.filter((i) => !i.isInstant)
            : order.items
          ).map((item) => (
            <div key={item.id} className="row">
              <span>
                <strong>{item.quantity}×</strong> {item.itemName}
              </span>
              <span className="muted">{formatRupees(item.lineTotalPaise)}</span>
            </div>
          ))}
        </div>

        <div className="row">
          <strong>{formatRupees(order.totalPaise)}</strong>
          <div className="row" style={{ gap: 6 }}>
            {order.requiresCoupon !== false && (
              <Button
                variant="outline"
                size="sm"
                loading={busyOrderId === order.id && busyAction === 'REPRINT'}
                disabled={busyOrderId === order.id}
                onClick={() => handleReprint(order.id)}
              >
                {busyOrderId === order.id && busyAction === 'REPRINT' ? 'Queueing…' : 'Reprint'}
              </Button>
            )}
            {order.requiresCoupon === false && order.status === 'PAID' && (
              <Button
                variant="green"
                size="sm"
                loading={busyOrderId === order.id && busyAction === 'COLLECTED'}
                disabled={busyOrderId === order.id}
                onClick={() => handleStatusChange(order.id, 'COLLECTED')}
              >
                {busyOrderId === order.id && busyAction === 'COLLECTED' ? 'Saving…' : 'Mark Handed Over'}
              </Button>
            )}
            {order.requiresCoupon !== false && order.status === 'PAID' && (
              <Button
                size="sm"
                loading={busyOrderId === order.id && busyAction === 'PREPARING'}
                disabled={busyOrderId === order.id}
                onClick={() => handleStatusChange(order.id, 'PREPARING')}
              >
                {busyOrderId === order.id && busyAction === 'PREPARING' ? 'Saving…' : 'Start Preparing'}
              </Button>
            )}
            {order.requiresCoupon !== false && (order.status === 'PAID' || order.status === 'PREPARING') && (
              <Button
                variant="green"
                size="sm"
                loading={busyOrderId === order.id && busyAction === 'READY'}
                disabled={busyOrderId === order.id}
                onClick={() => handleStatusChange(order.id, 'READY')}
              >
                {busyOrderId === order.id && busyAction === 'READY' ? 'Saving…' : 'Mark READY'}
              </Button>
            )}
            {order.requiresCoupon !== false && order.status === 'READY' && (
              <Button
                variant="dark"
                size="sm"
                loading={busyOrderId === order.id && busyAction === 'COLLECTED'}
                disabled={busyOrderId === order.id}
                onClick={() => handleStatusChange(order.id, 'COLLECTED')}
              >
                {busyOrderId === order.id && busyAction === 'COLLECTED' ? 'Saving…' : 'Mark COLLECTED'}
              </Button>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="stack">
      <Card className="row">
        <div className="row" style={{ gap: 8 }}>
          <strong>{t('counterDashboard')}</strong>
          <span className="muted">
            ({user.username} • {user.role})
          </span>
          {agentOnline !== null && (
            <Badge tone={agentOnline ? 'READY' : 'FAILED'}>
              {agentOnline ? '● Printer Online' : '● Printer Offline'}
            </Badge>
          )}
          <Badge tone={syncing ? 'PREPARING' : 'COLLECTED'}>
            {syncing ? 'Syncing…' : lastSyncedAt ? `✓ Synced ${lastSyncedAt}` : 'Loading…'}
          </Badge>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button
            className={`chip ${subTab === 'queue' ? 'active' : ''}`}
            onClick={() => setSubTab('queue')}
          >
            [1] {t('liveQueue')} ({paidOrders.length + preparingOrders.length + readyOrders.length})
          </button>
          <button
            className={`chip ${subTab === 'cash' ? 'active' : ''}`}
            onClick={() => setSubTab('cash')}
          >
            [2] {t('cashOrder')}
          </button>
          <button
            className={`chip ${subTab === 'prints' ? 'active' : ''}`}
            onClick={() => setSubTab('prints')}
          >
            [3] {t('printJobs')} {failedJobsCount > 0 ? `(${failedJobsCount} failed)` : ''}
          </button>
          <button
            className={`chip ${subTab === 'summary' ? 'active' : ''}`}
            onClick={() => setSubTab('summary')}
          >
            [4] {t('dailySummary')}
          </button>
          <Button variant="outline" size="sm" onClick={onLogout}>
            Logout
          </Button>
        </div>
      </Card>

      {feedback && (
        <Toast
          type={feedback.type}
          message={feedback.text}
          onDismiss={() => setFeedback(null)}
        />
      )}

      {lowStockItems.length > 0 && (
        <Toast
          type="info"
          message={`Low Stock Alert: ${lowStockItems
            .map((m) => `${m.name} (${m.remainingStock === 0 ? 'SOLD OUT' : `${m.remainingStock} left`})`)
            .join(' • ')}`}
        />
      )}

      {/* Verify & Collect Bar (auto-focused for USB barcode/QR scanner) */}
      <Card className="stack">
        <h3 style={{ margin: 0, fontSize: '1rem' }}>{t('verifyCollectTitle')}</h3>
        <form className="row" onSubmit={handleVerifyLookup}>
          <input
            ref={scannerInputRef}
            className="input"
            style={{ flex: 1 }}
            aria-label="Token number or Student QR code"
            placeholder="Type Token # (e.g. 42) or scan/paste Student QR (MF-...)"
            value={verifyInput}
            onChange={(e) => setVerifyInput(e.target.value)}
          />
          <Button variant="dark" type="submit" loading={lookupLoading} disabled={lookupLoading}>
            {lookupLoading ? 'Checking…' : t('lookup')}
          </Button>
        </form>

        {verifiedOrder && (
          <div className="card stack" style={{ background: 'var(--surface-alt)' }}>
            <div className="row">
              <div>
                <strong style={{ fontSize: '1.2rem' }}>Token #{verifiedOrder.tokenNo}</strong>{' '}
                <span className="muted">• {verifiedOrder.studentName}</span>
              </div>
              <Badge tone={verifiedOrder.status}>{verifiedOrder.status}</Badge>
            </div>
            <div>
              {verifiedOrder.items.map((i) => (
                <div key={i.id}>
                  {i.quantity}× {i.itemName}
                </div>
              ))}
            </div>
            <div className="row">
              <strong>Total: {formatRupees(verifiedOrder.totalPaise)}</strong>
              <div className="row" style={{ gap: 8 }}>
                <Button variant="outline" size="sm" onClick={() => handleReprint(verifiedOrder.id)}>
                  Reprint
                </Button>
                <Button
                  variant="green"
                  loading={collectingVerified}
                  disabled={verifiedOrder.status !== 'READY' || collectingVerified}
                  onClick={handleCollectVerified}
                >
                  {collectingVerified
                    ? 'Saving…'
                    : verifiedOrder.status === 'COLLECTED'
                      ? 'Already Collected'
                      : verifiedOrder.status === 'READY'
                        ? 'Confirm & Mark COLLECTED'
                        : `Not Ready (${verifiedOrder.status})`}
                </Button>
              </div>
            </div>
          </div>
        )}
      </Card>

      {subTab === 'queue' && (
        <div className="stack">
          {initialLoading ? (
            <Skeleton count={3} height={96} />
          ) : paidOrders.length + preparingOrders.length + readyOrders.length === 0 ? (
            <EmptyState
              icon="✅"
              title={t('emptyQueueTitle')}
              description={t('emptyQueueDesc')}
            />
          ) : (
            <div className="kanban-grid">
              <div className="kanban-col">
                <div className="kanban-header">
                  <span>NEW / PAID</span>
                  <Badge tone="PAID">{paidOrders.length}</Badge>
                </div>
                {paidOrders.map(renderOrderCard)}
              </div>

              <div className="kanban-col">
                <div className="kanban-header">
                  <span>PREPARING</span>
                  <Badge tone="PREPARING">{preparingOrders.length}</Badge>
                </div>
                {preparingOrders.map(renderOrderCard)}
              </div>

              <div className="kanban-col">
                <div className="kanban-header">
                  <span>READY FOR PICKUP</span>
                  <Badge tone="READY">{readyOrders.length}</Badge>
                </div>
                {readyOrders.map(renderOrderCard)}
              </div>
            </div>
          )}

          {completedOrders.length > 0 && (
            <Card className="stack">
              <div className="row">
                <strong>Collected &amp; Cancelled Today ({completedOrders.length})</strong>
                <Button variant="outline" size="sm" onClick={() => setShowCompleted((v) => !v)}>
                  {showCompleted ? 'Hide' : 'Show'}
                </Button>
              </div>
              {showCompleted && <div className="grid-2">{completedOrders.map(renderOrderCard)}</div>}
            </Card>
          )}
        </div>
      )}

      {subTab === 'cash' && (
        <Card className="stack">
          <h3 style={{ margin: 0 }}>Walk-in Cash Order (Staff Only)</h3>
          <p className="muted" style={{ margin: 0 }}>
            Collect cash at the counter, assign an atomic daily token, and print both Kitchen &amp; Student coupons.
          </p>
          <form className="stack" onSubmit={handleCreateCashOrder}>
            <div>
              <label className="label">Student Name (optional)</label>
              <input
                className="input"
                placeholder="Walk-in Student"
                value={cashStudentName}
                onChange={(e) => setCashStudentName(e.target.value)}
              />
            </div>

            <div className="grid-2">
              {menuItems
                .filter((m) => m.isAvailable)
                .map((item) => {
                  const qty = cashCart[item.id] ?? 0;
                  return (
                    <div
                      key={item.id}
                      className="row"
                      style={{
                        padding: 10,
                        border: '1px solid var(--border)',
                        borderRadius: 10,
                        background: 'var(--surface-alt)',
                      }}
                    >
                      <div>
                        <strong>{item.name}</strong>
                        <div className="muted">{formatRupees(item.pricePaise)}</div>
                      </div>
                      <div className="qty-control">
                        <button
                          type="button"
                          className="qty-btn"
                          onClick={() => updateCashQty(item.id, -1)}
                        >
                          −
                        </button>
                        <strong>{qty}</strong>
                        <button
                          type="button"
                          className="qty-btn"
                          onClick={() => updateCashQty(item.id, 1)}
                        >
                          +
                        </button>
                      </div>
                    </div>
                  );
                })}
            </div>

            <div className="row">
              <strong style={{ fontSize: '1.1rem' }}>
                Cash Total: {formatRupees(cashTotalPaise)}
              </strong>
              <Button
                type="submit"
                variant="green"
                loading={cashSubmitting}
                disabled={cashSubmitting || cashTotalPaise === 0}
              >
                {cashSubmitting ? 'Processing…' : 'Mark Paid (Cash) & Print Coupons'}
              </Button>
            </div>
          </form>

          {lastCashOrder && (
            <Toast
              type="success"
              message={`Last Cash Order: Token #${lastCashOrder.tokenNo} (${lastCashOrder.studentName}) — ${formatRupees(lastCashOrder.totalPaise)}`}
            />
          )}
        </Card>
      )}

      {subTab === 'prints' && (
        <Card className="stack">
          <h3 style={{ margin: 0 }}>Thermal Printer Queue</h3>
          {printJobs.length === 0 ? (
            <EmptyState
              icon="🖨️"
              title="No print jobs yet"
              description="Paid orders will automatically queue Kitchen and Student thermal coupons here."
            />
          ) : (
            printJobs.map((job) => (
              <div
                key={job.id}
                className="row"
                style={{ borderBottom: '1px solid var(--border)', paddingBottom: 8 }}
              >
                <div>
                  <strong>{job.couponType} Coupon</strong>{' '}
                  <span className="muted">• Order {job.orderId.slice(0, 8)}</span>
                  <div className="muted">
                    Attempts: {job.attempts}/{job.maxAttempts}
                    {job.lastError ? ` • Error: ${job.lastError}` : ''}
                  </div>
                </div>
                <div className="row" style={{ gap: 8 }}>
                  <Badge tone={job.status}>{job.status}</Badge>
                  {(job.status === 'FAILED' || job.status === 'PENDING') && (
                    <Button
                      size="sm"
                      loading={busyJobId === job.id}
                      disabled={busyJobId === job.id}
                      onClick={() => handleRetryJob(job.id)}
                    >
                      {busyJobId === job.id ? 'Retrying…' : 'Retry Now'}
                    </Button>
                  )}
                </div>
              </div>
            ))
          )}
        </Card>
      )}

      {subTab === 'summary' && summary && (
        <div className="stack">
          <div className="grid-3">
            <div className="card stat-box">
              <div className="stat-label">Date</div>
              <div className="stat-value">{summary.date}</div>
            </div>
            <div className="card stat-box">
              <div className="stat-label">Paid Orders Today</div>
              <div className="stat-value">{summary.totalOrders}</div>
            </div>
            <div className="card stat-box">
              <div className="stat-label">Total Sales Today</div>
              <div className="stat-value">{formatRupees(summary.totalRevenuePaise)}</div>
            </div>
          </div>

          <div className="grid-2">
            <Card className="stack">
              <h3 style={{ margin: 0 }}>Order Status Breakdown</h3>
              {Object.entries(summary.countsByStatus).map(([status, count]) => (
                <div key={status} className="row">
                  <Badge tone={status}>{status}</Badge>
                  <strong>{count}</strong>
                </div>
              ))}
            </Card>

            <Card className="stack">
              <h3 style={{ margin: 0 }}>Top Selling Items</h3>
              {summary.topItems.length === 0 ? (
                <p className="muted">No sales yet today.</p>
              ) : (
                summary.topItems.map((item) => (
                  <div key={item.itemName} className="row">
                    <span>
                      {item.itemName} ({item.quantity})
                    </span>
                    <strong>{formatRupees(item.revenuePaise)}</strong>
                  </div>
                ))
              )}
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
