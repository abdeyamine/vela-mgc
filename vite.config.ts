import { defineConfig, type Plugin } from 'vite';
import type { IncomingMessage, ServerResponse } from 'node:http';

interface CandleBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface CacheEntry {
  fetchedAt: number;
  bars: CandleBar[];
}

const SYMBOL_MAP: Record<string, { yahoo: string; mintick: number; fallbackBinance?: string }> = {
  MGC: { yahoo: 'MGC=F', mintick: 0.1, fallbackBinance: 'PAXGUSDT' },
  GC: { yahoo: 'GC=F', mintick: 0.1, fallbackBinance: 'PAXGUSDT' },
  SIL: { yahoo: 'SIL=F', mintick: 0.005 },
  MNQ: { yahoo: 'MNQ=F', mintick: 0.25 },
};

const INTERVAL_CONFIG: Record<string, { yahooInterval: string; range: string; aggregateHours?: number }> = {
  '1m': { yahooInterval: '1m', range: '7d' },
  '5m': { yahooInterval: '5m', range: '60d' },
  '15m': { yahooInterval: '15m', range: '60d' },
  '30m': { yahooInterval: '30m', range: '60d' },
  '1h': { yahooInterval: '60m', range: '730d' },
  '4h': { yahooInterval: '60m', range: '730d', aggregateHours: 4 },
  '1d': { yahooInterval: '1d', range: '10y' },
};

const cache = new Map<string, CacheEntry>();

function roundToTick(val: number, tick: number): number {
  if (!tick || tick <= 0) return val;
  const inv = Math.round(1 / tick);
  return Math.round(val * inv) / inv;
}

function aggregateBars(bars: CandleBar[], bucketMs: number, mintick: number): CandleBar[] {
  const map = new Map<number, CandleBar>();
  for (const b of bars) {
    const bucket = Math.floor(b.time / bucketMs) * bucketMs;
    const existing = map.get(bucket);
    if (!existing) {
      map.set(bucket, { ...b, time: bucket });
    } else {
      existing.high = roundToTick(Math.max(existing.high, b.high), mintick);
      existing.low = roundToTick(Math.min(existing.low, b.low), mintick);
      existing.close = b.close;
      existing.volume = Math.round((existing.volume + b.volume) * 100) / 100;
    }
  }
  return Array.from(map.values()).sort((a, b) => a.time - b.time);
}

async function fetchYahooCandles(symbolKey: string, intervalKey: string): Promise<CandleBar[]> {
  const sym = SYMBOL_MAP[symbolKey] ?? SYMBOL_MAP.MGC!;
  const cfg = INTERVAL_CONFIG[intervalKey] ?? INTERVAL_CONFIG['5m']!;
  const cacheKey = `${symbolKey}:${cfg.yahooInterval}:${cfg.range}`;
  const now = Date.now();
  const hit = cache.get(cacheKey);

  let rawBars: CandleBar[] = [];
  if (hit && now - hit.fetchedAt < 8_000) {
    rawBars = hit.bars;
  } else {
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym.yahoo)}?interval=${cfg.yahooInterval}&range=${cfg.range}&includePrePost=true`;
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/125.0 Safari/537.36',
          Accept: 'application/json',
        },
      });
      if (!res.ok) throw new Error(`Yahoo HTTP ${res.status}`);
      const json = (await res.json()) as any;
      const result = json?.chart?.result?.[0];
      const timestamps: number[] = result?.timestamp ?? [];
      const quote = result?.indicators?.quote?.[0] ?? {};
      const opens: Array<number | null> = quote.open ?? [];
      const highs: Array<number | null> = quote.high ?? [];
      const lows: Array<number | null> = quote.low ?? [];
      const closes: Array<number | null> = quote.close ?? [];
      const volumes: Array<number | null> = quote.volume ?? [];

      const parsed: CandleBar[] = [];
      for (let i = 0; i < timestamps.length; i++) {
        const t = timestamps[i];
        const o = opens[i];
        const h = highs[i];
        const l = lows[i];
        const c = closes[i];
        if (t == null || o == null || h == null || l == null || c == null) continue;
        if (!Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c)) continue;
        parsed.push({
          time: t * 1000,
          open: roundToTick(o, sym.mintick),
          high: roundToTick(h, sym.mintick),
          low: roundToTick(l, sym.mintick),
          close: roundToTick(c, sym.mintick),
          volume: Math.max(0, Number(volumes[i] ?? 0)),
        });
      }
      parsed.sort((a, b) => a.time - b.time);
      rawBars = parsed.filter((b, idx) => idx === 0 || b.time !== parsed[idx - 1]!.time);
      if (rawBars.length > 0) {
        cache.set(cacheKey, { fetchedAt: now, bars: rawBars });
      }
    } catch (err) {
      if (hit) {
        rawBars = hit.bars;
      } else if (sym.fallbackBinance) {
        const bInterval = intervalKey === '1d' ? '1d' : intervalKey;
        const bUrl = `https://api.binance.com/api/v3/klines?symbol=${sym.fallbackBinance}&interval=${bInterval}&limit=1000`;
        const bRes = await fetch(bUrl);
        const rows = (await bRes.json()) as any[];
        rawBars = rows.map((r) => ({
          time: Number(r[0]),
          open: roundToTick(Number(r[1]), sym.mintick),
          high: roundToTick(Number(r[2]), sym.mintick),
          low: roundToTick(Number(r[3]), sym.mintick),
          close: roundToTick(Number(r[4]), sym.mintick),
          volume: Number(r[5]),
        }));
      } else {
        throw err;
      }
    }
  }

  if (cfg.aggregateHours) {
    return aggregateBars(rawBars, cfg.aggregateHours * 3_600_000, sym.mintick);
  }
  return rawBars;
}

function readJsonBody(req: IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function comexAndAgentBridgePlugin(): Plugin {
  let latestChartState: Record<string, unknown> = {
    connected: false,
    symbol: 'MGC',
    timeframe: '5',
    updatedAt: null,
  };
  const sseClients = new Set<ServerResponse>();
  const commandQueue: Array<{ id: string; command: any; createdAt: number }> = [];

  return {
    name: 'vela-mgc-comex-and-agent-bridge',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url) return next();
        const url = new URL(req.url, 'http://localhost');

        // 1. Live COMEX / CME Futures OHLCV endpoint
        if (url.pathname === '/api/comex/candles' && req.method === 'GET') {
          try {
            const symbol = (url.searchParams.get('symbol') ?? 'MGC').toUpperCase();
            const interval = url.searchParams.get('interval') ?? '5m';
            const from = url.searchParams.get('from') ? Number(url.searchParams.get('from')) : undefined;
            const to = url.searchParams.get('to') ? Number(url.searchParams.get('to')) : undefined;
            const limit = url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 1500;

            let bars = await fetchYahooCandles(symbol, interval);
            if (from !== undefined && Number.isFinite(from)) {
              bars = bars.filter((b) => b.time >= from);
            }
            if (to !== undefined && Number.isFinite(to)) {
              bars = bars.filter((b) => b.time <= to);
            }
            if (limit && bars.length > limit) {
              bars = bars.slice(bars.length - limit);
            }

            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.setHeader('Cache-Control', 'no-store');
            res.end(JSON.stringify({ ok: true, symbol, interval, count: bars.length, bars }));
          } catch (err: any) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: false, error: String(err?.message ?? err) }));
          }
          return;
        }

        // 2. AI Agent SSE stream -> Browser Vela Workspace listens here for live AI commands
        if (url.pathname === '/api/agent/events' && req.method === 'GET') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
          });
          res.write(`data: ${JSON.stringify({ type: 'connected', ts: Date.now() })}\n\n`);
          // Replay any queued commands waiting for a client
          while (commandQueue.length > 0) {
            const item = commandQueue.shift()!;
            res.write(`data: ${JSON.stringify({ type: 'command', id: item.id, payload: item.command })}\n\n`);
          }
          sseClients.add(res);
          req.on('close', () => {
            sseClients.delete(res);
          });
          return;
        }

        // 3. Browser Vela Workspace reports live chart state for AI Agent inspection
        if (url.pathname === '/api/agent/report-state' && req.method === 'POST') {
          try {
            const body = await readJsonBody(req);
            latestChartState = {
              ...body,
              connected: true,
              activeClients: sseClients.size,
              updatedAt: new Date().toISOString(),
            };
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: true }));
          } catch (err: any) {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: false, error: String(err?.message ?? err) }));
          }
          return;
        }

        // 4. AI Agent reads current open Vela chart state
        if (url.pathname === '/api/agent/state' && req.method === 'GET') {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              ok: true,
              activeClients: sseClients.size,
              state: latestChartState,
            })
          );
          return;
        }

        // 5. AI Agent dispatches a live command to the open Vela chart
        if (url.pathname === '/api/agent/command' && req.method === 'POST') {
          try {
            const command = await readJsonBody(req);
            const id = `cmd_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
            const packet = `data: ${JSON.stringify({ type: 'command', id, payload: command })}\n\n`;
            if (sseClients.size > 0) {
              for (const client of sseClients) {
                client.write(packet);
              }
            } else {
              commandQueue.push({ id, command, createdAt: Date.now() });
              if (commandQueue.length > 25) commandQueue.shift();
            }
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(
              JSON.stringify({
                ok: true,
                id,
                deliveredToClients: sseClients.size,
                queued: sseClients.size === 0,
              })
            );
          } catch (err: any) {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: false, error: String(err?.message ?? err) }));
          }
          return;
        }

        next();
      });
    },
  };
}

export default defineConfig({
  server: {
    port: 5190,
    strictPort: true,
    host: '0.0.0.0',
    allowedHosts: true,
    cors: true,
  },
  plugins: [comexAndAgentBridgePlugin()],
});
