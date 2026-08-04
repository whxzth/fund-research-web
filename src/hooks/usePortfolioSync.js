import { useEffect, useRef, useState } from 'react';
import { fetchPortfolioState, savePortfolioState } from '../lib/apiClient.js';
import { finiteNumber } from '../lib/numeric.js';

function readLocal(key, fallback) {
  try {
    const stored = window.localStorage.getItem(key);
    return stored === null ? fallback : JSON.parse(stored);
  } catch {
    return fallback;
  }
}

function writeLocal(key, value) {
  try { window.localStorage.setItem(key, JSON.stringify(value)); } catch { /* offline/private storage */ }
}

function finite(value, fallback = 0) {
  return finiteNumber(value) ?? fallback;
}

function arrayValue(value) {
  return Array.isArray(value) ? value : [];
}

function normalizeWatchlist(value) {
  const seen = new Set();
  return arrayValue(value).reduce((result, item) => {
    const source = item && typeof item === 'object' ? item : { code: item };
    const code = String(source.code || '').trim().replace(/\.0+$/, '').padStart(6, '0');
    if (!/^\d{6}$/.test(code) || seen.has(code)) return result;
    seen.add(code);
    result.push({ ...source, code });
    return result;
  }, []);
}

function readLocalPortfolio() {
  const settings = readLocal('nav-research-portfolio-settings-v1', {
    cash: 0,
    reserve: 20,
    maxWeight: 30,
    lossTolerance: 15,
  });
  return {
    holdings: arrayValue(readLocal('nav-research-holdings-v1', [])),
    watchlist: normalizeWatchlist(readLocal('nav-research-watchlist-v1', [])),
    settings: {
      cash: finite(settings?.cash),
      reserve: finite(settings?.reserve, 20) / 100,
      maxWeight: finite(settings?.maxWeight, 30) / 100,
      lossTolerance: finite(settings?.lossTolerance, 15) / 100,
    },
    plans: arrayValue(readLocal('nav-research-plans-v1', [])),
    reminders: arrayValue(readLocal('nav-research-reminders-v1', [])),
    transactions: arrayValue(readLocal('nav-research-transactions-v1', [])),
  };
}

function hasLocalPortfolioData(state) {
  return state.holdings.length > 0
    || state.watchlist.length > 0
    || state.plans.length > 0
    || state.reminders.length > 0
    || state.transactions.length > 0
    || state.settings.cash > 0
    || state.settings.reserve !== 0.2
    || state.settings.maxWeight !== 0.3
    || state.settings.lossTolerance !== 0.15;
}

export function usePortfolioSync() {
  const [holdings, setHoldings] = useState(() => arrayValue(readLocal('nav-research-holdings-v1', [])));
  const [watchlist, setWatchlist] = useState(() => normalizeWatchlist(readLocal('nav-research-watchlist-v1', [])));
  const [syncStatus, setSyncStatus] = useState('loading');
  const readyRef = useRef(false);
  const hydrationRef = useRef(false);
  const revisionRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    fetchPortfolioState()
      .then(async (remote) => {
        if (cancelled) return;
        if (remote.hasData) {
          revisionRef.current = remote.revision ?? null;
          setHoldings(arrayValue(remote.holdings));
          setWatchlist(normalizeWatchlist(remote.watchlist));
        } else {
          const local = readLocalPortfolio();
          if (hasLocalPortfolioData(local)) {
            try {
              const migrated = await savePortfolioState(local, { revision: revisionRef.current });
              if (!cancelled) {
                revisionRef.current = migrated.revision ?? revisionRef.current;
                setHoldings(arrayValue(migrated.holdings));
                setWatchlist(normalizeWatchlist(migrated.watchlist));
              }
            } catch {
              if (!cancelled) {
                setHoldings(local.holdings);
                setWatchlist(local.watchlist);
              }
            }
          }
        }
        if (cancelled) return;
        hydrationRef.current = true;
        readyRef.current = true;
        setSyncStatus('synced');
      })
      .catch(() => {
        if (cancelled) return;
        hydrationRef.current = true;
        readyRef.current = true;
        setSyncStatus('offline');
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => { writeLocal('nav-research-holdings-v1', holdings); }, [holdings]);
  useEffect(() => { writeLocal('nav-research-watchlist-v1', watchlist); }, [watchlist]);

  useEffect(() => {
    if (!readyRef.current || !hydrationRef.current) return undefined;
    const timer = window.setTimeout(() => {
      savePortfolioState({ holdings, watchlist }, { revision: revisionRef.current })
        .then((saved) => {
          revisionRef.current = saved?.revision ?? revisionRef.current;
          setSyncStatus('synced');
        })
        .catch(async (error) => {
          if (error?.status !== 409) {
            setSyncStatus('offline');
            return;
          }
          try {
            const latest = await fetchPortfolioState();
            const saved = await savePortfolioState(
              { holdings, watchlist },
              { revision: latest?.revision },
            );
            revisionRef.current = saved?.revision ?? latest?.revision ?? revisionRef.current;
            setSyncStatus('synced');
          } catch {
            setSyncStatus('offline');
          }
        });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [holdings, watchlist]);

  return { holdings, setHoldings, watchlist, setWatchlist, syncStatus };
}
