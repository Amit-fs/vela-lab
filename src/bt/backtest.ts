// The broker emulator + bar loop. TradingView-compatible fill model:
//  - orders are issued at a bar's close; market orders fill at the NEXT bar's open
//    (or at this close with `processOrdersOnClose`);
//  - stop/limit orders are checked against the next bars along an assumed intrabar path:
//    open → high → low → close when the open is nearer the high, else open → low → high → close;
//  - a gap through a stop/limit fills at the open; stops and market orders pay slippage.

import type { BacktestResult, BacktestSettings, Bar, Columns, Fill, Params, PlotOutput, Side, Trade } from './types';
import { DEFAULT_SETTINGS, mergeSettings } from './types';
import { defaultParams, TaCache } from './strategy';
import type { EntryOpts, ExitOpts, PlotOpts, PositionView, StrategyContext, StrategyDef } from './strategy';
import { computeMetrics } from './metrics';

export function toColumns(bars: ArrayLike<Bar>): Columns {
    const n = bars.length;
    const c: Columns = {
        time: new Float64Array(n),
        open: new Float64Array(n),
        high: new Float64Array(n),
        low: new Float64Array(n),
        close: new Float64Array(n),
        volume: new Float64Array(n),
        length: n,
    };
    for (let i = 0; i < n; i++) {
        const b = bars[i];
        c.time[i] = b.time;
        c.open[i] = b.open;
        c.high[i] = b.high;
        c.low[i] = b.low;
        c.close[i] = b.close;
        c.volume[i] = b.volume ?? 0;
    }
    return c;
}

interface OpenTrade {
    id: string;
    entryId: string;
    side: Side;
    qty: number;
    entryPrice: number;
    entryTime: number;
    entryBar: number;
    entryComm: number; // commission still attributed to the remaining qty
    entryComment?: string;
    best: number; // most favourable price seen since entry
    maxDD: number;
    maxRU: number;
    doneExits: Set<string>;
}

interface PendingEntry {
    id: string;
    side: Side;
    qty?: number;
    limit?: number;
    stop?: number;
    comment?: string;
}

interface ExitOrder {
    id: string;
    from?: string;
    opts: ExitOpts;
    matched: boolean;
}

type MarketOrder = { kind: 'entry'; id: string; side: Side; qty?: number; comment?: string } | { kind: 'close'; entryId?: string; comment?: string; id: string };

interface Candidate {
    pos: number; // position along the current segment, 0..1 (0 = gap at segment start)
    price: number; // fill price before slippage
    trigger: number; // where the price path stands after the fill
    run: () => void;
}

const sign = (s: Side): number => (s === 'long' ? 1 : -1);

export interface RunOptions {
    /** Bar magnifier: lower-timeframe bars inside chart bar `i` (time-ordered), for realistic fills. */
    intrabar?: (i: number) => ArrayLike<Bar> | undefined;
    params?: Params;
    settings?: Partial<BacktestSettings>;
    /** Skip plots / fills / curves — for optimisation loops. */
    lean?: boolean;
}

export function runBacktest(def: StrategyDef, input: ArrayLike<Bar> | Columns, opts: RunOptions = {}): BacktestResult {
    const d: Columns = 'length' in input && input instanceof Object && 'close' in input && (input as Columns).close instanceof Float64Array ? (input as Columns) : toColumns(input as ArrayLike<Bar>);
    const settings = mergeSettings(mergeSettings(DEFAULT_SETTINGS, def.settings), opts.settings);
    const params: Params = { ...defaultParams(def), ...(opts.params ?? {}) };
    const n = d.length;
    const lean = !!opts.lean;
    const tick = settings.mintick > 0 ? settings.mintick : 0.01;
    const slip = settings.slippageTicks * tick;
    const verify = settings.limitVerifyTicks * tick;

    let startBar = 0;
    let endBar = n - 1;
    if (settings.dateFrom != null) while (startBar < n && d.time[startBar] < settings.dateFrom) startBar++;
    if (settings.dateTo != null) while (endBar >= 0 && d.time[endBar] > settings.dateTo) endBar--;

    const equity = new Float64Array(n).fill(NaN);
    const equityWorst = new Float64Array(n).fill(NaN);
    const position = new Float64Array(n);
    const buyHold = new Float64Array(n).fill(NaN);
    const trades: Trade[] = [];
    const fills: Fill[] = [];
    const warnings: string[] = [];
    const plots = new Map<string, PlotOutput>();

    let open: OpenTrade[] = [];
    let pendingEntries: PendingEntry[] = [];
    let exitOrders: ExitOrder[] = [];
    let market: MarketOrder[] = [];
    let realized = 0;
    let commissionPaid = 0;
    let tradeSeq = 0;
    let maxContracts = 0;
    let halted: string | undefined;
    let bar = 0; // bar being processed

    const commissionFor = (qty: number, price: number): number => {
        const c = settings.commission;
        if (c.type === 'percent') return (qty * price * c.value) / 100;
        if (c.type === 'per_contract') return qty * c.value;
        return c.value;
    };
    const positionSize = (): number => open.reduce((s, t) => s + sign(t.side) * t.qty, 0);
    const openPnlAt = (price: number): number => open.reduce((s, t) => s + (price - t.entryPrice) * t.qty * sign(t.side) - t.entryComm, 0);
    const equityAt = (price: number): number => settings.initialCapital + realized + openPnlAt(price);

    const sizeFor = (price: number, explicit?: number): number => {
        if (explicit != null && explicit > 0) return explicit;
        const s = settings.orderSize;
        if (s.type === 'fixed') return s.value;
        if (s.type === 'cash') return s.value / price;
        const eq = equityAt(price);
        return eq > 0 ? (eq * s.value) / 100 / price : 0;
    };

    const record = (f: Omit<Fill, 'time' | 'bar'>): void => {
        if (!lean) fills.push({ ...f, time: d.time[bar], bar });
    };

    /** Close `qty` of trade `t` at `price`. */
    const closePart = (t: OpenTrade, qty: number, price: number, exitId: string, comment?: string): void => {
        qty = Math.min(qty, t.qty);
        if (qty <= 0) return;
        const frac = qty / t.qty;
        const entryComm = t.entryComm * frac;
        const exitComm = commissionFor(qty, price);
        commissionPaid += exitComm;
        const gross = (price - t.entryPrice) * qty * sign(t.side);
        const pnl = gross - entryComm - exitComm;
        realized += pnl;
        const notional = t.entryPrice * qty;
        trades.push({
            id: t.id,
            entryId: t.entryId,
            side: t.side,
            qty,
            entryTime: t.entryTime,
            entryBar: t.entryBar,
            entryPrice: t.entryPrice,
            entryComment: t.entryComment,
            exitId,
            exitTime: d.time[bar],
            exitBar: bar,
            exitPrice: price,
            exitComment: comment,
            open: false,
            pnl,
            pnlPct: notional > 0 ? (pnl / notional) * 100 : 0,
            commission: entryComm + exitComm,
            maxDrawdown: t.maxDD * frac,
            maxRunup: t.maxRU * frac,
            bars: bar - t.entryBar,
            cumPnl: realized,
        });
        record({ price, qty, side: t.side === 'long' ? 'sell' : 'buy', kind: 'exit', orderId: exitId, tradeId: t.id, comment });
        t.qty -= qty;
        t.entryComm -= entryComm;
        if (t.qty <= 1e-12) open = open.filter((o) => o !== t);
    };

    const closeTrades = (filter: (t: OpenTrade) => boolean, price: number, exitId: string, comment?: string): void => {
        for (const t of open.filter(filter)) closePart(t, t.qty, price, exitId, comment);
    };

    const sideAllowed = (s: Side): boolean => settings.direction === 'both' || settings.direction === s;

    /** Execute an entry fill at `price` (slippage already applied). */
    const fillEntry = (id: string, side: Side, price: number, qtyOpt?: number, comment?: string): void => {
        const pos = positionSize();
        if (pos !== 0 && Math.sign(pos) !== sign(side)) {
            // Reversal: flatten first. A disallowed side only flattens.
            closeTrades(() => true, price, id, comment ?? id);
        }
        if (!sideAllowed(side)) return;
        const sameSide = open.filter((t) => t.side === side).length;
        if (sameSide >= Math.max(1, settings.pyramiding)) return;
        const qty = sizeFor(price, qtyOpt);
        if (!(qty > 0) || !Number.isFinite(qty)) return;
        const comm = commissionFor(qty, price);
        commissionPaid += comm;
        const t: OpenTrade = {
            id: `T${++tradeSeq}`,
            entryId: id,
            side,
            qty,
            entryPrice: price,
            entryTime: d.time[bar],
            entryBar: bar,
            entryComm: comm,
            entryComment: comment,
            best: price,
            maxDD: 0,
            maxRU: 0,
            doneExits: new Set(),
        };
        open.push(t);
        record({ price, qty, side: side === 'long' ? 'buy' : 'sell', kind: 'entry', orderId: id, tradeId: t.id, comment });
        maxContracts = Math.max(maxContracts, Math.abs(positionSize()));
    };

    const execMarket = (price: number): void => {
        const q = market;
        market = [];
        for (const o of q) {
            if (o.kind === 'close') {
                const px = (dir: Side) => price - sign(dir) * slip; // closing a long sells
                for (const t of open.filter((t) => o.entryId == null || t.entryId === o.entryId)) closePart(t, t.qty, px(t.side), o.id, o.comment);
            } else {
                fillEntry(o.id, o.side, price + sign(o.side) * slip, o.qty, o.comment);
            }
        }
    };

    // ── per-trade exit levels ───────────────────────────────────────────────
    interface Level {
        stop?: number;
        limit?: number;
        trailing?: boolean;
    }
    const exitLevels = (t: OpenTrade, o: ExitOpts): Level => {
        const s = sign(t.side);
        const stops: number[] = [];
        const limits: number[] = [];
        if (o.stop != null && Number.isFinite(o.stop)) stops.push(o.stop);
        if (o.loss != null) stops.push(t.entryPrice - s * o.loss * tick);
        if (o.lossPct != null && o.lossPct > 0) stops.push(t.entryPrice * (1 - (s * o.lossPct) / 100));
        let trailing = false;
        if (o.trailOffsetPct != null && o.trailOffsetPct > 0) {
            const act = o.trailActivationPct ?? 0;
            const activated = s * (t.best - t.entryPrice) >= (t.entryPrice * act) / 100;
            if (activated) {
                stops.push(t.best * (1 - (s * o.trailOffsetPct) / 100));
                trailing = true;
            }
        }
        if (o.limit != null && Number.isFinite(o.limit)) limits.push(o.limit);
        if (o.profit != null) limits.push(t.entryPrice + s * o.profit * tick);
        if (o.profitPct != null && o.profitPct > 0) limits.push(t.entryPrice * (1 + (s * o.profitPct) / 100));
        const lv: Level = { trailing };
        // Tightest stop and nearest target win.
        if (stops.length) lv.stop = s > 0 ? Math.max(...stops) : Math.min(...stops);
        if (limits.length) lv.limit = s > 0 ? Math.min(...limits) : Math.max(...limits);
        return lv;
    };

    const riskOrder: ExitOrder | null =
        settings.risk.stopLossPct || settings.risk.takeProfitPct || settings.risk.trailingStopPct
            ? {
                  id: 'Risk',
                  matched: true,
                  opts: {
                      lossPct: settings.risk.stopLossPct || undefined,
                      profitPct: settings.risk.takeProfitPct || undefined,
                      trailOffsetPct: settings.risk.trailingStopPct || undefined,
                  },
              }
            : null;

    /** Collect every order that triggers between path points a → b. */
    const candidates = (a: number, b: number, atOpen: boolean): Candidate[] => {
        const out: Candidate[] = [];
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        const span = b - a;
        const posOf = (lvl: number): number => (span === 0 ? 0 : Math.abs(lvl - a) / Math.abs(span));
        // Stop that fires when price rises to `lvl` (buy stop) — gap rule at segment start.
        const upStop = (lvl: number): Candidate | null => {
            if (a >= lvl && atOpen) return { pos: 0, price: a, trigger: a, run: () => {} };
            if (a < lvl && hi >= lvl) return { pos: posOf(lvl), price: lvl, trigger: lvl, run: () => {} };
            return null;
        };
        const downStop = (lvl: number): Candidate | null => {
            if (a <= lvl && atOpen) return { pos: 0, price: a, trigger: a, run: () => {} };
            if (a > lvl && lo <= lvl) return { pos: posOf(lvl), price: lvl, trigger: lvl, run: () => {} };
            return null;
        };
        const downLimit = (lvl: number): Candidate | null => {
            // buy limit: fills when price falls to lvl (minus verification)
            const need = lvl - verify;
            if (a <= need && atOpen) return { pos: 0, price: a, trigger: a, run: () => {} };
            if (a > need && lo <= need) return { pos: posOf(need), price: lvl, trigger: need, run: () => {} };
            return null;
        };
        const upLimit = (lvl: number): Candidate | null => {
            const need = lvl + verify;
            if (a >= need && atOpen) return { pos: 0, price: a, trigger: a, run: () => {} };
            if (a < need && hi >= need) return { pos: posOf(need), price: lvl, trigger: need, run: () => {} };
            return null;
        };

        // Pending stop/limit entries.
        for (const e of pendingEntries) {
            let c: Candidate | null = null;
            if (e.stop != null) c = e.side === 'long' ? upStop(e.stop) : downStop(e.stop);
            else if (e.limit != null) c = e.side === 'long' ? downLimit(e.limit) : upLimit(e.limit);
            if (!c) continue;
            const isStop = e.stop != null;
            const fill = c.price + (isStop ? sign(e.side) * slip : 0);
            c.run = () => {
                pendingEntries = pendingEntries.filter((x) => x !== e);
                fillEntry(e.id, e.side, fill, e.qty, e.comment);
            };
            out.push(c);
        }

        // Exit brackets per open trade.
        const orders = riskOrder ? [...exitOrders, riskOrder] : exitOrders;
        for (const t of open) {
            for (const o of orders) {
                if (o.from != null && o.from !== t.entryId) continue;
                if (t.doneExits.has(o.id)) continue;
                const lv = exitLevels(t, o.opts);
                const pct = o.opts.qtyPercent ?? 100;
                const mk = (c: Candidate | null, isStop: boolean, label: string): void => {
                    if (!c) return;
                    const px = c.price - (isStop ? sign(t.side) * slip : 0);
                    c.run = () => {
                        if (!open.includes(t)) return;
                        t.doneExits.add(o.id);
                        closePart(t, (t.qty * pct) / 100 + (pct >= 100 ? 1e-9 : 0), px, o.id, o.opts.comment ?? label);
                    };
                    out.push(c);
                };
                if (lv.stop != null) mk(t.side === 'long' ? downStop(lv.stop) : upStop(lv.stop), true, o.id === 'Risk' ? (lv.trailing ? 'Trail' : 'SL') : o.id);
                if (lv.limit != null) mk(t.side === 'long' ? upLimit(lv.limit) : downLimit(lv.limit), false, o.id === 'Risk' ? 'TP' : o.id);
            }
        }
        return out;
    };

    const updateBest = (price: number): void => {
        for (const t of open) {
            if (t.side === 'long' ? price > t.best : price < t.best) t.best = price;
        }
    };

    /** Walk the intrabar path of bar `i`, filling stop/limit orders in the order they trigger.
     *  With `opts.intrabar` (bar magnifier) the path is built from real lower-timeframe bars. */
    const walkBar = (i: number): void => {
        const subs = opts.intrabar?.(i);
        const useSubs = !!subs && subs.length > 0;
        const src: ArrayLike<{ open: number; high: number; low: number; close: number }> = useSubs ? subs! : [{ open: d.open[i], high: d.high[i], low: d.low[i], close: d.close[i] }];
        // Points: each sub-bar contributes its open (a gap point) then its OHLC path.
        const pts: number[] = [];
        const gap: boolean[] = [];
        for (let s = 0; s < src.length; s++) {
            const { open: o, high: h, low: l, close: c } = src[s];
            let upFirst = Math.abs(o - h) < Math.abs(o - l);
            if (settings.conservativeFills) {
                const pos = positionSize();
                if (pos > 0) upFirst = false;
                else if (pos < 0) upFirst = true;
            }
            pts.push(o, upFirst ? h : l, upFirst ? l : h, c);
            gap.push(true, false, false, false);
        }
        // Without a magnifier, conservative mode only ratchets trailing stops on the closed bar.
        const liveBest = useSubs || !settings.conservativeFills;
        let prev = pts[0];
        for (let k = 0; k < pts.length; k++) {
            const atOpen = gap[k];
            let a = atOpen ? pts[k] : prev;
            const b = pts[k];
            for (let guard = 0; guard < 50; guard++) {
                if (!pendingEntries.length && !open.length) break;
                const cs = candidates(a, atOpen ? a : b, atOpen);
                if (!cs.length) break;
                cs.sort((x, y) => x.pos - y.pos);
                const first = cs[0];
                first.run();
                if (!atOpen) a = first.trigger;
            }
            if (liveBest) updateBest(b);
            prev = b;
        }
        if (!liveBest) {
            updateBest(d.high[i]);
            updateBest(d.low[i]);
        }
    };

    // ── strategy context ────────────────────────────────────────────────────
    const taCache = new TaCache(d);
    const state: Record<string, unknown> = {};
    const posView: PositionView = { size: 0, avgPrice: 0, side: null, openTrades: 0, barsInTrade: -1, openPnl: 0 };
    let acceptOrders = false;

    const ctx: StrategyContext = {
        i: 0,
        d,
        p: params,
        settings,
        position: posView,
        equity: settings.initialCapital,
        ta: taCache,
        state,
        entry(id: string, side: Side, o: EntryOpts = {}) {
            if (!acceptOrders) return;
            pendingEntries = pendingEntries.filter((e) => e.id !== id);
            market = market.filter((m) => !(m.kind === 'entry' && m.id === id));
            if (o.limit != null || o.stop != null) pendingEntries.push({ id, side, qty: o.qty, limit: o.limit, stop: o.stop, comment: o.comment });
            else market.push({ kind: 'entry', id, side, qty: o.qty, comment: o.comment });
        },
        exit(id: string, from?: string, o: ExitOpts = {}) {
            if (!acceptOrders) return;
            const prev = exitOrders.find((x) => x.id === id && x.from === from);
            if (prev) prev.opts = o;
            else exitOrders.push({ id, from, opts: o, matched: false });
        },
        close(entryId: string, comment?: string) {
            if (!acceptOrders) return;
            if (open.some((t) => t.entryId === entryId)) market.push({ kind: 'close', entryId, comment, id: 'Close ' + entryId });
        },
        closeAll(comment?: string) {
            if (!acceptOrders) return;
            if (open.length) market.push({ kind: 'close', comment, id: 'Close all' });
        },
        cancel(orderId: string) {
            pendingEntries = pendingEntries.filter((e) => e.id !== orderId);
            exitOrders = exitOrders.filter((e) => e.id !== orderId);
        },
        cancelAll() {
            pendingEntries = [];
            exitOrders = [];
        },
        plot(name: string, value: number, o: PlotOpts = {}) {
            if (lean) return;
            let p = plots.get(name);
            if (!p) {
                p = { name, values: new Float64Array(n).fill(NaN), color: o.color, overlay: o.overlay ?? def.overlay ?? true, style: o.style };
                plots.set(name, p);
            }
            p.values[ctx.i] = value;
        },
        crossover: (a, b) => (ctx.i < 1 ? false : a[ctx.i] > (typeof b === 'number' ? b : b[ctx.i]) && a[ctx.i - 1] <= (typeof b === 'number' ? b : b[ctx.i - 1])),
        crossunder: (a, b) => (ctx.i < 1 ? false : a[ctx.i] < (typeof b === 'number' ? b : b[ctx.i]) && a[ctx.i - 1] >= (typeof b === 'number' ? b : b[ctx.i - 1])),
    };

    const refreshPosView = (i: number): void => {
        const size = positionSize();
        posView.size = size;
        posView.side = size > 0 ? 'long' : size < 0 ? 'short' : null;
        posView.openTrades = open.length;
        const q = open.reduce((s, t) => s + t.qty, 0);
        posView.avgPrice = q > 0 ? open.reduce((s, t) => s + t.entryPrice * t.qty, 0) / q : 0;
        posView.barsInTrade = open.length ? i - Math.min(...open.map((t) => t.entryBar)) : -1;
        posView.openPnl = openPnlAt(d.close[i]);
    };

    // ── main loop ───────────────────────────────────────────────────────────
    const bhQty = startBar <= endBar ? settings.initialCapital / d.close[startBar] : 0;
    for (let i = 0; i <= endBar && i < n; i++) {
        bar = i;
        const inWindow = i >= startBar;
        if (inWindow && !halted) {
            if (i > startBar || market.length) {
                // 1. market orders from the previous close fill at this open.
                if (market.length) execMarket(d.open[i]);
                // 2. stop/limit orders along the intrabar path.
                walkBar(i);
            }
            // 3. excursions.
            for (const t of open) {
                const s = sign(t.side);
                const adverse = s > 0 ? d.low[i] : d.high[i];
                const fav = s > 0 ? d.high[i] : d.low[i];
                t.maxDD = Math.max(t.maxDD, -(adverse - t.entryPrice) * s * t.qty);
                t.maxRU = Math.max(t.maxRU, (fav - t.entryPrice) * s * t.qty);
            }
            // 4. time stop.
            const mb = settings.risk.maxBarsInTrade;
            if (mb && mb > 0) for (const t of open) if (i - t.entryBar >= mb) market.push({ kind: 'close', entryId: t.entryId, id: 'Time', comment: 'Time stop' });
        }

        // 5. the strategy runs at the bar close.
        ctx.i = i;
        acceptOrders = inWindow && !halted && i < endBar + (settings.processOrdersOnClose ? 1 : 0);
        refreshPosView(i);
        ctx.equity = equityAt(d.close[i]);
        exitOrders.forEach((o) => (o.matched = o.matched || open.some((t) => o.from == null || t.entryId === o.from)));
        try {
            def.onBar(ctx);
        } catch (e) {
            warnings.push(`bar ${i}: ${(e as Error).message}`);
            if (warnings.length > 20) {
                halted = 'Too many runtime errors';
            }
        }
        // Exit orders whose trades are all gone are spent (Pine semantics).
        // An exit that has protected a trade dies with it; one placed before its entry fills waits.
        exitOrders = exitOrders.filter((o) => !o.matched || open.some((t) => o.from == null || t.entryId === o.from));

        if (inWindow && !halted) {
            if (settings.processOrdersOnClose && market.length) execMarket(d.close[i]);
            const eq = equityAt(d.close[i]);
            equity[i] = eq;
            let worst = 0;
            for (const t of open) worst += ((t.side === 'long' ? d.low[i] : d.high[i]) - t.entryPrice) * t.qty * sign(t.side) - t.entryComm;
            equityWorst[i] = settings.initialCapital + realized + worst;
            position[i] = positionSize();
            buyHold[i] = settings.initialCapital + (d.close[i] - d.close[startBar]) * bhQty;
            if (eq <= 0) {
                closeTrades(() => true, d.close[i], 'Margin call', 'Margin call');
                halted = `Account wiped out at bar ${i}`;
                equity[i] = equityAt(d.close[i]);
            }
        }
    }

    // Open trades at the end: report them mark-to-market.
    const last = Math.min(endBar, n - 1);
    for (const t of open) {
        const exitComm = 0;
        const gross = (d.close[last] - t.entryPrice) * t.qty * sign(t.side);
        const pnl = gross - t.entryComm - exitComm;
        trades.push({
            id: t.id,
            entryId: t.entryId,
            side: t.side,
            qty: t.qty,
            entryTime: t.entryTime,
            entryBar: t.entryBar,
            entryPrice: t.entryPrice,
            entryComment: t.entryComment,
            exitPrice: d.close[last],
            exitTime: d.time[last],
            exitBar: last,
            open: true,
            pnl,
            pnlPct: (pnl / (t.entryPrice * t.qty)) * 100,
            commission: t.entryComm,
            maxDrawdown: t.maxDD,
            maxRunup: t.maxRU,
            bars: last - t.entryBar,
        });
    }

    const drawdown = new Float64Array(n).fill(NaN);
    let peak = -Infinity;
    for (let i = startBar; i <= last; i++) {
        if (Number.isNaN(equity[i])) continue;
        peak = Math.max(peak, equity[i]);
        drawdown[i] = Math.min(equity[i], equityWorst[i]) - peak;
    }

    const metrics = computeMetrics({
        trades,
        equity,
        equityWorst,
        position,
        buyHold,
        times: d.time,
        startBar,
        endBar: last,
        initialCapital: settings.initialCapital,
        commissionPaid,
        maxContracts,
        riskFreeRate: settings.riskFreeRate,
    });

    if (halted) warnings.push(halted);
    return {
        strategyId: def.id,
        strategyName: def.name,
        params,
        settings,
        trades,
        fills,
        equity,
        drawdown,
        buyHold,
        position,
        times: d.time,
        metrics,
        plots: [...plots.values()],
        warnings,
        startBar,
        endBar: last,
        halted,
    };
}
