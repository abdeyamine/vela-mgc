import {
  DataUnavailableError,
  type DataProvider,
  type OHLCV,
  type SymbolDescriptor,
  type SymbolInfo,
} from '@luxalgo/vela';

export interface ComexContractMeta {
  ticker: string;
  description: string;
  prefix: string;
  mintick: number;
  pricescale: number;
  pointvalue: number;
  tickValueUsd: number;
}

export const COMEX_CONTRACTS: Record<string, ComexContractMeta> = {
  MGC: {
    ticker: 'MGC',
    description: 'Micro Gold Futures · COMEX ($10/pt · $1.00/tick)',
    prefix: 'COMEX',
    mintick: 0.1,
    pricescale: 10,
    pointvalue: 10,
    tickValueUsd: 1.0,
  },
  GC: {
    ticker: 'GC',
    description: 'Gold Futures · COMEX ($100/pt · $10.00/tick)',
    prefix: 'COMEX',
    mintick: 0.1,
    pricescale: 10,
    pointvalue: 100,
    tickValueUsd: 10.0,
  },
  SIL: {
    ticker: 'SIL',
    description: 'Micro Silver Futures · COMEX ($1,000/pt · $5.00/tick)',
    prefix: 'COMEX',
    mintick: 0.005,
    pricescale: 1000,
    pointvalue: 1000,
    tickValueUsd: 5.0,
  },
  MNQ: {
    ticker: 'MNQ',
    description: 'Micro E-mini Nasdaq-100 · CME ($2/pt · $0.50/tick)',
    prefix: 'CME',
    mintick: 0.25,
    pricescale: 100,
    pointvalue: 2,
    tickValueUsd: 0.5,
  },
};

const TF_TO_API: Record<string, { apiInterval: string; aggregateMinutes?: number }> = {
  '1': { apiInterval: '1m' },
  '1m': { apiInterval: '1m' },
  '3': { apiInterval: '1m', aggregateMinutes: 3 },
  '3m': { apiInterval: '1m', aggregateMinutes: 3 },
  '5': { apiInterval: '5m' },
  '5m': { apiInterval: '5m' },
  '15': { apiInterval: '15m' },
  '15m': { apiInterval: '15m' },
  '30': { apiInterval: '30m' },
  '30m': { apiInterval: '30m' },
  '45': { apiInterval: '15m', aggregateMinutes: 45 },
  '45m': { apiInterval: '15m', aggregateMinutes: 45 },
  '60': { apiInterval: '1h' },
  '1h': { apiInterval: '1h' },
  '1H': { apiInterval: '1h' },
  '120': { apiInterval: '1h', aggregateMinutes: 120 },
  '2h': { apiInterval: '1h', aggregateMinutes: 120 },
  '240': { apiInterval: '4h' },
  '4h': { apiInterval: '4h' },
  '4H': { apiInterval: '4h' },
  D: { apiInterval: '1d' },
  '1D': { apiInterval: '1d' },
  '1d': { apiInterval: '1d' },
  W: { apiInterval: '1d', aggregateMinutes: 10080 },
  '1W': { apiInterval: '1d', aggregateMinutes: 10080 },
  '1w': { apiInterval: '1d', aggregateMinutes: 10080 },
};

function cleanTicker(raw: string): string {
  const parts = raw.toUpperCase().split(':');
  return parts[parts.length - 1] ?? 'MGC';
}

function aggregateClientBars(bars: OHLCV[], minutes: number): OHLCV[] {
  const bucketMs = minutes * 60_000;
  const out = new Map<number, OHLCV>();
  for (const b of bars) {
    const t = Math.floor(b.time / bucketMs) * bucketMs;
    const prev = out.get(t);
    if (!prev) {
      out.set(t, { ...b, time: t });
    } else {
      prev.high = Math.max(prev.high, b.high);
      prev.low = Math.min(prev.low, b.low);
      prev.close = b.close;
      prev.volume = (prev.volume ?? 0) + (b.volume ?? 0);
    }
  }
  return Array.from(out.values()).sort((a, b) => a.time - b.time);
}

const latestBarsCache = new Map<string, OHLCV[]>();
const barListeners = new Set<(ticker: string, timeframe: string, bars: OHLCV[]) => void>();

export function onBarsUpdated(cb: (ticker: string, timeframe: string, bars: OHLCV[]) => void): () => void {
  barListeners.add(cb);
  return () => barListeners.delete(cb);
}

export function getCachedBars(rawSymbol: string, timeframe?: string): OHLCV[] {
  const ticker = cleanTicker(rawSymbol);
  if (timeframe) {
    const exact = latestBarsCache.get(`${ticker}:${timeframe}`);
    if (exact && exact.length > 0) return exact;
  }
  for (const [key, bars] of latestBarsCache.entries()) {
    if (key.startsWith(`${ticker}:`) && bars.length > 0) {
      return bars;
    }
  }
  return [];
}

export class ComexProvider implements DataProvider {

  async listSymbols(): Promise<SymbolDescriptor[]> {
    return Object.values(COMEX_CONTRACTS).map((c) => ({
      ticker: c.ticker,
      description: c.description,
      type: 'futures',
      prefix: c.prefix,
    }));
  }

  async getSymbolInfo(rawTicker: string): Promise<SymbolInfo> {
    const ticker = cleanTicker(rawTicker);
    const meta = COMEX_CONTRACTS[ticker] ?? COMEX_CONTRACTS.MGC!;
    return {
      ticker: meta.ticker,
      description: meta.description,
      type: 'futures',
      currency: 'USD',
      timezone: 'America/New_York',
      session: '24x7',
      mintick: meta.mintick,
      pricescale: meta.pricescale,
      pointvalue: meta.pointvalue,
      timeframes: {
        finest: '1',
        default: '5',
      },
    } as SymbolInfo;
  }

  async getBars(
    rawTicker: string,
    timeframe: string,
    range: { from?: number; to?: number; limit?: number } = {}
  ): Promise<OHLCV[]> {
    const ticker = cleanTicker(rawTicker);
    const mapping = TF_TO_API[timeframe];
    if (!mapping) {
      throw new DataUnavailableError({ reason: 'timeframe', finest: '1', default: '5' });
    }

    // Notice how Vela pages backward using `{ to, limit }` without `from`.
    // When `to` is older than our oldest fetched bar, return [] cleanly to signal history end.
    const params = new URLSearchParams({
      symbol: ticker,
      interval: mapping.apiInterval,
    });
    if (range.limit) {
      params.set('limit', String(Math.max(range.limit * (mapping.aggregateMinutes ? 5 : 1), 600)));
    }

    let attempt = 0;
    let bars: OHLCV[] = [];
    while (attempt < 2) {
      try {
        const res = await fetch(`/api/comex/candles?${params.toString()}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as { ok: boolean; bars?: OHLCV[] };
        bars = Array.isArray(data.bars) ? data.bars : [];
        break;
      } catch (e) {
        attempt++;
        if (attempt >= 2) return [];
        await new Promise((r) => setTimeout(r, 400));
      }
    }

    if (mapping.aggregateMinutes) {
      bars = aggregateClientBars(bars, mapping.aggregateMinutes);
    }

    bars.sort((a, b) => a.time - b.time);
    bars = bars.filter((b, i) => i === 0 || b.time !== bars[i - 1]!.time);

    if (bars.length > 0) {
      const oldest = bars[0]!.time;
      // If Vela is paging backward before our earliest available candle, end pagination cleanly:
      if (range.to !== undefined && range.from === undefined && range.to <= oldest) {
        return [];
      }
      // Cache full recent series before slicing so our AI SMC Scanner always sees the whole chart!
      const prev = latestBarsCache.get(`${ticker}:${timeframe}`);
      if (!prev || bars.length >= prev.length || bars[bars.length - 1]!.time >= prev[prev.length - 1]!.time) {
        latestBarsCache.set(`${ticker}:${timeframe}`, bars);
        for (const cb of barListeners) cb(ticker, timeframe, bars);
      }
    }

    let sliced = bars;
    if (range.from !== undefined) {
      sliced = sliced.filter((b) => b.time >= range.from!);
    }
    if (range.to !== undefined) {
      sliced = sliced.filter((b) => b.time <= range.to!);
    }
    if (range.limit !== undefined && sliced.length > range.limit) {
      sliced = sliced.slice(sliced.length - range.limit);
    }
    return sliced;
  }

  subscribe(rawTicker: string, timeframe: string, onBar: (bar: OHLCV) => void): () => void {
    let active = true;
    const poll = async () => {
      if (!active) return;
      try {
        const recent = await this.getBars(rawTicker, timeframe, { limit: 3 });
        if (!active || recent.length === 0) return;
        for (const bar of recent.slice(-2)) {
          onBar(bar);
        }
      } catch {
        // Ignore transient poll errors
      }
    };
    const timer = window.setInterval(poll, 7_500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }
}
