import { useEffect, useState } from 'react';
import { api } from '../api';
import { DisplayBoardData } from '../types';

export function DisplayBoardPage({ onExit }: { onExit?: () => void }) {
  const [data, setData] = useState<DisplayBoardData | null>(null);
  const [connected, setConnected] = useState(true);
  const [nowText, setNowText] = useState(() => new Date().toLocaleTimeString());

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

  return (
    <div
      style={{
        minHeight: '100vh',
        background: '#0f172a',
        color: '#f8fafc',
        padding: '24px 32px',
        display: 'flex',
        flexDirection: 'column',
        gap: 24,
      }}
    >
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          borderBottom: '2px solid #334155',
          paddingBottom: 16,
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <div>
          <div style={{ fontSize: '2.2rem', fontWeight: 900, letterSpacing: '-0.02em', color: '#fbbf24' }}>
            {data?.canteenName ?? 'Manasvi Foods'} — Live Token Board
          </div>
          <div style={{ fontSize: '1.1rem', color: '#94a3b8' }}>
            {data?.tokenDate ?? ''} • Est. Wait: ~{data?.estimatedWaitMinutes ?? 4} min
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <span
            style={{
              padding: '6px 14px',
              borderRadius: 999,
              fontWeight: 800,
              background: connected ? '#14532d' : '#7f1d1d',
              color: connected ? '#86efac' : '#fecaca',
            }}
          >
            {connected ? '● LIVE' : '● RECONNECTING…'}
          </span>
          <span style={{ fontSize: '1.5rem', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
            {nowText}
          </span>
          {onExit && (
            <button className="btn btn-outline btn-sm" onClick={onExit}>
              Exit TV View
            </button>
          )}
        </div>
      </header>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))',
          gap: 28,
          flex: 1,
        }}
      >
        <section
          style={{
            background: '#1e293b',
            borderRadius: 20,
            padding: 24,
            border: '2px solid #f59e0b',
          }}
        >
          <h2 style={{ margin: '0 0 20px', fontSize: '2rem', color: '#fbbf24', textTransform: 'uppercase' }}>
            Now Preparing ({data?.nowPreparing.length ?? 0})
          </h2>
          {!data || data.nowPreparing.length === 0 ? (
            <div style={{ fontSize: '1.5rem', color: '#94a3b8' }}>No orders currently preparing</div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 16 }}>
              {data.nowPreparing.map((t) => (
                <div
                  key={t.tokenNo}
                  style={{
                    background: '#334155',
                    borderRadius: 16,
                    padding: '18px 12px',
                    textAlign: 'center',
                  }}
                >
                  <div style={{ fontSize: '3.6rem', fontWeight: 900, lineHeight: 1, color: '#fef3c7' }}>
                    #{t.tokenNo}
                  </div>
                  <div style={{ fontSize: '1.05rem', color: '#cbd5e1', marginTop: 6 }}>{t.studentName}</div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section
          style={{
            background: '#052e16',
            borderRadius: 20,
            padding: 24,
            border: '3px solid #22c55e',
          }}
        >
          <h2 style={{ margin: '0 0 20px', fontSize: '2rem', color: '#4ade80', textTransform: 'uppercase' }}>
            Ready for Collection ({data?.readyForCollection.length ?? 0})
          </h2>
          {!data || data.readyForCollection.length === 0 ? (
            <div style={{ fontSize: '1.5rem', color: '#86efac' }}>Tokens ready for pickup will appear here</div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 18 }}>
              {data.readyForCollection.map((t) => (
                <div
                  key={t.tokenNo}
                  style={{
                    background: '#16a34a',
                    borderRadius: 16,
                    padding: '22px 12px',
                    textAlign: 'center',
                    boxShadow: '0 10px 30px rgba(34, 197, 94, 0.35)',
                  }}
                >
                  <div style={{ fontSize: '4.4rem', fontWeight: 900, lineHeight: 1, color: '#ffffff' }}>
                    #{t.tokenNo}
                  </div>
                  <div style={{ fontSize: '1.15rem', fontWeight: 700, color: '#ecfdf5', marginTop: 8 }}>
                    {t.studentName}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
