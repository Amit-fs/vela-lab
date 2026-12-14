# Vela Lab (Vela Backtester)

> Unofficial; not affiliated with LuxAlgo. Research tool — not financial advice.

## Install (for anyone)
```bash
curl -fsSL https://github.com/Amit-fs/vela-lab/releases/latest/download/install.sh | bash        # macOS / Linux
npm install -g https://github.com/Amit-fs/vela-lab/releases/latest/download/vela-lab.tgz   # any OS (Windows too), then: vela-lab
```
Setup connects **Claude Code / Claude Desktop** (MCP server `vela-lab`) and **LuxAlgo Vela** (vela.luxalgo.com, opened in a separate Chrome profile with a local debugging port; sign in once). Then you set a market and goals, and the **Backtest loop** starts in the background. The local UI is at http://127.0.0.1:5199. To skip signing in, quit your browser and run `vela-lab vela --import dia` (or `chrome`, `brave`…; add `--profile "Profile 1"` for another profile): it copies that profile into the Vela Lab one. Needs Node 18+, a Chromium browser (Chrome, Dia, Brave, Edge, Arc; or set `VELA_BROWSER=/path/to/browser`) and the Binance public API.

### Backtest loop
1. **Invent:** a local genetic search composes brand-new strategies from more than 40 indicator conditions: entry AND-rules, exit OR-rules, and ATR stop/target/time exits. Evolution only sees the in-sample 70%. The out-of-sample 30%, walk-forward, Monte Carlo and parameter stability are pass/fail gates.
2. **Test in Vela:** the best new idea is sent to **Vela Quant's `/loop`** in your browser, with your goals written into Vela's plan (in-sample/out-of-sample net profit, PF, drawdown, trades and PBO). Vela backtests and iterates on it.
3. **Stop:** when Vela reports a strategy that meets every goal, the loop adds it to your Vela chart and stops. Otherwise the next round starts with a new idea, up to *max rounds*. Each round uses Quant usage (one 30-minute loop).

| CLI | |
|---|---|
| `vela-lab` | first run = setup, then start |
| `vela-lab start / stop / restart / status / open` | control loop + UI |
| `vela-lab vela` | open / sign in to vela.luxalgo.com |
| `vela-lab loop SOLUSDT.P 240` | run the loop on another market |
| `vela-lab logs -f` | live loop log |
| `vela-lab claude [--desktop]` | (re)connect Claude |
| `vela-lab search` · `vela-lab tv` | legacy parameter search · optional TradingView link |

Claude tools: `vela_loop` (start/status/stop), `vela_status`, `vela_leaderboard`, `vela_strategies`, `vela_backtest`, `vela_search_control`, `tradingview_show`. Data lives in `~/.vela-lab`.

## Development

Custom backtesting on top of the open-source [Vela](https://github.com/LuxAlgo/Vela) chart core (Apache-2.0).
Strategies are TypeScript/JavaScript — no Pine/PineTS (AGPL) dependency.

| Command | What |
|---|---|
| `npm run dev` | App at http://127.0.0.1:5199 (chart + Strategy Tester) |
| `npm run loop -- --tfs 60 --target 1` | Local-only Backtest loop (new strategies until one passes) |
| `npm run search` | Legacy parameter search over built-ins → `public/leaderboard.json` |
| `npm run backtest -- donchian XRPUSDT 240 5000 entryLen=100` | CLI backtest |
| `npm test` | Broker/indicator/metrics tests |

## Layout
- `src/bt/genome.ts` + `loop.ts` — strategy generator + Backtest loop engine. `cli/vela.ts` — Vela Quant `/loop` driver (CDP). `scripts/velaloop.ts` — loop daemon.
- `src/bt/` — pure engine: `backtest.ts` (broker emulator), `metrics.ts`, `ta.ts`, `optimize.ts` (grid/random, walk-forward, stability), `montecarlo.ts`, `csv.ts`, `data.ts`, `compile.ts` (user JS), `strategies/`.
- `src/vela/engine.ts` — Vela `ScriptingEngine` (`language: 'bt'`): params → inputs, settings → props, fills → trade markers, StrategyState/trades via `getContext`.
- `src/app/` — UI: Overview, Performance Summary, List of Trades, Optimizer (+heatmap), Walk-Forward, Monte Carlo, Code editor, Auto-Search Leaderboard, CSV export, CSV data import.
- `scripts/search.ts` — explores strategies × params × risk overlays across 10 coins × 1h/4h/1D, 70/30 IS/OOS, then audits leaders (walk-forward, Monte Carlo, parameter stability).

## Fill model
TradingView-compatible by default (next-bar-open market fills, O→H→L→C / O→L→H→C intrabar path, gap fills at open).
`conservativeFills` = adverse extreme first + trailing stops only ratchet on closed bars (the search uses it).

Keep the Vela attribution mark visible (NOTICE requirement).
