import type { OHLCV, Vela } from '@luxalgo/vela';
import { COMEX_CONTRACTS } from '../providers/comexProvider';

export interface SmcDetectionSummary {
  lastPrice: number;
  priceChangePts: number;
  priceChangePct: number;
  atrPoints: number;
  atrTicks: number;
  atrUsdPerContract: number;
  todayHigh: number;
  todayLow: number;
  todayRangePts: number;
  todayRangeUsd: number;
  pdh: number | null;
  pdl: number | null;
  orbHigh: number | null;
  orbLow: number | null;
  orbStartTime: number | null;
  sessionOpenBar: OHLCV | null;
  trendBias: 'Bullish' | 'Bearish' | 'Balanced';
  fvgs: Array<{ kind: 'bullish' | 'bearish'; bar: OHLCV; top: number; bottom: number }>;
  orderBlocks: Array<{ kind: 'demand' | 'supply'; bar: OHLCV }>;
  liquidityLevels: Array<{ kind: 'BSL' | 'SSL'; bar: OHLCV; price: number }>;
}

function nyDateKey(epochMs: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(epochMs));
}

function nyHourMinute(epochMs: number): { hour: number; minute: number; totalMin: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(epochMs));
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  return { hour, minute, totalMin: hour * 60 + minute };
}

export function computeAtr(bars: OHLCV[], period = 14): number {
  if (bars.length < 2) return 1.5;
  const start = Math.max(1, bars.length - period * 2);
  let trSum = 0;
  let count = 0;
  for (let i = start; i < bars.length; i++) {
    const cur = bars[i]!;
    const prev = bars[i - 1]!;
    const tr = Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close));
    trSum += tr;
    count++;
  }
  return count > 0 ? trSum / count : 1.5;
}

export function analyzeMgcBars(bars: OHLCV[], rawSymbol = 'MGC'): SmcDetectionSummary | null {
  if (!bars || bars.length < 10) return null;
  const cleanSym = rawSymbol.toUpperCase().split(':').pop() ?? 'MGC';
  const contract = COMEX_CONTRACTS[cleanSym] ?? COMEX_CONTRACTS.MGC!;
  const last = bars[bars.length - 1]!;
  const atrPoints = computeAtr(bars, 14);
  const atrTicks = Math.round(atrPoints / contract.mintick);
  const atrUsdPerContract = Math.round(atrTicks * contract.tickValueUsd * 100) / 100;

  // Group bars by NY trading day
  const byDay = new Map<string, OHLCV[]>();
  for (const b of bars) {
    const k = nyDateKey(b.time);
    const arr = byDay.get(k);
    if (arr) arr.push(b);
    else byDay.set(k, [b]);
  }
  const dayKeys = Array.from(byDay.keys()).sort();
  const todayKey = dayKeys[dayKeys.length - 1]!;
  const priorKey = dayKeys.length >= 2 ? dayKeys[dayKeys.length - 2]! : null;

  const todayBars = byDay.get(todayKey) ?? bars.slice(-30);
  const priorBars = priorKey ? byDay.get(priorKey) ?? [] : [];

  const todayHigh = Math.max(...todayBars.map((b) => b.high));
  const todayLow = Math.min(...todayBars.map((b) => b.low));
  const todayOpen = todayBars[0]?.open ?? bars[0]!.open;
  const priceChangePts = last.close - todayOpen;
  const priceChangePct = todayOpen !== 0 ? (priceChangePts / todayOpen) * 100 : 0;

  const pdh = priorBars.length > 0 ? Math.max(...priorBars.map((b) => b.high)) : null;
  const pdl = priorBars.length > 0 ? Math.min(...priorBars.map((b) => b.low)) : null;

  // COMEX Gold Opening Range: 08:20 - 08:35 ET (500 to 515 mins), fallback first 3 bars of today's session
  let orbCandidates = todayBars.filter((b) => {
    const { totalMin } = nyHourMinute(b.time);
    return totalMin >= 500 && totalMin < 515;
  });
  if (orbCandidates.length === 0) {
    orbCandidates = todayBars.filter((b) => {
      const { totalMin } = nyHourMinute(b.time);
      return totalMin >= 570 && totalMin < 585; // 09:30 - 09:45 ET NY Open fallback
    });
  }
  if (orbCandidates.length === 0 && todayBars.length >= 3) {
    orbCandidates = todayBars.slice(0, 3);
  }

  const orbHigh = orbCandidates.length > 0 ? Math.max(...orbCandidates.map((b) => b.high)) : null;
  const orbLow = orbCandidates.length > 0 ? Math.min(...orbCandidates.map((b) => b.low)) : null;
  const orbStartTime = orbCandidates[0]?.time ?? todayBars[0]?.time ?? null;

  // EMA 20 vs EMA 50 simple trend check
  const slice50 = bars.slice(-50);
  const avg20 = bars.slice(-20).reduce((s, b) => s + b.close, 0) / Math.min(20, bars.length);
  const avg50 = slice50.reduce((s, b) => s + b.close, 0) / slice50.length;
  const trendBias: 'Bullish' | 'Bearish' | 'Balanced' =
    last.close > avg20 && avg20 > avg50 + atrPoints * 0.1
      ? 'Bullish'
      : last.close < avg20 && avg20 < avg50 - atrPoints * 0.1
        ? 'Bearish'
        : 'Balanced';

  // Scan recent 140 bars for unmitigated FVGs, Order Blocks, and Resting Liquidity
  const scanStart = Math.max(2, bars.length - 140);
  const fvgs: SmcDetectionSummary['fvgs'] = [];
  const orderBlocks: SmcDetectionSummary['orderBlocks'] = [];
  const liquidityLevels: SmcDetectionSummary['liquidityLevels'] = [];

  for (let i = scanStart; i < bars.length - 2; i++) {
    const prev = bars[i - 1]!;
    const mid = bars[i]!;
    const next = bars[i + 1]!;

    // Bullish FVG: prev.high < next.low with meaningful gap >= 0.22 * ATR
    if (next.low - prev.high >= atrPoints * 0.22) {
      const bottom = prev.high;
      const top = next.low;
      // Check if completely filled by subsequent closes below bottom
      let filled = false;
      for (let j = i + 2; j < bars.length; j++) {
        if (bars[j]!.low <= bottom) {
          filled = true;
          break;
        }
      }
      if (!filled) {
        fvgs.push({ kind: 'bullish', bar: mid, top, bottom });
      }
    }

    // Bearish FVG: prev.low > next.high
    if (prev.low - next.high >= atrPoints * 0.22) {
      const top = prev.low;
      const bottom = next.high;
      let filled = false;
      for (let j = i + 2; j < bars.length; j++) {
        if (bars[j]!.high >= top) {
          filled = true;
          break;
        }
      }
      if (!filled) {
        fvgs.push({ kind: 'bearish', bar: mid, top, bottom });
      }
    }

    // Order Blocks: opposing candle immediately prior to strong displacement (>= 1.35 * ATR)
    const bodyNext = Math.abs(next.close - next.open);
    if (mid.close < mid.open && next.close > next.open && bodyNext >= atrPoints * 1.25 && next.close > mid.high) {
      let broken = false;
      for (let j = i + 2; j < bars.length; j++) {
        if (bars[j]!.close < mid.low) {
          broken = true;
          break;
        }
      }
      if (!broken) orderBlocks.push({ kind: 'demand', bar: mid });
    } else if (mid.close > mid.open && next.close < next.open && bodyNext >= atrPoints * 1.25 && next.close < mid.low) {
      let broken = false;
      for (let j = i + 2; j < bars.length; j++) {
        if (bars[j]!.close > mid.high) {
          broken = true;
          break;
        }
      }
      if (!broken) orderBlocks.push({ kind: 'supply', bar: mid });
    }
  }

  // Swing highs / lows (3-bar pivot) that remain unswept for BSL / SSL Liquidity
  for (let i = Math.max(4, bars.length - 120); i < bars.length - 4; i++) {
    const b = bars[i]!;
    const isPivotHigh =
      b.high > bars[i - 1]!.high &&
      b.high > bars[i - 2]!.high &&
      b.high >= bars[i - 3]!.high &&
      b.high > bars[i + 1]!.high &&
      b.high > bars[i + 2]!.high &&
      b.high >= bars[i + 3]!.high;
    if (isPivotHigh) {
      let swept = false;
      for (let j = i + 4; j < bars.length; j++) {
        if (bars[j]!.high > b.high) {
          swept = true;
          break;
        }
      }
      if (!swept) liquidityLevels.push({ kind: 'BSL', bar: b, price: b.high });
    }

    const isPivotLow =
      b.low < bars[i - 1]!.low &&
      b.low < bars[i - 2]!.low &&
      b.low <= bars[i - 3]!.low &&
      b.low < bars[i + 1]!.low &&
      b.low < bars[i + 2]!.low &&
      b.low <= bars[i + 3]!.low;
    if (isPivotLow) {
      let swept = false;
      for (let j = i + 4; j < bars.length; j++) {
        if (bars[j]!.low < b.low) {
          swept = true;
          break;
        }
      }
      if (!swept) liquidityLevels.push({ kind: 'SSL', bar: b, price: b.low });
    }
  }

  const todayRangePts = todayHigh - todayLow;
  const todayRangeUsd = Math.round((todayRangePts / contract.mintick) * contract.tickValueUsd);

  return {
    lastPrice: last.close,
    priceChangePts,
    priceChangePct,
    atrPoints,
    atrTicks,
    atrUsdPerContract,
    todayHigh,
    todayLow,
    todayRangePts,
    todayRangeUsd,
    pdh,
    pdl,
    orbHigh,
    orbLow,
    orbStartTime,
    sessionOpenBar: todayBars[0] ?? null,
    trendBias,
    fvgs: fvgs.slice(-4),
    orderBlocks: orderBlocks.slice(-3),
    liquidityLevels: liquidityLevels.slice(-4),
  };
}

// Track drawing IDs placed by the AI Agent so "Clear AI Drawings" never deletes user drawings
const aiDrawingIds = new Set<string>();

export function clearAiDrawings(chart: Vela): number {
  let removed = 0;
  for (const id of Array.from(aiDrawingIds)) {
    try {
      chart.drawings.remove(id);
      removed++;
    } catch {
      // ignore already deleted drawing
    }
    aiDrawingIds.delete(id);
  }
  return removed;
}

export function getAiDrawingsCount(): number {
  return aiDrawingIds.size;
}

export function markupSmcOnChart(chart: Vela, summary: SmcDetectionSummary): { added: number; details: string } {
  let added = 0;
  const d = chart.drawings;

  for (const fvg of summary.fvgs) {
    const midPrice = (fvg.top + fvg.bottom) / 2;
    const item = d.add('fairvaluegap', {
      anchors: [{ time: fvg.bar.time, price: midPrice }],
    });
    if (item) {
      aiDrawingIds.add(item.id);
      added++;
    }
  }

  for (const ob of summary.orderBlocks) {
    const midPrice = (ob.bar.high + ob.bar.low) / 2;
    const item = d.add('orderblock', {
      anchors: [{ time: ob.bar.time, price: midPrice }],
    });
    if (item) {
      aiDrawingIds.add(item.id);
      added++;
    }
  }

  for (const liq of summary.liquidityLevels) {
    const item = d.add('liquidity', {
      anchors: [{ time: liq.bar.time, price: liq.price }],
    });
    if (item) {
      aiDrawingIds.add(item.id);
      added++;
    }
  }

  return {
    added,
    details: `Drawn ${summary.fvgs.length} FVGs, ${summary.orderBlocks.length} Order Blocks, and ${summary.liquidityLevels.length} BSL/SSL Liquidity levels.`,
  };
}

export function markupMgcSessionLevels(chart: Vela, bars: OHLCV[], summary: SmcDetectionSummary): { added: number; details: string } {
  let added = 0;
  const d = chart.drawings;
  const lastBar = bars[bars.length - 1]!;
  const addedLabels: string[] = [];

  const addLevel = (price: number | null, label: string, color: string, style: 'solid' | 'dashed' | 'dotted' = 'dashed') => {
    if (price == null || !Number.isFinite(price)) return;
    const item = d.add('hline', {
      anchors: [{ time: lastBar.time, price }],
      style: { lineColor: color, lineWidth: 1.5, lineStyle: style, priceLabels: true },
      text: { value: `${label} (${price.toFixed(1)})`, size: 'normal', hAlign: 'right', vAlign: 'top' },
    });
    if (item) {
      aiDrawingIds.add(item.id);
      added++;
      addedLabels.push(label);
    }
  };

  addLevel(summary.pdh, 'PDH · Prior Day High', '#e5a93c', 'dashed');
  addLevel(summary.pdl, 'PDL · Prior Day Low', '#e5a93c', 'dashed');
  addLevel(summary.orbHigh, 'COMEX ORB High', '#26b37e', 'solid');
  addLevel(summary.orbLow, 'COMEX ORB Low', '#e15260', 'solid');

  // Draw Opening Range Box if ORB is available
  if (summary.orbHigh != null && summary.orbLow != null && summary.orbStartTime != null) {
    const box = d.add('box', {
      anchors: [
        { time: summary.orbStartTime, price: summary.orbHigh },
        { time: lastBar.time, price: summary.orbLow },
      ],
      style: { lineColor: '#e5a93c', lineWidth: 1, fillColor: '#e5a93c18' },
      props: { midline: true },
    });
    if (box) {
      aiDrawingIds.add(box.id);
      added++;
    }
  }

  return {
    added,
    details: `Plotted ${addedLabels.join(', ')} + 50% ORB Equilibrium Box.`,
  };
}

export function addSessionAnchoredVwap(chart: Vela, summary: SmcDetectionSummary): boolean {
  if (!summary.sessionOpenBar) return false;
  const item = chart.drawings.add('anchoredvwap', {
    anchors: [{ time: summary.sessionOpenBar.time, price: summary.sessionOpenBar.open }],
  });
  if (item) {
    aiDrawingIds.add(item.id);
    return true;
  }
  return false;
}

export function placePositionOnChart(
  chart: Vela,
  bars: OHLCV[],
  side: 'long' | 'short',
  stopTicks: number,
  rrRatio: number,
  rawSymbol = 'MGC'
): boolean {
  if (bars.length < 3) return false;
  const cleanSym = rawSymbol.toUpperCase().split(':').pop() ?? 'MGC';
  const contract = COMEX_CONTRACTS[cleanSym] ?? COMEX_CONTRACTS.MGC!;
  const last = bars[bars.length - 1]!;
  const prev = bars[Math.max(0, bars.length - 12)]!;
  const spanMs = Math.max(60_000 * 10, (last.time - prev.time) * 1.5);

  const stopDist = stopTicks * contract.mintick;
  const targetDist = stopDist * rrRatio;
  const entryPrice = last.close;
  const targetPrice = side === 'long' ? entryPrice + targetDist : entryPrice - targetDist;

  const item = chart.drawings.add('position', {
    anchors: [
      { time: last.time, price: entryPrice },
      { time: last.time + spanMs, price: targetPrice },
    ],
  });
  if (item) {
    aiDrawingIds.add(item.id);
    return true;
  }
  return false;
}
