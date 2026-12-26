import { useEffect, useState } from 'react';
import { api, formatRupees } from '../api';
import { Skeleton } from '../components/ui';
import {
  AuditLog,
  AuthUser,
  MenuItem,
  OwnerAnalytics,
  PrintAgentInfo,
  SalesReport,
  TenantSettings,
} from '../types';

type AdminTab = 'menu' | 'analytics' | 'reports' | 'settings' | 'audit' | 'platform';

export function AdminMenuPage({ token, user }: { token: string; user: AuthUser }) {
  const [subTab, setSubTab] = useState<AdminTab>('menu');
  const [items, setItems] = useState<MenuItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [auditActionFilter, setAuditActionFilter] = useState('');
  const [auditActorFilter, setAuditActorFilter] = useState('');
  const [analytics, setAnalytics] = useState<OwnerAnalytics | null>(null);
  const [reportRange, setReportRange] = useState<'daily' | 'weekly' | 'monthly'>('daily');
  const [report, setReport] = useState<SalesReport | null>(null);
  const [tenantSettings, setTenantSettings] = useState<TenantSettings | null>(null);
  const [printAgents, setPrintAgents] = useState<PrintAgentInfo[]>([]);
  const [newAgentName, setNewAgentName] = useState('');
  const [createdAgentKey, setCreatedAgentKey] = useState<string | null>(null);
  const [platformTenants, setPlatformTenants] = useState<TenantSettings[]>([]);

  // Menu form
  const [name, setName] = useState('');
  const [category, setCategory] = useState('Snacks');
  const [priceRupees, setPriceRupees] = useState('');
  const [description, setDescription] = useState('');
  const [dailyStockLimit, setDailyStockLimit] = useState('');
  const [isVeg, setIsVeg] = useState(true);
  const [isInstant, setIsInstant] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Settings form
  const [gstNumber, setGstNumber] = useState('');
  const [gstPercent, setGstPercent] = useState('0');
  const [brandColor, setBrandColor] = useState('#D97706');
  const [avgPrepMinutes, setAvgPrepMinutes] = useState('4');

  // Platform tenant form
  const [newSlug, setNewSlug] = useState('');
  const [newTenantName, setNewTenantName] = useState('');
  const [newOwnerUser, setNewOwnerUser] = useState('');
  const [newOwnerPass, setNewOwnerPass] = useState('');

  // Loading & Save states
  const [loadingMenu, setLoadingMenu] = useState(true);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);
  const [loadingReports, setLoadingReports] = useState(false);
  const [loadingSettings, setLoadingSettings] = useState(false);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [loadingPlatform, setLoadingPlatform] = useState(false);
  const [savingMenu, setSavingMenu] = useState(false);
  const [togglingItemId, setTogglingItemId] = useState<string | null>(null);
  const [resettingStock, setResettingStock] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [lastMenuSavedAt, setLastMenuSavedAt] = useState<string | null>(null);
  const [lastSettingsSavedAt, setLastSettingsSavedAt] = useState<string | null>(null);
  const [creatingAgent, setCreatingAgent] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [creatingTenant, setCreatingTenant] = useState(false);

  const loadMenu = async () => {
    setLoadingMenu(true);
    try {
      const res = await api.getMenu();
      setItems(res.items);
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setLoadingMenu(false);
    }
  };

  const loadAuditLogs = async () => {
    setLoadingAudit(true);
    try {
      const res = await api.getAuditLogs(token, {
        action: auditActionFilter || undefined,
        actor: auditActorFilter || undefined,
        limit: 100,
      });
      setAuditLogs(res.logs);
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setLoadingAudit(false);
    }
  };

  const loadAnalytics = async () => {
    setLoadingAnalytics(true);
    try {
      const res = await api.getOwnerAnalytics(token);
      setAnalytics(res.analytics);
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setLoadingAnalytics(false);
    }
  };

  const loadReport = async (range = reportRange) => {
    setLoadingReports(true);
    try {
      const res = await api.getSalesReport(token, range);
      setReport(res.report);
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setLoadingReports(false);
    }
  };

  const loadSettings = async () => {
    setLoadingSettings(true);
    try {
      const [sRes, aRes] = await Promise.all([
        api.getTenantSettings(token),
        api.getPrintAgents(token),
      ]);
      setTenantSettings(sRes.tenant);
      setGstNumber(sRes.tenant.gstNumber);
      setGstPercent(String(sRes.tenant.gstRateBps / 100));
      setBrandColor(sRes.tenant.brandColor);
      setAvgPrepMinutes(String(sRes.tenant.avgPrepMinutes));
      setPrintAgents(aRes.agents);
      setSettingsDirty(false);
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setLoadingSettings(false);
    }
  };

  const loadPlatformTenants = async () => {
    setLoadingPlatform(true);
    try {
      const res = await api.listPlatformTenants(token);
      setPlatformTenants(res.tenants);
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setLoadingPlatform(false);
    }
  };

  useEffect(() => {
    void loadMenu();
  }, []);

  useEffect(() => {
    if (subTab === 'audit') void loadAuditLogs();
    if (subTab === 'analytics') void loadAnalytics();
    if (subTab === 'reports') void loadReport(reportRange);
    if (subTab === 'settings') void loadSettings();
    if (subTab === 'platform' && user.role === 'SUPER_ADMIN') void loadPlatformTenants();
  }, [subTab, auditActionFilter, reportRange]);

  if (user.role === 'STAFF') {
    return (
      <div className="alert alert-error">
        Manager or Owner access required to manage menu, analytics, and settings.
      </div>
    );
  }

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setCategory('Snacks');
    setPriceRupees('');
    setDescription('');
    setDailyStockLimit('');
    setIsVeg(true);
    setIsInstant(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const pricePaise = Math.round(Number(priceRupees) * 100);
    if (!Number.isFinite(pricePaise) || pricePaise <= 0) {
      setFeedback({ type: 'error', text: 'Enter a valid price in ₹' });
      return;
    }
    const stockVal = dailyStockLimit.trim() === '' ? null : Number(dailyStockLimit);

    setSavingMenu(true);
    try {
      if (editingId) {
        await api.updateMenuItem(token, editingId, {
          name,
          category,
          description,
          pricePaise,
          isVeg,
          isInstant,
          dailyStockLimit: stockVal,
        });
        setFeedback({ type: 'success', text: `Saved changes to ${name}` });
      } else {
        await api.createMenuItem(token, {
          name,
          category,
          description,
          pricePaise,
          isAvailable: true,
          isVeg,
          isInstant,
          dailyStockLimit: stockVal,
        });
        setFeedback({ type: 'success', text: `Saved ${name} to menu` });
      }
      setLastMenuSavedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      resetForm();
      await loadMenu();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setSavingMenu(false);
    }
  };

  const toggleAvailability = async (item: MenuItem) => {
    setTogglingItemId(item.id);
    setFeedback(null);
    try {
      await api.updateMenuItem(token, item.id, { isAvailable: !item.isAvailable });
      setLastMenuSavedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      await loadMenu();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setTogglingItemId(null);
    }
  };

  const startEdit = (item: MenuItem) => {
    setEditingId(item.id);
    setName(item.name);
    setCategory(item.category);
    setPriceRupees(String(item.pricePaise / 100));
    setDescription(item.description);
    setDailyStockLimit(item.dailyStockLimit !== null ? String(item.dailyStockLimit) : '');
    setIsVeg(item.isVeg);
    setIsInstant(Boolean(item.isInstant));
  };

  const handleResetDailyStock = async () => {
    setResettingStock(true);
    try {
      const res = await api.resetDailyStock(token);
      setLastMenuSavedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      setFeedback({ type: 'success', text: `Saved: Reset daily stock for ${res.updatedCount} menu item(s).` });
      await loadMenu();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setResettingStock(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setFeedback(null);
    try {
      await api.updateTenantSettings(token, {
        gstNumber,
        gstRateBps: Math.round(Number(gstPercent || 0) * 100),
        brandColor,
        avgPrepMinutes: Number(avgPrepMinutes || 4),
      });
      setSettingsDirty(false);
      setLastSettingsSavedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      setFeedback({ type: 'success', text: 'All canteen settings saved.' });
      await loadSettings();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleCreatePrintAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAgentName.trim()) return;
    setCreatingAgent(true);
    try {
      const res = await api.createPrintAgent(token, { name: newAgentName.trim() });
      setCreatedAgentKey(res.apiKey);
      setNewAgentName('');
      await loadSettings();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setCreatingAgent(false);
    }
  };

  const handleCreatePlatformTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingTenant(true);
    setFeedback(null);
    try {
      const res = await api.createPlatformTenant(token, {
        slug: newSlug,
        name: newTenantName,
        ownerUsername: newOwnerUser,
        ownerPassword: newOwnerPass,
      });
      setFeedback({
        type: 'success',
        text: `Tenant "${res.tenant.name}" created! Print Agent Key: ${res.printAgentKey}`,
      });
      setNewSlug('');
      setNewTenantName('');
      setNewOwnerUser('');
      setNewOwnerPass('');
      await loadPlatformTenants();
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setCreatingTenant(false);
    }
  };

  const downloadCsv = async () => {
    setExportingCsv(true);
    try {
      const blob = await api.exportSalesCsv(token, reportRange);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `manasvi-foods-${reportRange}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setExportingCsv(false);
    }
  };

  return (
    <div className="stack">
      <div className="card row">
        <strong>Owner &amp; Admin Console</strong>
        <div className="row" style={{ gap: 6 }}>
          {(
            [
              ['menu', 'Menu & Stock'],
              ['analytics', 'Analytics'],
              ['reports', 'GST & CSV Reports'],
              ['settings', 'Settings & Printers'],
              ['audit', 'Audit Logs'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              className={`chip ${subTab === key ? 'active' : ''}`}
              onClick={() => setSubTab(key)}
            >
              {label}
            </button>
          ))}
          {user.role === 'SUPER_ADMIN' && (
            <button
              className={`chip ${subTab === 'platform' ? 'active' : ''}`}
              onClick={() => setSubTab('platform')}
            >
              Platform Tenants
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div className={`alert ${feedback.type === 'success' ? 'alert-success' : 'alert-error'}`}>
          {feedback.text}
        </div>
      )}

      {subTab === 'menu' && (
        <>
          <div className="card stack">
            <h2 style={{ margin: 0 }}>{editingId ? 'Edit Menu Item' : 'Add Menu Item'}</h2>
            <form className="grid-2" onSubmit={handleSubmit}>
              <div>
                <label className="label">Item Name</label>
                <input
                  className="input"
                  required
                  placeholder="e.g. Aloo Paratha"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <div>
                <label className="label">Category</label>
                <input
                  className="input"
                  required
                  placeholder="e.g. Meals, Snacks, Beverages"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                />
              </div>
              <div>
                <label className="label">Price (₹)</label>
                <input
                  className="input"
                  type="number"
                  step="0.5"
                  min="1"
                  required
                  placeholder="e.g. 50"
                  value={priceRupees}
                  onChange={(e) => setPriceRupees(e.target.value)}
                />
              </div>
              <div>
                <label className="label">Description</label>
                <input
                  className="input"
                  placeholder="Short description"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
              <div>
                <label className="label">Daily Stock Limit (blank = unlimited)</label>
                <input
                  className="input"
                  type="number"
                  min="0"
                  placeholder="e.g. 50"
                  value={dailyStockLimit}
                  onChange={(e) => setDailyStockLimit(e.target.value)}
                />
              </div>
              <div className="row" style={{ justifyContent: 'flex-start', alignItems: 'flex-end', gap: 18, flexWrap: 'wrap' }}>
                <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={isVeg}
                    onChange={(e) => setIsVeg(e.target.checked)}
                  />
                  <span>Vegetarian Item</span>
                </label>
                <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={isInstant}
                    onChange={(e) => setIsInstant(e.target.checked)}
                  />
                  <span>⚡ Counter-grab (no coupon / staff Done tap)</span>
                </label>
              </div>
              <div className="row" style={{ gridColumn: '1 / -1', justifyContent: 'flex-start', gap: 10 }}>
                <button className="btn btn-primary" type="submit" disabled={savingMenu}>
                  {savingMenu ? 'Saving…' : editingId ? 'Save Changes' : '+ Add Item'}
                </button>
                {editingId && (
                  <button className="btn btn-outline" type="button" disabled={savingMenu} onClick={resetForm}>
                    Cancel Edit
                  </button>
                )}
                {savingMenu ? (
                  <span className="badge badge-PREPARING">Saving…</span>
                ) : lastMenuSavedAt ? (
                  <span className="badge badge-READY">✓ Saved {lastMenuSavedAt}</span>
                ) : null}
              </div>
            </form>
          </div>

          <div className="card stack">
            <div className="row">
              <h3 style={{ margin: 0 }}>Menu Inventory ({items.length})</h3>
              <button
                className="btn btn-outline btn-sm"
                disabled={resettingStock || loadingMenu}
                onClick={() => void handleResetDailyStock()}
              >
                {resettingStock ? 'Resetting…' : 'Reset Daily Stock'}
              </button>
            </div>
            {loadingMenu ? (
              <Skeleton count={4} height={54} />
            ) : (
              items.map((item) => (
              <div
                key={item.id}
                className="row"
                style={{ borderBottom: '1px solid var(--border)', paddingBottom: 10 }}
              >
                <div>
                  <strong>{item.name}</strong> <span className="muted">• {item.category}</span>
                  {item.isInstant && (
                    <span style={{ marginLeft: 8, fontSize: '0.75rem', fontWeight: 700, color: '#047857' }}>
                      ⚡ No Coupon
                    </span>
                  )}
                  <div className="muted">
                    {formatRupees(item.pricePaise)} — {item.isAvailable ? 'Available' : 'SOLD OUT'}
                    {item.remainingStock !== null
                      ? ` • Stock: ${item.remainingStock}/${item.dailyStockLimit ?? item.remainingStock}`
                      : ' • Unlimited stock'}
                  </div>
                </div>
                <div className="row" style={{ gap: 8 }}>
                  <button className="btn btn-outline btn-sm" disabled={togglingItemId === item.id} onClick={() => startEdit(item)}>
                    Edit
                  </button>
                  <button
                    className={`btn btn-sm ${item.isAvailable ? 'btn-danger' : 'btn-green'}`}
                    disabled={togglingItemId === item.id}
                    onClick={() => toggleAvailability(item)}
                  >
                    {togglingItemId === item.id
                      ? 'Saving…'
                      : item.isAvailable
                        ? 'Mark Sold Out'
                        : 'Mark Available'}
                  </button>
                </div>
              </div>
              ))
            )}
          </div>
        </>
      )}

      {subTab === 'analytics' && loadingAnalytics && !analytics && (
        <Skeleton count={3} height={96} />
      )}

      {subTab === 'analytics' && analytics && (
        <div className="stack">
          <div className="grid-3">
            <div className="card stat-box">
              <div className="stat-label">Revenue Today</div>
              <div className="stat-value">{formatRupees(analytics.todayRevenuePaise)}</div>
            </div>
            <div className="card stat-box">
              <div className="stat-label">Revenue (7 Days)</div>
              <div className="stat-value">{formatRupees(analytics.weekRevenuePaise)}</div>
            </div>
            <div className="card stat-box">
              <div className="stat-label">Revenue (30 Days)</div>
              <div className="stat-value">{formatRupees(analytics.monthRevenuePaise)}</div>
            </div>
            <div className="card stat-box">
              <div className="stat-label">Avg Prep Time</div>
              <div className="stat-value">
                {analytics.avgPrepMinutesActual !== null ? `${analytics.avgPrepMinutesActual} min` : '—'}
              </div>
            </div>
            <div className="card stat-box">
              <div className="stat-label">Failed Print Jobs</div>
              <div className="stat-value">{analytics.failedPrintsCount}</div>
            </div>
            <div className="card stat-box">
              <div className="stat-label">Cancelled Orders (30d)</div>
              <div className="stat-value">{analytics.cancelledOrdersCount}</div>
            </div>
          </div>

          <div className="card stack">
            <h3 style={{ margin: 0 }}>Rush-Hour Heatmap (Orders by Hour — Last 7 Days)</h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(12, minmax(0, 1fr))', gap: 6 }}>
              {analytics.hourlyHeatmap
                .filter((h) => h.hour >= 7 && h.hour <= 20)
                .map((h) => {
                  const maxCount = Math.max(1, ...analytics.hourlyHeatmap.map((x) => x.count));
                  const ratio = h.count / maxCount;
                  const bg =
                    h.count === 0
                      ? 'var(--surface-alt)'
                      : ratio > 0.7
                        ? '#b45309'
                        : ratio > 0.35
                          ? '#f59e0b'
                          : '#fde68a';
                  const fg = ratio > 0.65 ? '#fff' : 'var(--text)';
                  return (
                    <div
                      key={h.hour}
                      style={{
                        background: bg,
                        color: fg,
                        borderRadius: 8,
                        padding: '8px 4px',
                        textAlign: 'center',
                        fontSize: '0.75rem',
                        fontWeight: 700,
                      }}
                    >
                      <div>{String(h.hour).padStart(2, '0')}h</div>
                      <div>{h.count}</div>
                    </div>
                  );
                })}
            </div>
          </div>

          <div className="card stack">
            <h3 style={{ margin: 0 }}>Top 10 Items (30 Days)</h3>
            {analytics.topItems.length === 0 ? (
              <p className="muted">No completed orders yet.</p>
            ) : (
              analytics.topItems.map((item) => {
                const maxQty = Math.max(1, ...analytics.topItems.map((i) => i.quantity));
                const widthPct = Math.max(6, Math.round((item.quantity / maxQty) * 100));
                return (
                  <div key={item.itemName} className="stack" style={{ gap: 4 }}>
                    <div className="row">
                      <span>
                        <strong>{item.itemName}</strong> ({item.quantity} sold)
                      </span>
                      <strong>{formatRupees(item.revenuePaise)}</strong>
                    </div>
                    <div style={{ background: 'var(--surface-alt)', borderRadius: 99, height: 8, overflow: 'hidden' }}>
                      <div style={{ width: `${widthPct}%`, height: '100%', background: 'var(--primary)' }} />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {subTab === 'reports' && (
        <div className="card stack">
          <div className="row">
            <h2 style={{ margin: 0 }}>GST &amp; Sales Report</h2>
            <div className="row" style={{ gap: 8 }}>
              {(['daily', 'weekly', 'monthly'] as const).map((r) => (
                <button
                  key={r}
                  className={`chip ${reportRange === r ? 'active' : ''}`}
                  onClick={() => setReportRange(r)}
                >
                  {r.toUpperCase()}
                </button>
              ))}
              <button className="btn btn-dark btn-sm" disabled={exportingCsv} onClick={() => void downloadCsv()}>
                {exportingCsv ? 'Exporting…' : 'Export CSV'}
              </button>
            </div>
          </div>

          {loadingReports && !report ? (
            <Skeleton count={2} height={80} />
          ) : report && (
            <div className="stack">
              <div className="muted">
                Window: {report.fromDate} → {report.toDate}
              </div>
              <div className="grid-3">
                <div className="stat-box">
                  <div className="stat-label">Paid Orders</div>
                  <div className="stat-value">{report.totalOrders}</div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">Gross Revenue</div>
                  <div className="stat-value">{formatRupees(report.grossRevenuePaise)}</div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">GST Collected</div>
                  <div className="stat-value">{formatRupees(report.taxCollectedPaise)}</div>
                </div>
              </div>
              <h4 style={{ margin: '8px 0 0' }}>Payment Method Split</h4>
              {report.paymentMethodSplit.map((p) => (
                <div key={p.provider} className="row">
                  <span>
                    {p.provider} ({p.count} txns)
                  </span>
                  <strong>{formatRupees(p.amountPaise)}</strong>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === 'settings' && (
        <div className="stack">
          <div className="card stack">
            <div className="row">
              <h2 style={{ margin: 0 }}>Canteen Brand, GST &amp; Queue Settings</h2>
              {savingSettings ? (
                <span className="badge badge-PREPARING">Saving…</span>
              ) : settingsDirty ? (
                <span className="badge badge-PREPARING">Unsaved changes</span>
              ) : lastSettingsSavedAt ? (
                <span className="badge badge-READY">✓ Saved {lastSettingsSavedAt}</span>
              ) : null}
            </div>
            {loadingSettings && !tenantSettings ? (
              <Skeleton count={2} height={70} />
            ) : (
            <form className="grid-2" onSubmit={handleSaveSettings}>
              <div>
                <label className="label">GSTIN (optional)</label>
                <input
                  className="input"
                  placeholder="e.g. 27AABCU9603R1ZM"
                  value={gstNumber}
                  onChange={(e) => {
                    setGstNumber(e.target.value);
                    setSettingsDirty(true);
                  }}
                />
              </div>
              <div>
                <label className="label">GST Rate (%)</label>
                <input
                  className="input"
                  type="number"
                  step="0.5"
                  min="0"
                  max="28"
                  value={gstPercent}
                  onChange={(e) => {
                    setGstPercent(e.target.value);
                    setSettingsDirty(true);
                  }}
                />
              </div>
              <div>
                <label className="label">Brand Primary Colour</label>
                <input
                  className="input"
                  type="color"
                  value={brandColor}
                  onChange={(e) => {
                    setBrandColor(e.target.value);
                    setSettingsDirty(true);
                  }}
                />
              </div>
              <div>
                <label className="label">Avg Prep Time per Order (minutes)</label>
                <input
                  className="input"
                  type="number"
                  min="1"
                  max="60"
                  value={avgPrepMinutes}
                  onChange={(e) => {
                    setAvgPrepMinutes(e.target.value);
                    setSettingsDirty(true);
                  }}
                />
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <button className="btn btn-primary" type="submit" disabled={savingSettings}>
                  {savingSettings ? 'Saving…' : 'Save Settings'}
                </button>
              </div>
            </form>
            )}
            {tenantSettings && (
              <div className="muted">
                Tenant Slug: <code>{tenantSettings.slug}</code> • Payment Keys:{' '}
                {tenantSettings.hasPaymentKeys ? `Encrypted (${tenantSettings.paymentKeyIdMasked})` : 'Using global env keys'}
              </div>
            )}
          </div>

          <div className="card stack">
            <h3 style={{ margin: 0 }}>Thermal Print Agents (Per-Canteen API Keys)</h3>
            <form className="row" onSubmit={handleCreatePrintAgent}>
              <input
                className="input"
                style={{ flex: 1 }}
                placeholder="Printer name (e.g. Kitchen Counter #2)"
                value={newAgentName}
                onChange={(e) => setNewAgentName(e.target.value)}
              />
              <button className="btn btn-dark" type="submit" disabled={creatingAgent}>
                {creatingAgent ? 'Generating…' : '+ Generate Key'}
              </button>
            </form>
            {createdAgentKey && (
              <div className="alert alert-info">
                Copy this API key now (shown once): <code>{createdAgentKey}</code>
              </div>
            )}
            {printAgents.map((a) => (
              <div key={a.id} className="row" style={{ borderBottom: '1px solid var(--border)', paddingBottom: 8 }}>
                <div>
                  <strong>{a.name}</strong> <span className="muted">({a.keyPrefix}…)</span>
                  <div className="muted">
                    {a.paperWidth}mm • Last heartbeat: {a.lastHeartbeatAt ? new Date(a.lastHeartbeatAt).toLocaleTimeString() : 'Never'}
                  </div>
                </div>
                <span className={`badge ${a.online ? 'badge-READY' : 'badge-FAILED'}`}>
                  {a.online ? 'ONLINE' : 'OFFLINE'}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {subTab === 'audit' && (
        <div className="card stack">
          <div className="row">
            <h2 style={{ margin: 0 }}>Security &amp; Operations Audit Log</h2>
            <button className="btn btn-outline btn-sm" disabled={loadingAudit} onClick={() => void loadAuditLogs()}>
              {loadingAudit ? 'Loading…' : 'Refresh'}
            </button>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <select
              className="select"
              style={{ maxWidth: 240 }}
              value={auditActionFilter}
              onChange={(e) => setAuditActionFilter(e.target.value)}
            >
              <option value="">All Actions</option>
              <option value="AUTH_LOGIN_SUCCESS">AUTH_LOGIN_SUCCESS</option>
              <option value="AUTH_LOGIN_FAILED">AUTH_LOGIN_FAILED</option>
              <option value="AUTH_ACCOUNT_LOCKED">AUTH_ACCOUNT_LOCKED</option>
              <option value="CASH_ORDER_CREATED">CASH_ORDER_CREATED</option>
              <option value="ORDER_STATUS_CHANGED">ORDER_STATUS_CHANGED</option>
              <option value="ORDER_COLLECTED">ORDER_COLLECTED</option>
              <option value="ORDER_REFUNDED_BY_STAFF">ORDER_REFUNDED_BY_STAFF</option>
              <option value="ORDER_REPRINTED">ORDER_REPRINTED</option>
              <option value="PRINT_JOB_RETRIED">PRINT_JOB_RETRIED</option>
              <option value="MENU_ITEM_CREATED">MENU_ITEM_CREATED</option>
              <option value="MENU_ITEM_UPDATED">MENU_ITEM_UPDATED</option>
              <option value="TENANT_SETTINGS_UPDATED">TENANT_SETTINGS_UPDATED</option>
            </select>
            <input
              className="input"
              style={{ maxWidth: 220 }}
              placeholder="Filter by actor..."
              value={auditActorFilter}
              onChange={(e) => setAuditActorFilter(e.target.value)}
            />
            <button className="btn btn-dark btn-sm" onClick={() => void loadAuditLogs()}>
              Apply
            </button>
          </div>

          {loadingAudit ? (
            <Skeleton count={4} height={54} />
          ) : auditLogs.length === 0 ? (
            <p className="muted">No audit log entries match the current filter.</p>
          ) : (
            <div className="stack">
              {auditLogs.map((log) => (
                <div
                  key={log.id}
                  style={{
                    borderBottom: '1px solid var(--border)',
                    paddingBottom: 8,
                    fontSize: '0.86rem',
                  }}
                >
                  <div className="row">
                    <div>
                      <strong>{log.action}</strong>{' '}
                      <span className="muted">
                        by {log.actorUsername} ({log.actorRole})
                      </span>
                    </div>
                    <span className="muted">{new Date(log.createdAt).toLocaleString()}</span>
                  </div>
                  <div className="muted">
                    {log.entityType}
                    {log.entityId ? `:${log.entityId.slice(0, 8)}` : ''}
                    {log.details ? ` • ${JSON.stringify(log.details)}` : ''}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === 'platform' && user.role === 'SUPER_ADMIN' && (
        <div className="stack">
          <div className="card stack">
            <h2 style={{ margin: 0 }}>Onboard New Canteen Tenant</h2>
            <form className="grid-2" onSubmit={handleCreatePlatformTenant}>
              <div>
                <label className="label">Slug (URL/Header key)</label>
                <input
                  className="input"
                  required
                  placeholder="north-campus-cafe"
                  value={newSlug}
                  onChange={(e) => setNewSlug(e.target.value)}
                />
              </div>
              <div>
                <label className="label">Canteen Name</label>
                <input
                  className="input"
                  required
                  placeholder="North Campus Cafe"
                  value={newTenantName}
                  onChange={(e) => setNewTenantName(e.target.value)}
                />
              </div>
              <div>
                <label className="label">Owner Username</label>
                <input
                  className="input"
                  required
                  placeholder="north_owner"
                  value={newOwnerUser}
                  onChange={(e) => setNewOwnerUser(e.target.value)}
                />
              </div>
              <div>
                <label className="label">Owner Password (min 8 chars)</label>
                <input
                  className="input"
                  type="password"
                  required
                  value={newOwnerPass}
                  onChange={(e) => setNewOwnerPass(e.target.value)}
                />
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <button className="btn btn-primary" type="submit" disabled={creatingTenant}>
                  {creatingTenant ? 'Creating…' : 'Create Canteen Tenant'}
                </button>
              </div>
            </form>
          </div>

          <div className="card stack">
            <h3 style={{ margin: 0 }}>Registered Tenants ({platformTenants.length})</h3>
            {loadingPlatform ? (
              <Skeleton count={2} height={48} />
            ) : (
              platformTenants.map((t) => (
              <div key={t.id} className="row" style={{ borderBottom: '1px solid var(--border)', paddingBottom: 8 }}>
                <div>
                  <strong>{t.name}</strong> <span className="muted">({t.slug})</span>
                </div>
                <span className="badge badge-READY">{t.isActive ? 'ACTIVE' : 'SUSPENDED'}</span>
              </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
