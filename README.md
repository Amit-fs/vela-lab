# Vela Lab (Vela Backtester)

> Unofficial; not affiliated with LuxAlgo. Research tool — not financial advice.

## Install (for anyone)
```bash
curl -fsSL https://github.com/Amit-fs/vela-lab/releases/latest/download/install.sh | bash        # macOS / Linux
npm install -g https://github.com/Amit-fs/vela-lab/releases/latest/download/vela-lab.tgz   # any OS (Windows too), then: vela-lab
```
Setup asks to connect **Claude Code / Claude Desktop** (MCP server `vela-lab`) and **TradingView Desktop** (restarted with a local debugging port), picks symbols, then starts the search in the background and prints the local UI link (http://127.0.0.1:5199). Needs Node 18+ and access to the Binance public API.

| CLI | |
|---|---|
| `vela-lab` | first run = setup, then start |
| `vela-lab start / stop / restart / status / open` | control search + UI |
| `vela-lab logs -f` | live search log |
| `vela-lab tv` · `vela-lab tv XRPUSDT 60` | connect TradingView / show a market |
| `vela-lab claude [--desktop]` | (re)connect Claude |

Claude tools: `vela_status`, `vela_leaderboard`, `vela_strategies`, `vela_backtest`, `vela_search_control`, `tradingview_show`. Data lives in `~/.vela-lab`.

## Development

Custom backtesting on top of the open-source [Vela](https://github.com/LuxAlgo/Vela) chart core (Apache-2.0).
Strategies are TypeScript/JavaScript — no Pine/PineTS (AGPL) dependency.

| Command | What |
|---|---|
| `npm run dev` | App at http://127.0.0.1:5199 (chart + Strategy Tester) |
| `npm run search` | Continuous strategy discovery daemon → `public/leaderboard.json` |
| `npm run backtest -- donchian XRPUSDT 240 5000 entryLen=100` | CLI backtest |
| `npm test` | Broker/indicator/metrics tests |

## Layout
- `src/bt/` — pure engine: `backtest.ts` (broker emulator), `metrics.ts`, `ta.ts`, `optimize.ts` (grid/random, walk-forward, stability), `montecarlo.ts`, `csv.ts`, `data.ts`, `compile.ts` (user JS), `strategies/`.
- `src/vela/engine.ts` — Vela `ScriptingEngine` (`language: 'bt'`): params → inputs, settings → props, fills → trade markers, StrategyState/trades via `getContext`.
- `src/app/` — UI: Overview, Performance Summary, List of Trades, Optimizer (+heatmap), Walk-Forward, Monte Carlo, Code editor, Auto-Search Leaderboard, CSV export, CSV data import.
- `scripts/search.ts` — explores strategies × params × risk overlays across 10 coins × 1h/4h/1D, 70/30 IS/OOS, then audits leaders (walk-forward, Monte Carlo, parameter stability).

## Fill model
TradingView-compatible by default (next-bar-open market fills, O→H→L→C / O→L→H→C intrabar path, gap fills at open).
`conservativeFills` = adverse extreme first + trailing stops only ratchet on closed bars (the search uses it).

Keep the Vela attribution mark visible (NOTICE requirement).
