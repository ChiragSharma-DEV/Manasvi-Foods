import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { DisplayBoardData } from '../types';

gsap.registerPlugin(useGSAP);

const KITCHEN_PHOTOS = [
  { src: '/images/menu/masala-dosa.png', alt: 'Masala Dosa served with sambar and chutney' },
  { src: '/images/menu/idli-vada.png', alt: 'Idli Vada combo on banana leaf' },
  { src: '/images/menu/samosa-plate.png', alt: 'Crispy samosa plate with chutneys' },
  { src: '/images/menu/veg-cheese-sandwich.png', alt: 'Grilled veg cheese sandwich' },
  { src: '/images/menu/paneer-tikka-roll.png', alt: 'Paneer tikka kathi roll' },
  { src: '/images/menu/veg-fried-rice-manchurian.png', alt: 'Veg fried rice with manchurian' },
  { src: '/images/menu/chole-bhature.png', alt: 'Chole Bhature served on a steel plate' },
  { src: '/images/menu/masala-chai.png', alt: 'Hot kulhad masala chai' },
  { src: '/images/menu/cold-coffee.png', alt: 'Chilled chocolate cold coffee' },
  { src: '/images/menu/fresh-lime-soda.png', alt: 'Sparkling fresh lime soda' },
];

export function DisplayBoardPage({ onExit }: { onExit?: () => void }) {
  const [data, setData] = useState<DisplayBoardData | null>(null);
  const [connected, setConnected] = useState(true);
  const [nowText, setNowText] = useState(() => new Date().toLocaleTimeString());

  const boardRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const marqueeTweenRef = useRef<gsap.core.Tween | null>(null);

  useEffect(() => {
    const clock = setInterval(() => setNowText(new Date().toLocaleTimeString()), 1000);
    return () => clearInterval(clock);
  }, []);

  useEffect(() => {
    let active = true;
    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const load = async () => {
      try {
        const res = await api.getDisplayBoard();
        if (active) {
          setData(res);
          setConnected(true);
        }
      } catch {
        if (active) setConnected(false);
      }
    };

    const connectSse = () => {
      if (!active) return;
      es = new EventSource('/api/events');
      es.onopen = () => {
        if (active) setConnected(true);
      };
      es.onmessage = () => {
        void load();
      };
      es.onerror = () => {
        if (active) setConnected(false);
        es?.close();
        reconnectTimer = setTimeout(connectSse, 3000);
      };
    };

    void load();
    const poll = setInterval(load, 4000);
    connectSse();

    return () => {
      active = false;
      clearInterval(poll);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      es?.close();
    };
  }, []);

  const { contextSafe } = useGSAP(
    () => {
      const mm = gsap.matchMedia();

      mm.add('(prefers-reduced-motion: no-preference)', () => {
        gsap.from('.tv-board-header, .tv-panel, .tv-slideshow-section', {
          opacity: 0,
          y: 14,
          duration: 0.55,
          stagger: 0.08,
          ease: 'power3.out',
          clearProps: 'transform,opacity',
        });

        if (trackRef.current) {
          marqueeTweenRef.current = gsap.to(trackRef.current, {
            xPercent: -50,
            duration: 32,
            ease: 'none',
            repeat: -1,
          });
        }
      });

      return () => {
        marqueeTweenRef.current = null;
      };
    },
    { scope: boardRef }
  );

  const handleTrackMouseEnter = contextSafe(() => {
    const tween = marqueeTweenRef.current;
    if (tween) {
      gsap.to(tween, { timeScale: 0.25, duration: 0.4, ease: 'power2.out' });
    }
  });

  const handleTrackMouseLeave = contextSafe(() => {
    const tween = marqueeTweenRef.current;
    if (tween) {
      gsap.to(tween, { timeScale: 1, duration: 0.4, ease: 'power2.out' });
    }
  });

  const preparing = data?.nowPreparing ?? [];
  const ready = data?.readyForCollection ?? [];

  return (
    <div ref={boardRef} className="tv-board-shell">
      <div className="tv-wrap">
        <header className="tv-board-header">
          <div className="tv-board-brand">
            <img
              src="/logo.png"
              alt={`${data?.canteenName ?? 'Manasvi Foods'} logo`}
              width={52}
              height={52}
              className="tv-board-logo"
            />
            <div>
              <h1 className="tv-board-title">
                {data?.canteenName ?? 'Manasvi Foods'} — Token Board
              </h1>
              <p className="tv-board-meta">
                {data?.tokenDate || 'Today'} · Est. wait ~{data?.estimatedWaitMinutes ?? 4} min
              </p>
            </div>
          </div>

          <div className="tv-board-controls">
            <span className={`tv-status-pill ${connected ? 'is-live' : 'is-offline'}`}>
              {connected ? 'Live' : 'Reconnecting'}
            </span>
            <span className="tv-clock" aria-label="Current time">
              {nowText}
            </span>
            {onExit && (
              <button type="button" className="tv-exit-btn" onClick={onExit}>
                Exit TV view
              </button>
            )}
          </div>
        </header>

        <main className="tv-board-grid">
          <section className="tv-panel tv-panel-preparing" aria-label="Now Preparing">
            <div className="tv-panel-head">
              <h2 className="tv-panel-title">Now Preparing</h2>
              <span className="tv-count-pill">{preparing.length}</span>
            </div>

            {preparing.length === 0 ? (
              <p className="tv-empty">No orders in the kitchen right now.</p>
            ) : (
              <div className="tv-token-grid">
                {preparing.map((t, idx) => (
                  <div
                    key={t.tokenNo}
                    className="tv-token-card tv-token-preparing"
                    style={{ animationDelay: `${Math.min(idx * 35, 210)}ms` }}
                  >
                    <div className="tv-token-num">#{t.tokenNo}</div>
                    <div className="tv-token-name">{t.studentName}</div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="tv-panel tv-panel-ready" aria-label="Ready for Collection">
            <div className="tv-panel-head">
              <h2 className="tv-panel-title">Ready for Collection</h2>
              <span className="tv-count-pill is-ready">{ready.length}</span>
            </div>

            {ready.length === 0 ? (
              <p className="tv-empty is-ready">Orders ready for pickup appear here.</p>
            ) : (
              <div className="tv-token-grid tv-token-grid-ready">
                {ready.map((t, idx) => (
                  <div
                    key={t.tokenNo}
                    className="tv-token-card tv-token-ready"
                    style={{ animationDelay: `${Math.min(idx * 35, 210)}ms` }}
                  >
                    <div className="tv-token-num">#{t.tokenNo}</div>
                    <div className="tv-token-name">{t.studentName}</div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </main>

        <section
          className="tv-slideshow-section"
          aria-label="Fresh from the kitchen"
          onMouseEnter={handleTrackMouseEnter}
          onMouseLeave={handleTrackMouseLeave}
        >
          <div ref={trackRef} className="tv-slideshow-track">
            {[...KITCHEN_PHOTOS, ...KITCHEN_PHOTOS].map((photo, index) => (
              <div
                key={`${photo.src}-${index}`}
                className="tv-slideshow-tile"
                aria-hidden={index >= KITCHEN_PHOTOS.length}
              >
                <img src={photo.src} alt={index < KITCHEN_PHOTOS.length ? photo.alt : ''} loading="eager" />
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
