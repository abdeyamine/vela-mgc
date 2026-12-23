export interface PinePreset {
  id: string;
  name: string;
  badge: 'Indicator' | 'Strategy' | 'Oscillator';
  description: string;
  enabledByDefault?: boolean;
  script: string;
}

export const MGC_PINE_PRESETS: PinePreset[] = [
  {
    id: 'mgc-ema-atr',
    name: 'MGC EMA Ribbon + ATR Bands',
    badge: 'Indicator',
    description: 'EMA 9/21/50 trend structure with ±1.5 ATR dynamic scalping target & stop bands for Micro Gold.',
    enabledByDefault: true,
    script: `//@version=5
indicator("MGC EMA Ribbon & ATR Targets", overlay=true)
fastLen = input.int(9, "Fast EMA")
slowLen = input.int(21, "Slow EMA")
trendLen = input.int(50, "Trend EMA")
atrMult = input.float(1.5, "ATR Multiplier")

fast = ta.ema(close, fastLen)
slow = ta.ema(close, slowLen)
trend = ta.ema(close, trendLen)
atrVal = ta.atr(14)

plot(fast, "EMA 9", color=color.orange, linewidth=2)
plot(slow, "EMA 21", color=color.teal, linewidth=2)
plot(trend, "EMA 50", color=color.silver, linewidth=1)
plot(slow + atrVal * atrMult, "+ATR Target", color=color.green, linewidth=1)
plot(slow - atrVal * atrMult, "-ATR Stop", color=color.red, linewidth=1)`,
  },
  {
    id: 'mgc-momentum-strategy',
    name: 'MGC Momentum Breakout Strategy',
    badge: 'Strategy',
    description: 'PineTS backtestable strategy: EMA 9/21 crossover filtered by RSI > 52 / < 48 — paints live Entry/Exit fills on Vela.',
    script: `//@version=5
strategy("MGC Momentum Strategy", overlay=true, initial_capital=50000)
fast = ta.ema(close, 9)
slow = ta.ema(close, 21)
rsiVal = ta.rsi(close, 14)

longSignal = ta.crossover(fast, slow) and rsiVal > 52
shortSignal = ta.crossunder(fast, slow) and rsiVal < 48

if longSignal
    strategy.entry("MGC Long", strategy.long)
if shortSignal
    strategy.entry("MGC Short", strategy.short)

plot(fast, "Fast EMA 9", color=color.yellow, linewidth=2)
plot(slow, "Slow EMA 21", color=color.aqua, linewidth=2)`,
  },
  {
    id: 'mgc-rolling-vwap',
    name: 'MGC Rolling Institutional VWAP',
    badge: 'Indicator',
    description: 'Volume-weighted mean price with ±2σ standard deviation reversion bands.',
    script: `//@version=5
indicator("MGC Rolling VWAP Bands", overlay=true)
len = input.int(48, "Rolling Window")
mult = input.float(2.0, "StdDev Multiplier")

pv = hlc3 * volume
vwapVal = ta.sma(pv, len) / math.max(ta.sma(volume, len), 1)
dev = ta.stdev(hlc3, len) * mult

plot(vwapVal, "Rolling VWAP", color=color.yellow, linewidth=2)
plot(vwapVal + dev, "Upper +2SD", color=color.red, linewidth=1)
plot(vwapVal - dev, "Lower -2SD", color=color.green, linewidth=1)`,
  },
  {
    id: 'mgc-rsi-momentum',
    name: 'MGC RSI Momentum Pane',
    badge: 'Oscillator',
    description: 'Sub-pane RSI(14) with 14-period signal average for COMEX session exhaustion.',
    script: `//@version=5
indicator("MGC RSI + Signal", overlay=false)
len = input.int(14, "RSI Length")
r = ta.rsi(close, len)
sig = ta.ema(r, 9)

plot(r, "RSI 14", color=color.orange, linewidth=2)
plot(sig, "Signal 9", color=color.teal, linewidth=1)
hline(70, "Overbought", color=color.red)
hline(50, "Equilibrium", color=color.gray)
hline(30, "Oversold", color=color.green)`,
  },
];
