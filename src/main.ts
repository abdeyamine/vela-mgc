import './style.css';
import { VelaWorkspace } from '@luxalgo/vela/workspace';
import { BinanceProvider } from '@luxalgo/vela/providers/binance';
import { HyperliquidProvider } from '@luxalgo/vela/providers/hyperliquid';
import { PineWorkerEngine } from '@luxalgo/vela-pinets';
import {
  ComexProvider,
  COMEX_CONTRACTS,
  getCachedBars,
  onBarsUpdated,
} from './providers/comexProvider';
import { MGC_PINE_PRESETS } from './agent/mgcPresets';
import {
  analyzeMgcBars,
  markupSmcOnChart,
  markupMgcSessionLevels,
  addSessionAnchoredVwap,
  placePositionOnChart,
  clearAiDrawings,
  getAiDrawingsCount,
  type SmcDetectionSummary,
} from './agent/smcAnalyzer';

const comexProvider = new ComexProvider();

const ws = new VelaWorkspace('#vela-workspace-container', {
  layout: '1',
  symbol: 'COMEX:MGC',
  timeframe: '5',
  timezone: 'America/New_York',
  live: true,
  theme: 'dark',
  cells: {
    mgc: { symbol: 'COMEX:MGC', timeframe: '5' },
    paxg: { symbol: 'BINANCE:PAXGUSDT', timeframe: '15' },
  },
  providers: {
    comex: () => comexProvider,
    binance: () => new BinanceProvider(),
    hyperliquid: () => new HyperliquidProvider(),
  },
  engines: {
    pine: () => new PineWorkerEngine(),
  },
  indicators: MGC_PINE_PRESETS.map((p) => ({
    name: p.name,
    script: p.script,
    language: 'pine',
    enabled: Boolean(p.enabledByDefault),
  })),
  persist: false,
});

// Expose workspace for quick debugging & browser inspection
(window as any).velaWorkspace = ws;

// DOM References
const teleSymbol = document.getElementById('tele-symbol')!;
const telePrice = document.getElementById('tele-price')!;
const teleRange = document.getElementById('tele-range')!;
const teleAtr = document.getElementById('tele-atr')!;
const teleBias = document.getElementById('tele-bias')!;
const lvlPdh = document.getElementById('lvl-pdh')!;
const lvlPdl = document.getElementById('lvl-pdl')!;
const lvlOrbH = document.getElementById('lvl-orbh')!;
const lvlOrbL = document.getElementById('lvl-orbl')!;
const drawingsCounter = document.getElementById('drawings-counter')!;
const agentLog = document.getElementById('agent-log')!;
const promptForm = document.getElementById('agent-prompt-form') as HTMLFormElement;
const promptInput = document.getElementById('agent-prompt-input') as HTMLInputElement;

const presetSelect = document.getElementById('pine-preset-select') as HTMLSelectElement;
const presetDesc = document.getElementById('pine-preset-desc')!;
const pineEditor = document.getElementById('pine-editor') as HTMLTextAreaElement;
const pineStatus = document.getElementById('pine-status')!;

const riskUsdInput = document.getElementById('risk-usd-input') as HTMLInputElement;
const stopTicksInput = document.getElementById('stop-ticks-input') as HTMLInputElement;
const rrRatioInput = document.getElementById('rr-ratio-input') as HTMLInputElement;
const dailyDdInput = document.getElementById('daily-dd-input') as HTMLInputElement;

let latestSummary: SmcDetectionSummary | null = null;
let activeCustomPineHandle: any = null;
let isSplitLayout = false;

function appendLog(role: 'AI' | 'YOU' | 'REMOTE', text: string) {
  const row = document.createElement('div');
  row.className = 'log-entry';
  const badge = document.createElement('span');
  badge.className = `log-role ${role === 'YOU' ? 'role-user' : ''}`;
  badge.textContent = role === 'REMOTE' ? '[ANTIGRAVITY]' : `[${role}]`;
  const msg = document.createElement('span');
  msg.textContent = text;
  row.append(badge, msg);
  agentLog.appendChild(row);
  agentLog.scrollTop = agentLog.scrollHeight;
}

function updateAiCounter() {
  const count = getAiDrawingsCount();
  drawingsCounter.textContent = `${count} AI mark${count === 1 ? '' : 's'}`;
}

async function resolveActiveBars() {
  const market = ws.chart.market;
  const sym = market.symbol ?? 'COMEX:MGC';
  const tf = market.timeframe ?? '5';
  let bars = getCachedBars(sym, tf);
  if (bars.length === 0 && !sym.toUpperCase().includes('BINANCE')) {
    bars = await comexProvider.getBars(sym, tf, { limit: 600 });
  }
  return { sym, tf, bars };
}

async function refreshTelemetryAndReport() {
  const { sym, tf, bars } = await resolveActiveBars();
  const tfLabel = /^\d+$/.test(tf) ? `${tf}m` : tf;
  teleSymbol.textContent = `${sym} · ${tfLabel}`;

  // Sync quick market chip active state
  document.querySelectorAll<HTMLButtonElement>('.sym-chip').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.symbol?.toUpperCase() === sym.toUpperCase());
  });

  if (bars.length < 10) return;
  const summary = analyzeMgcBars(bars, sym);
  if (!summary) return;
  latestSummary = summary;

  const sign = summary.priceChangePts >= 0 ? '+' : '';
  telePrice.textContent = `${summary.lastPrice.toFixed(1)} (${sign}${summary.priceChangePts.toFixed(1)})`;
  telePrice.className = `metric-val mono ${summary.priceChangePts >= 0 ? 'txt-up' : 'txt-down'}`;

  teleRange.textContent = `${summary.todayRangePts.toFixed(1)} pts ($${summary.todayRangeUsd}/ct)`;
  teleAtr.textContent = `${summary.atrTicks} ticks ($${summary.atrUsdPerContract.toFixed(0)})`;
  teleBias.textContent = summary.trendBias;
  teleBias.className = `metric-val ${
    summary.trendBias === 'Bullish' ? 'txt-up' : summary.trendBias === 'Bearish' ? 'txt-down' : ''
  }`;

  lvlPdh.textContent = summary.pdh != null ? summary.pdh.toFixed(1) : '—';
  lvlPdl.textContent = summary.pdl != null ? summary.pdl.toFixed(1) : '—';
  lvlOrbH.textContent = summary.orbHigh != null ? summary.orbHigh.toFixed(1) : '—';
  lvlOrbL.textContent = summary.orbLow != null ? summary.orbLow.toFixed(1) : '—';

  // Report live chart state to Vite SSE Agent Bridge so Antigravity can read it anytime
  try {
    await fetch('/api/agent/report-state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        symbol: sym,
        timeframe: tf,
        lastPrice: summary.lastPrice,
        todayHigh: summary.todayHigh,
        todayLow: summary.todayLow,
        todayRangePts: Number(summary.todayRangePts.toFixed(2)),
        todayRangeUsdPerContract: summary.todayRangeUsd,
        atrPoints: Number(summary.atrPoints.toFixed(2)),
        atrTicks: summary.atrTicks,
        pdh: summary.pdh,
        pdl: summary.pdl,
        orbHigh: summary.orbHigh,
        orbLow: summary.orbLow,
        trendBias: summary.trendBias,
        detectedFvgs: summary.fvgs.length,
        detectedOrderBlocks: summary.orderBlocks.length,
        detectedLiquidityPools: summary.liquidityLevels.length,
        aiDrawingsOnChart: getAiDrawingsCount(),
      }),
    });
  } catch {
    // non-fatal
  }
}

// Execute structured command (called from UI buttons, Natural Language console, OR remote Antigravity Agent SSE)
async function executeAgentAction(
  cmd: {
    action: string;
    symbol?: string;
    timeframe?: string;
    script?: string;
    study?: string;
    side?: 'long' | 'short';
    stopTicks?: number;
    rr?: number;
  },
  source: 'AI' | 'REMOTE' = 'AI'
) {
  const { sym, bars } = await resolveActiveBars();
  const summary = bars.length >= 10 ? analyzeMgcBars(bars, sym) : latestSummary;

  switch (cmd.action) {
    case 'markup_smc': {
      if (!summary) {
        appendLog(source, 'Waiting for MGC candles before scanning SMC zones.');
        return;
      }
      const res = markupSmcOnChart(ws.chart, summary);
      updateAiCounter();
      ws.toast(`SMC Auto-Markup: +${res.added} zones`, 'info');
      appendLog(source, res.details);
      break;
    }

    case 'plot_mgc_levels': {
      if (!summary || bars.length === 0) {
        appendLog(source, 'Candles still loading for session level calculation.');
        return;
      }
      const res = markupMgcSessionLevels(ws.chart, bars, summary);
      updateAiCounter();
      ws.toast('Plotted COMEX Session & ORB Levels', 'info');
      appendLog(source, res.details);
      break;
    }

    case 'anchored_vwap': {
      if (!summary) return;
      const ok = addSessionAnchoredVwap(ws.chart, summary);
      updateAiCounter();
      if (ok) {
        ws.toast('Anchored VWAP placed at Session Open', 'info');
        appendLog(source, 'Anchored VWAP attached to today’s NY/COMEX session open.');
      }
      break;
    }

    case 'run_momentum_strategy': {
      const strat = MGC_PINE_PRESETS.find((p) => p.id === 'mgc-momentum-strategy')!;
      if (activeCustomPineHandle && typeof activeCustomPineHandle.remove === 'function') {
        try {
          activeCustomPineHandle.remove();
        } catch {
          // ignore
        }
      }
      activeCustomPineHandle = ws.chart.addIndicator(strat.script, { language: 'pine' });
      ws.toast('Running PineTS MGC Momentum Strategy', 'info');
      appendLog(source, 'Executed MGC Momentum Breakout Strategy via PineTS — Long/Short fills plotted on chart.');
      break;
    }

    case 'run_pine': {
      if (!cmd.script) return;
      pineEditor.value = cmd.script;
      await applyPineFromEditor(source);
      break;
    }

    case 'add_native': {
      const study = cmd.study ?? 'rsi';
      ws.chart.addNativeIndicator(study);
      ws.toast(`Added ${study.toUpperCase()}`, 'info');
      appendLog(source, `Added Vela native study: ${study}.`);
      break;
    }

    case 'set_market': {
      const nextSym = cmd.symbol ?? ws.chart.market.symbol ?? 'COMEX:MGC';
      const nextTf = cmd.timeframe ?? ws.chart.market.timeframe ?? '5';
      ws.chart.setMarket({ symbol: nextSym, timeframe: nextTf });
      appendLog(source, `Switched active chart to ${nextSym} (${nextTf}).`);
      setTimeout(refreshTelemetryAndReport, 500);
      break;
    }

    case 'place_position': {
      const side = cmd.side ?? 'long';
      const stopTicks = cmd.stopTicks ?? (Number(stopTicksInput.value) || 30);
      const rr = cmd.rr ?? (Number(rrRatioInput.value) || 2);
      const ok = placePositionOnChart(ws.chart, bars, side, stopTicks, rr, sym);
      updateAiCounter();
      if (ok) {
        ws.toast(`Placed ${side.toUpperCase()} Position (${stopTicks}t SL · ${rr}R)`, 'info');
        appendLog(source, `Plotted ${side.toUpperCase()} position on ${sym} with ${stopTicks} ticks stop and ${rr}R target.`);
      }
      break;
    }

    case 'clear_ai_drawings': {
      const count = clearAiDrawings(ws.chart);
      updateAiCounter();
      ws.toast(`Cleared ${count} AI drawings`, 'info');
      appendLog(source, `Cleared ${count} AI drawings from the chart.`);
      break;
    }
  }
  await refreshTelemetryAndReport();
}

// Natural Language Command Router (supports Moroccan Darija, English & French)
async function handleNaturalPrompt(rawText: string) {
  const q = rawText.trim();
  if (!q) return;
  appendLog('YOU', q);
  const lower = q.toLowerCase();

  let matched = false;

  // Clear drawings
  if (/\b(clear|clean|remove|ms7|msa7|n9i|مسح)\b/.test(lower)) {
    await executeAgentAction({ action: 'clear_ai_drawings' });
    matched = true;
  }

  // Timeframe & symbol switches
  const tfMatch = lower.match(/\b(1m|3m|5m|15m|30m|1h|4h|1d)\b/);
  let targetSym: string | undefined;
  if (/\bpaxg\b/.test(lower)) targetSym = 'BINANCE:PAXGUSDT';
  else if (/\bsil\b/.test(lower)) targetSym = 'COMEX:SIL';
  else if (/\bmnq\b/.test(lower)) targetSym = 'CME:MNQ';
  else if (/\bgc\b/.test(lower) && !/\bmgc\b/.test(lower)) targetSym = 'COMEX:GC';
  else if (/\bmgc\b/.test(lower) && tfMatch) targetSym = 'COMEX:MGC';

  if (tfMatch || targetSym) {
    const tfMap: Record<string, string> = {
      '1m': '1',
      '3m': '3',
      '5m': '5',
      '15m': '15',
      '30m': '30',
      '1h': '60',
      '4h': '240',
      '1d': '1D',
    };
    await executeAgentAction({
      action: 'set_market',
      symbol: targetSym,
      timeframe: tfMatch ? tfMap[tfMatch[1]!] : undefined,
    });
    matched = true;
  }

  // SMC: FVG / Order Block / Liquidity
  if (/(fvg|smc|order\s*block|\bob\b|liquid|bsl|ssl|سيولة|ارسم)/.test(lower)) {
    await executeAgentAction({ action: 'markup_smc' });
    matched = true;
  }

  // Session & ORB / PDH / PDL
  if (/(orb|pdh|pdl|level|session|opening\s*range|مستويات)/.test(lower)) {
    await executeAgentAction({ action: 'plot_mgc_levels' });
    matched = true;
  }

  // Anchored VWAP
  if (/\bvwap\b/.test(lower)) {
    await executeAgentAction({ action: 'anchored_vwap' });
    matched = true;
  }

  // Strategy / Backtest
  if (/(strateg|backtest|crossover|momentum|استراتيجية)/.test(lower)) {
    await executeAgentAction({ action: 'run_momentum_strategy' });
    matched = true;
  }

  // Native indicators
  for (const study of ['rsi', 'macd', 'bollinger-bands', 'supertrend', 'atr']) {
    const shortKey = study.split('-')[0]!;
    if (new RegExp(`\\b${shortKey}\\b`).test(lower)) {
      await executeAgentAction({ action: 'add_native', study });
      matched = true;
    }
  }

  // Position tool placement
  if (/\blong\b|شراء/.test(lower)) {
    await executeAgentAction({ action: 'place_position', side: 'long' });
    matched = true;
  } else if (/\bshort\b|بيع/.test(lower)) {
    await executeAgentAction({ action: 'place_position', side: 'short' });
    matched = true;
  }

  if (!matched && latestSummary) {
    appendLog(
      'AI',
      `MGC @ ${latestSummary.lastPrice.toFixed(1)} (${latestSummary.trendBias}) · ATR: ${latestSummary.atrTicks} ticks ($${latestSummary.atrUsdPerContract}/ct) · Active zones: ${latestSummary.fvgs.length} FVGs, ${latestSummary.orderBlocks.length} OBs. Try: "dir FVG w ORB", "15m", "zid RSI", "strategy", or "long".`
    );
  }
}

// PineTS Studio Setup
function initPineStudio() {
  MGC_PINE_PRESETS.forEach((p, idx) => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = `[${p.badge}] ${p.name}`;
    if (idx === 1) opt.selected = true;
    presetSelect.appendChild(opt);
  });

  const syncPreset = () => {
    const picked = MGC_PINE_PRESETS.find((p) => p.id === presetSelect.value) ?? MGC_PINE_PRESETS[0]!;
    presetDesc.textContent = picked.description;
    pineEditor.value = picked.script;
  };
  presetSelect.addEventListener('change', syncPreset);
  syncPreset();
}

async function applyPineFromEditor(sourceRole: 'AI' | 'REMOTE' = 'AI') {
  const code = pineEditor.value.trim();
  if (!code) return;
  pineStatus.textContent = 'Validating & compiling via PineTS Worker...';
  pineStatus.className = 'compiler-status mono';

  try {
    const check = await ws.chart.runScript(code);
    if (!check.ok) {
      const errMsg = String((check as any).error?.message ?? (check as any).error ?? 'Pine syntax error');
      pineStatus.textContent = `Error: ${errMsg}`;
      pineStatus.className = 'compiler-status mono is-error';
      appendLog(sourceRole, `PineTS compile error: ${errMsg}`);
      return;
    }

    const handle = ws.chart.addIndicator(code, { language: 'pine' });
    activeCustomPineHandle = handle;
    pineStatus.textContent = 'Compiled & plotted on Vela chart ✓';
    pineStatus.className = 'compiler-status mono is-ok';
    ws.toast('Pine Script® added to chart', 'info');
    appendLog(sourceRole, 'Compiled and mounted custom Pine Script® on Vela chart.');
  } catch (err: any) {
    pineStatus.textContent = `Failed: ${String(err?.message ?? err)}`;
    pineStatus.className = 'compiler-status mono is-error';
  }
}

// MGC Prop-Firm Risk Calculator ($1/tick, 0.10 tick size)
function initRiskCalculator() {
  const resContracts = document.getElementById('res-contracts')!;
  const resStopPts = document.getElementById('res-stop-pts')!;
  const resActualRisk = document.getElementById('res-actual-risk')!;
  const resTargetUsd = document.getElementById('res-target-usd')!;
  const resSurvival = document.getElementById('res-survival')!;

  const recompute = () => {
    const symKey = (ws.chart.market.symbol ?? 'COMEX:MGC').toUpperCase().split(':').pop() ?? 'MGC';
    const contract = COMEX_CONTRACTS[symKey] ?? COMEX_CONTRACTS.MGC!;
    const tickUsd = contract.tickValueUsd;
    const mintick = contract.mintick;

    const maxRiskUsd = Math.max(10, Number(riskUsdInput.value) || 150);
    const stopTicks = Math.max(1, Number(stopTicksInput.value) || 30);
    const rr = Math.max(0.25, Number(rrRatioInput.value) || 2);
    const dailyDd = Math.max(50, Number(dailyDdInput.value) || 1000);

    const riskPerContract = stopTicks * tickUsd;
    const contracts = Math.max(1, Math.floor(maxRiskUsd / riskPerContract));
    const actualRisk = contracts * riskPerContract;
    const targetUsd = actualRisk * rr;
    const stopPts = stopTicks * mintick;
    const survival = actualRisk > 0 ? dailyDd / actualRisk : 0;

    resContracts.textContent = `${contracts} ${contract.ticker}`;
    resStopPts.textContent = `${stopPts.toFixed(2)} pts (${stopTicks} ticks)`;
    resActualRisk.textContent = `-$${actualRisk.toFixed(2)}`;
    resTargetUsd.textContent = `+$${targetUsd.toFixed(2)} (${rr.toFixed(1)}R)`;
    resSurvival.textContent = `${survival.toFixed(1)} consecutive losses`;
  };

  [riskUsdInput, stopTicksInput, rrRatioInput, dailyDdInput].forEach((el) =>
    el.addEventListener('input', recompute)
  );
  recompute();
  return recompute;
}

// Connect SSE Bridge to Antigravity AI Agent
function connectAgentSseBridge() {
  const dot = document.getElementById('bridge-dot')!;
  const label = document.getElementById('bridge-label')!;
  const es = new EventSource('/api/agent/events');

  es.onopen = () => {
    dot.classList.remove('is-offline');
    label.textContent = 'AI Agent Live';
  };

  es.onmessage = async (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'command' && msg.payload) {
        if (msg.payload.prompt) {
          await handleNaturalPrompt(String(msg.payload.prompt));
        } else {
          await executeAgentAction(msg.payload, 'REMOTE');
        }
      }
    } catch {
      // ignore malformed packet
    }
  };

  es.onerror = () => {
    dot.classList.add('is-offline');
    label.textContent = 'Reconnecting...';
  };
}

// Wire UI Controls
function wireUiEvents(recomputeRisk: () => void) {
  // Tabs
  const tabs = document.querySelectorAll<HTMLButtonElement>('.drawer-tab');
  tabs.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab!;
      tabs.forEach((t) => {
        const active = t === btn;
        t.classList.toggle('is-active', active);
        t.setAttribute('aria-selected', String(active));
      });
      ['agent', 'pine', 'risk'].forEach((id) => {
        const panel = document.getElementById(`tab-panel-${id}`)!;
        const show = id === target;
        panel.classList.toggle('is-active', show);
        panel.hidden = !show;
      });
      recomputeRisk();
    });
  });

  // Panel collapse toggle
  const drawer = document.getElementById('agent-drawer')!;
  const toggleBtn = document.getElementById('btn-toggle-panel')!;
  toggleBtn.addEventListener('click', () => {
    const collapsed = drawer.classList.toggle('is-collapsed');
    toggleBtn.setAttribute('aria-expanded', String(!collapsed));
    setTimeout(() => ws.chart.resize(), 40);
  });

  // Quick market chips
  document.querySelectorAll<HTMLButtonElement>('.sym-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const sym = chip.dataset.symbol!;
      ws.chart.setMarket({ symbol: sym, timeframe: ws.chart.market.timeframe ?? '5' });
      recomputeRisk();
      setTimeout(refreshTelemetryAndReport, 400);
    });
  });

  // 1-Click AI Buttons
  document.getElementById('btn-markup-smc')!.addEventListener('click', () =>
    executeAgentAction({ action: 'markup_smc' })
  );
  document.getElementById('btn-markup-levels')!.addEventListener('click', () =>
    executeAgentAction({ action: 'plot_mgc_levels' })
  );
  document.getElementById('btn-anchored-vwap')!.addEventListener('click', () =>
    executeAgentAction({ action: 'anchored_vwap' })
  );
  document.getElementById('btn-run-orb-strategy')!.addEventListener('click', () =>
    executeAgentAction({ action: 'run_momentum_strategy' })
  );
  document.getElementById('btn-clear-ai')!.addEventListener('click', () =>
    executeAgentAction({ action: 'clear_ai_drawings' })
  );
  document.getElementById('btn-multi-grid')!.addEventListener('click', () => {
    isSplitLayout = !isSplitLayout;
    ws.setLayout(isSplitLayout ? '2h' : '1');
    appendLog('AI', isSplitLayout ? 'Opened 2-chart split: COMEX:MGC + BINANCE:PAXGUSDT.' : 'Returned to single MGC chart.');
  });

  // Prompt Form
  promptForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const val = promptInput.value;
    promptInput.value = '';
    await handleNaturalPrompt(val);
  });

  // PineTS Studio Button
  document.getElementById('btn-apply-pine')!.addEventListener('click', () => applyPineFromEditor('AI'));

  // Position plot buttons
  document.getElementById('btn-draw-long')!.addEventListener('click', () =>
    executeAgentAction({ action: 'place_position', side: 'long' })
  );
  document.getElementById('btn-draw-short')!.addEventListener('click', () =>
    executeAgentAction({ action: 'place_position', side: 'short' })
  );
}

async function boot() {
  initPineStudio();
  const recomputeRisk = initRiskCalculator();
  wireUiEvents(recomputeRisk);
  connectAgentSseBridge();

  appendLog(
    'AI',
    'Mer7ba! Vela WebGL2 + PineTS connected to live COMEX:MGC data & Antigravity AI Bridge. Click "Auto-Markup SMC" or type a command below.'
  );

  onBarsUpdated(() => {
    refreshTelemetryAndReport();
  });

  await ws.chart.ready();
  ws.chart.on('market:changed', () => {
    recomputeRisk();
    refreshTelemetryAndReport();
  });

  await refreshTelemetryAndReport();
  // Auto-plot initial COMEX Session & ORB levels once MGC candles arrive
  if (latestSummary) {
    await executeAgentAction({ action: 'plot_mgc_levels' });
  }
}

boot();
