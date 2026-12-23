# Vela MGC · Gold Futures & AI Agent Terminal

Open-source trading terminal built on **[Vela™](https://github.com/LuxAlgo/Vela)** (`@luxalgo/vela` WebGL2) and **[PineTS](https://github.com/LuxAlgo/Vela-pinets)** (`@luxalgo/vela-pinets`) for **COMEX Micro Gold Futures (`MGC`)**, **Full Gold (`GC`)**, and **24/7 Physical Gold (`PAXGUSDT`)**.

## Features

- **Live COMEX `MGC` / `GC` Data Feed**: Real-time multi-timeframe (`1m`, `5m`, `15m`, `1h`, `4h`, `1D`) candlesticks in `America/New_York` (ET) timezone with `0.10` tick precision (`$1.00/tick`, `$10/pt`).
- **One-Click AI Chart Automation**:
  - **Auto-Markup SMC**: Automatically detects and draws unmitigated **Fair Value Gaps (`fairvaluegap`)**, **Order Blocks (`orderblock`)**, and **BSL/SSL Liquidity pools (`liquidity`)**.
  - **COMEX Session & ORB**: Plots **PDH / PDL** and the **08:20 ET COMEX Opening Range Box** with 50% Equilibrium midline.
  - **Session Anchored VWAP** & **2-Chart Split (`MGC` + `PAXGUSDT`)**.
- **PineTS v5/v6 Studio**: Run and edit Pine Script® indicators and backtestable `strategy()` scripts (with on-chart Long/Short trade fills) inside a dedicated Web Worker.
- **MGC Prop-Firm Contract Sizer**: Computes exact `MGC` contract count from Dollar Risk, Stop Ticks (`$1/tick`), and Daily Loss Limit, and plots interactive Long/Short `position` R:R boxes directly on the chart.
- **Darija / English AI Command Console + Local SSE Agent Bridge** (`/api/agent/state`, `/api/agent/command`).

## Run Locally on Your Computer

Make sure **[Node.js](https://nodejs.org/) (v20+)** is installed, then run:

```bash
git clone https://github.com/abdeyamine/vela-mgc.git
cd vela-mgc
npm install
npm run dev
```

Then open **http://localhost:5190** in your browser.

## Attribution & License

Charts powered by [Vela™ by LuxAlgo](https://github.com/LuxAlgo/Vela) (Apache-2.0) and [Vela PineTS](https://github.com/LuxAlgo/Vela-pinets) (AGPL-3.0).
