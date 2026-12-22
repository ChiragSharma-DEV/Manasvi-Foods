import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { api, ApiError, setAuthTokenListener } from './api';
import { ManasviLogo } from './components/ManasviLogo';
import { Button, Skeleton, Toast } from './components/ui';
import { useI18n } from './i18n/translations';
import { StudentOrderPage } from './pages/StudentOrderPage';
import { AuthUser, Order, StudentProfile } from './types';

const OrderStatusPage = lazy(() =>
  import('./pages/OrderStatusPage').then((m) => ({ default: m.OrderStatusPage }))
);
const DisplayBoardPage = lazy(() =>
  import('./pages/DisplayBoardPage').then((m) => ({ default: m.DisplayBoardPage }))
);
const StaffDashboardPage = lazy(() =>
  import('./pages/StaffDashboardPage').then((m) => ({ default: m.StaffDashboardPage }))
);
const StaffLoginCard = lazy(() =>
  import('./pages/StaffDashboardPage').then((m) => ({ default: m.StaffLoginCard }))
);
const AdminMenuPage = lazy(() =>
  import('./pages/AdminMenuPage').then((m) => ({ default: m.AdminMenuPage }))
);

type Tab = 'order' | 'track' | 'display' | 'staff' | 'admin';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export function App() {
  const { lang, setLang, t } = useI18n();
  const [tab, setTab] = useState<Tab>(() =>
    window.location.pathname === '/display' ? 'display' : 'order'
  );
  const [canteenName, setCanteenName] = useState('Manasvi Foods');
  const [logoUrl, setLogoUrl] = useState('');
  const [allowMockPayment, setAllowMockPayment] = useState(true);
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [darkMode, setDarkMode] = useState(() => localStorage.getItem('mf_theme') === 'dark');
  const [showIntro, setShowIntro] = useState<boolean>(() => {
    if (window.location.pathname === '/display') return false;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
    try {
      return !sessionStorage.getItem('mf_intro_played');
    } catch {
      return false;
    }
  });
  const [introFading, setIntroFading] = useState(false);
  const introVideoRef = useRef<HTMLVideoElement | null>(null);

  const dismissIntro = () => {
    try {
      sessionStorage.setItem('mf_intro_played', '1');
    } catch {
      // ignore storage errors
    }
    setIntroFading(true);
    window.setTimeout(() => setShowIntro(false), 300);
  };

  useEffect(() => {
    if (!showIntro) return;
    const video = introVideoRef.current;
    if (!video) return;
    video.playbackRate = 1.75;
    try {
      sessionStorage.setItem('mf_intro_played', '1');
    } catch {
      // ignore storage errors
    }
    const playPromise = video.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        dismissIntro();
      });
    }
  }, [showIntro]);

  const [activeOrderId, setActiveOrderId] = useState<string | null>(() =>
    localStorage.getItem('canteen_last_order_id')
  );
  const [activeOrderSnapshot, setActiveOrderSnapshot] = useState<Order | null>(null);
  const [recentOrderIds, setRecentOrderIds] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('canteen_recent_orders') || '[]') as string[];
    } catch {
      return [];
    }
  });
  const [reorderCart, setReorderCart] = useState<Record<string, number> | null>(null);

  const [authToken, setAuthToken] = useState<string | null>(() =>
    localStorage.getItem('canteen_auth_token')
  );
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);

  const [studentToken, setStudentToken] = useState<string | null>(() =>
    localStorage.getItem('mf_student_token')
  );
  const [student, setStudent] = useState<StudentProfile | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', darkMode ? 'dark' : 'light');
    localStorage.setItem('mf_theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    const onInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('beforeinstallprompt', onInstall);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('beforeinstallprompt', onInstall);
    };
  }, []);

  useEffect(() => {
    api
      .health()
      .then((h) => {
        setCanteenName(h.canteenName);
        setAllowMockPayment(Boolean(h.allowMockPayment));
        const brandHex = h.tenant?.brandColor?.toUpperCase();
        if (brandHex && brandHex !== '#D97706' && brandHex !== '#B45309') {
          document.documentElement.style.setProperty('--primary', h.tenant!.brandColor!);
        }
        if (h.tenant?.logoUrl) {
          setLogoUrl(h.tenant.logoUrl);
        }
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    setAuthTokenListener((next) => setAuthToken(next));
    return () => setAuthTokenListener(null);
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setTab(window.location.pathname === '/display' ? 'display' : 'order');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (!authToken) {
      setAuthUser(null);
      return;
    }
    api
      .me(authToken)
      .then((res) => setAuthUser(res.user))
      .catch((err) => {
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          localStorage.removeItem('canteen_auth_token');
          setAuthToken(null);
          setAuthUser(null);
        }
      });
  }, [authToken]);

  useEffect(() => {
    if (!studentToken) {
      setStudent(null);
      return;
    }
    api
      .getStudentMe(studentToken)
      .then((res) => setStudent(res.student))
      .catch((err) => {
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          localStorage.removeItem('mf_student_token');
          setStudentToken(null);
          setStudent(null);
        }
      });
  }, [studentToken]);

  const navigateTab = (next: Tab) => {
    setTab(next);
    if (next === 'display') {
      window.history.pushState({}, '', '/display');
    } else if (window.location.pathname === '/display') {
      window.history.pushState({}, '', '/');
    }
  };

  const handleOrderConfirmed = (order: Order) => {
    setActiveOrderId(order.id);
    setActiveOrderSnapshot(order);
    localStorage.setItem('canteen_last_order_id', order.id);
    const updated = [order.id, ...recentOrderIds.filter((id) => id !== order.id)].slice(0, 5);
    setRecentOrderIds(updated);
    localStorage.setItem('canteen_recent_orders', JSON.stringify(updated));
    navigateTab('track');
  };

  const handleLoggedIn = (token: string, user: AuthUser) => {
    localStorage.setItem('canteen_auth_token', token);
    setAuthToken(token);
    setAuthUser(user);
  };

  const handleLogout = () => {
    void api.logout().catch(() => undefined);
    localStorage.removeItem('canteen_auth_token');
    setAuthToken(null);
    setAuthUser(null);
  };

  const handleStudentLoggedIn = (profile: StudentProfile, token: string) => {
    localStorage.setItem('mf_student_token', token);
    setStudentToken(token);
    setStudent(profile);
  };

  const handleStudentLogout = () => {
    void api.logoutStudent().catch(() => undefined);
    localStorage.removeItem('mf_student_token');
    setStudentToken(null);
    setStudent(null);
  };

  const handleReorder = (order: Order) => {
    const next: Record<string, number> = {};
    for (const item of order.items) {
      next[item.menuItemId] = item.quantity;
    }
    setReorderCart(next);
    navigateTab('order');
  };

  if (tab === 'display') {
    return (
      <Suspense fallback={<div className="main-container"><Skeleton count={3} height={60} /></div>}>
        <DisplayBoardPage onExit={() => navigateTab('order')} />
      </Suspense>
    );
  }

  return (
    <div className="app-shell">
      {showIntro && (
        <div
          className={`landing-intro-overlay ${introFading ? 'is-fading' : ''}`}
          role="dialog"
          aria-label="Welcome intro video"
        >
          <video
            ref={introVideoRef}
            className="landing-intro-video"
            src="/videos/landing-intro.mp4"
            autoPlay
            muted
            playsInline
            preload="auto"
            onLoadedMetadata={(e) => {
              e.currentTarget.playbackRate = 1.75;
            }}
            onEnded={dismissIntro}
            onError={dismissIntro}
          />
          <button
            type="button"
            className="landing-intro-skip"
            onClick={dismissIntro}
          >
            Skip Intro →
          </button>
        </div>
      )}
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>

      <header className="topbar">
        <div className="topbar-inner">
          <ManasviLogo name={canteenName} logoUrl={logoUrl} />
          <nav className="nav-tabs" aria-label="Primary Navigation">
            <button
              className={`nav-tab ${tab === 'order' ? 'active' : ''}`}
              onClick={() => navigateTab('order')}
            >
              {t('orderFood')}
            </button>
            <button
              className={`nav-tab ${tab === 'track' ? 'active' : ''}`}
              onClick={() => navigateTab('track')}
            >
              {t('myToken')}
            </button>
            <button
              className="nav-tab"
              onClick={() => navigateTab('display')}
            >
              {t('tvBoard')}
            </button>
            <button
              className={`nav-tab ${tab === 'staff' ? 'active' : ''}`}
              onClick={() => navigateTab('staff')}
            >
              {t('staffCounter')}
            </button>
            {authUser && authUser.role !== 'STAFF' && (
              <button
                className={`nav-tab ${tab === 'admin' ? 'active' : ''}`}
                onClick={() => navigateTab('admin')}
              >
                {t('admin')}
              </button>
            )}
            <button
              type="button"
              className="nav-tab"
              aria-label={lang === 'en' ? 'हिंदी — Switch language to Hindi' : 'EN — Switch language to English'}
              onClick={() => setLang(lang === 'en' ? 'hi' : 'en')}
            >
              {lang === 'en' ? 'हिंदी' : 'EN'}
            </button>
            <button
              type="button"
              className="nav-tab"
              aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              onClick={() => setDarkMode((d) => !d)}
            >
              {darkMode ? '☀️' : '🌙'}
            </button>
          </nav>
        </div>
      </header>

      <main
        id="main-content"
        className={tab === 'order' ? 'editorial-main' : 'main-container stack'}
      >
        {!isOnline && (
          <div className={tab === 'order' ? 'editorial-container' : undefined} style={{ paddingTop: tab === 'order' ? 12 : 0 }}>
            <Toast type="info" message={t('offlineBanner')} />
          </div>
        )}

        {installPrompt && (
          <div className={tab === 'order' ? 'editorial-container' : undefined} style={{ paddingTop: tab === 'order' ? 12 : 0 }}>
            <div className="card row" style={{ background: 'var(--primary-soft)', borderColor: 'var(--primary)' }}>
              <strong>{t('installApp')}</strong>
              <Button
                size="sm"
                onClick={async () => {
                  await installPrompt.prompt();
                  await installPrompt.userChoice;
                  setInstallPrompt(null);
                }}
              >
                {t('installAction')}
              </Button>
            </div>
          </div>
        )}

        {tab === 'order' && (
          <StudentOrderPage
            canteenName={canteenName}
            allowMockPayment={allowMockPayment}
            student={student}
            studentToken={studentToken}
            reorderCart={reorderCart}
            onClearReorder={() => setReorderCart(null)}
            onStudentLoggedIn={handleStudentLoggedIn}
            onStudentLogout={handleStudentLogout}
            onOrderConfirmed={handleOrderConfirmed}
          />
        )}

        <Suspense fallback={<Skeleton count={3} height={64} />}>
          {tab === 'track' && (
            <OrderStatusPage
              canteenName={canteenName}
              orderId={activeOrderId}
              initialOrder={activeOrderSnapshot}
              recentOrderIds={recentOrderIds}
              studentToken={studentToken}
              onSelectOrder={(id) => {
                setActiveOrderSnapshot(null);
                setActiveOrderId(id);
              }}
              onOrderNew={() => navigateTab('order')}
              onReorder={handleReorder}
            />
          )}

          {tab === 'staff' &&
            (authToken && authUser ? (
              <StaffDashboardPage token={authToken} user={authUser} onLogout={handleLogout} />
            ) : (
              <StaffLoginCard onLoggedIn={handleLoggedIn} />
            ))}

          {tab === 'admin' &&
            (authToken && authUser ? (
              <AdminMenuPage token={authToken} user={authUser} />
            ) : (
              <StaffLoginCard onLoggedIn={handleLoggedIn} />
            ))}
        </Suspense>
      </main>
    </div>
  );
}
