// A Vela ScriptingEngine that runs our backtester. Language id: 'bt'.
// Source is either `builtin:<strategy-id>` or user JavaScript (see compile.ts).
// Strategy params → Vela inputs (gear dialog); backtest settings → Vela props (Properties tab).
// Each run emits: plots as series, fills as trade markers, and a StrategyState/StrategyTrade
// snapshot through getContext() — the exact contract Vela's paid Strategy Tester consumes.

import type { ScriptingEngine, PreparedScript, ExecutionRequest, ExecutionHandlers, ExecutionSession, EngineContextSnapshot, ContextSelect, InputSchema, IndicatorModel, LineLikeSeries, TradeExecution } from '@luxalgo/vela/plugin';
import { stableSeriesId, CATEGORICAL } from '@luxalgo/vela/plugin';
import type { BacktestResult, BacktestSettings, Bar, Params } from '../bt/types';
import { DEFAULT_SETTINGS } from '../bt/types';
import type { StrategyDef } from '../bt/strategy';
import { runBacktest } from '../bt/backtest';
import { getStrategy } from '../bt/strategies';
import { compileStrategy } from '../bt/compile';

type InputValue = number | boolean | string;

export function resolveStrategy(source: string): StrategyDef {
    if (source.startsWith('builtin:')) {
        const def = getStrategy(source.slice(8).trim());
        if (!def) throw new Error(`Unknown built-in strategy ${source}`);
        return def;
    }
    return compileStrategy(source);
}

/** Backtest settings, flattened to Vela props. */
export const PROP_SCHEMA: InputSchema[] = [
    { key: 'initialCapital', title: 'Initial capital', type: 'float', defval: DEFAULT_SETTINGS.initialCapital, min: 1, group: 'Account' },
    { key: 'sizeType', title: 'Order size type', type: 'string', defval: DEFAULT_SETTINGS.orderSize.type, options: ['fixed', 'cash', 'percent'], group: 'Order size' },
    { key: 'sizeValue', title: 'Order size', type: 'float', defval: DEFAULT_SETTINGS.orderSize.value, min: 0, group: 'Order size' },
    { key: 'pyramiding', title: 'Pyramiding', type: 'int', defval: DEFAULT_SETTINGS.pyramiding, min: 1, max: 100, group: 'Order size' },
    { key: 'commissionType', title: 'Commission type', type: 'string', defval: DEFAULT_SETTINGS.commission.type, options: ['percent', 'per_contract', 'per_order'], group: 'Costs' },
    { key: 'commission', title: 'Commission', type: 'float', defval: DEFAULT_SETTINGS.commission.value, min: 0, step: 0.01, group: 'Costs' },
    { key: 'slippageTicks', title: 'Slippage (ticks)', type: 'int', defval: 0, min: 0, group: 'Costs' },
    { key: 'mintick', title: 'Tick size', type: 'float', defval: DEFAULT_SETTINGS.mintick, min: 0, group: 'Costs' },
    { key: 'processOrdersOnClose', title: 'Fill on bar close', type: 'bool', defval: false, group: 'Execution' },
    { key: 'conservativeFills', title: 'Conservative intrabar fills', type: 'bool', defval: false, group: 'Execution' },
    { key: 'limitVerifyTicks', title: 'Verify limit fills (ticks)', type: 'int', defval: 0, min: 0, group: 'Execution' },
    { key: 'direction', title: 'Allowed direction', type: 'string', defval: 'both', options: ['both', 'long', 'short'], group: 'Execution' },
    { key: 'stopLossPct', title: 'Stop loss %', type: 'float', defval: 0, min: 0, step: 0.5, group: 'Risk (all trades)' },
    { key: 'takeProfitPct', title: 'Take profit %', type: 'float', defval: 0, min: 0, step: 0.5, group: 'Risk (all trades)' },
    { key: 'trailingStopPct', title: 'Trailing stop %', type: 'float', defval: 0, min: 0, step: 0.5, group: 'Risk (all trades)' },
    { key: 'maxBarsInTrade', title: 'Max bars in trade', type: 'int', defval: 0, min: 0, group: 'Risk (all trades)' },
    { key: 'riskFreeRate', title: 'Risk-free rate %', type: 'float', defval: 2, min: 0, group: 'Account' },
];

export function settingsToProps(s: BacktestSettings): Record<string, InputValue> {
    return {
        initialCapital: s.initialCapital,
        sizeType: s.orderSize.type,
        sizeValue: s.orderSize.value,
        pyramiding: s.pyramiding,
        commissionType: s.commission.type,
        commission: s.commission.value,
        slippageTicks: s.slippageTicks,
        mintick: s.mintick,
        processOrdersOnClose: s.processOrdersOnClose,
        conservativeFills: s.conservativeFills,
        limitVerifyTicks: s.limitVerifyTicks,
        direction: s.direction,
        stopLossPct: s.risk.stopLossPct ?? 0,
        takeProfitPct: s.risk.takeProfitPct ?? 0,
        trailingStopPct: s.risk.trailingStopPct ?? 0,
        maxBarsInTrade: s.risk.maxBarsInTrade ?? 0,
        riskFreeRate: s.riskFreeRate,
    };
}

export function propsToSettings(p: Record<string, InputValue>, base: BacktestSettings = DEFAULT_SETTINGS): BacktestSettings {
    const n = (k: string, d: number) => (p[k] == null || p[k] === '' ? d : Number(p[k]));
    return {
        ...base,
        initialCapital: n('initialCapital', base.initialCapital),
        orderSize: { type: (p.sizeType as BacktestSettings['orderSize']['type']) ?? base.orderSize.type, value: n('sizeValue', base.orderSize.value) },
        pyramiding: n('pyramiding', base.pyramiding),
        commission: { type: (p.commissionType as BacktestSettings['commission']['type']) ?? base.commission.type, value: n('commission', base.commission.value) },
        slippageTicks: n('slippageTicks', base.slippageTicks),
        mintick: n('mintick', base.mintick),
        processOrdersOnClose: p.processOrdersOnClose != null ? !!p.processOrdersOnClose : base.processOrdersOnClose,
        conservativeFills: p.conservativeFills != null ? !!p.conservativeFills : base.conservativeFills,
        limitVerifyTicks: n('limitVerifyTicks', base.limitVerifyTicks),
        direction: (p.direction as BacktestSettings['direction']) ?? base.direction,
        riskFreeRate: n('riskFreeRate', base.riskFreeRate),
        risk: {
            stopLossPct: n('stopLossPct', 0) || undefined,
            takeProfitPct: n('takeProfitPct', 0) || undefined,
            trailingStopPct: n('trailingStopPct', 0) || undefined,
            maxBarsInTrade: n('maxBarsInTrade', 0) || undefined,
        },
    };
}

export interface RunInfo {
    instanceId: string;
    def: StrategyDef;
    bars: Bar[];
    result: BacktestResult;
    symbol: string;
    timeframe: string;
}

type Listener = (info: RunInfo) => void;

export class BacktestEngine implements ScriptingEngine {
    readonly language = 'bt';
    readonly capabilities = { streaming: false, visibleRange: false, inputs: true, props: true };
    private listeners = new Set<Listener>();
    /** Extra settings the host forces (e.g. a date window) on top of props. */
    hostSettings: Partial<BacktestSettings> = {};

    onResult(fn: Listener): () => void {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    prepare(source: string, _instanceId: string): Promise<PreparedScript> {
        try {
            const def = resolveStrategy(source);
            const inputs: InputSchema[] = def.params.map((p) => ({
                key: p.key,
                title: p.title ?? p.key,
                type: p.type === 'enum' ? 'string' : p.type,
                defval: p.default,
                min: p.min,
                max: p.max,
                step: p.step,
                options: p.options,
            }));
            const props = PROP_SCHEMA.map((s) => {
                const ov = def.settings ? settingsToProps({ ...DEFAULT_SETTINGS, ...def.settings, risk: { ...DEFAULT_SETTINGS.risk, ...(def.settings.risk ?? {}) } } as BacktestSettings)[s.key] : undefined;
                return ov != null ? { ...s, defval: ov } : s;
            });
            return Promise.resolve({ language: this.language, inputs, props, meta: { title: def.name, overlay: def.overlay ?? true }, reactsToViewport: false, token: def });
        } catch (e) {
            return Promise.reject(e);
        }
    }

    execute(req: ExecutionRequest, handlers: ExecutionHandlers): ExecutionSession {
        const def = req.prepared.token as StrategyDef;
        const instanceId = def.name;
        const inputs: Record<string, InputValue> = { ...Object.fromEntries(def.params.map((p) => [p.key, p.default])), ...(req.inputs as Record<string, InputValue>) };
        const props: Record<string, InputValue> = { ...((req.props as Record<string, InputValue>) ?? {}) };
        let snapshot: EngineContextSnapshot | null = null;
        let stopped = false;

        const run = (): void => {
            if (stopped) return;
            const bars = (req.getBars?.() ?? req.bars) as unknown as Bar[];
            if (!bars.length) return;
            try {
                const settings = { ...propsToSettings(props), ...this.hostSettings };
                const result = runBacktest(def, bars, { params: inputs as Params, settings });
                const series: LineLikeSeries[] = result.plots.map((p, ordinal) => ({
                    id: stableSeriesId({ instanceId, kind: p.style ?? 'line', title: p.name, ordinal }),
                    title: p.name,
                    paneId: '',
                    kind: p.style ?? 'line',
                    overlay: p.overlay ? true : undefined,
                    points: bars.map((b, i) => ({ time: b.time, value: Number.isFinite(p.values[i]) ? p.values[i] : null })),
                    style: { color: p.color ?? CATEGORICAL[ordinal % CATEGORICAL.length], width: 1.5, lineStyle: 'solid' },
                })) as LineLikeSeries[];
                const trades: TradeExecution[] = result.fills.map((f) => ({ time: f.time, price: f.price, side: f.side, kind: f.kind, label: f.comment ?? f.orderId, qty: +f.qty.toPrecision(6), tradeId: f.tradeId }));
                const overlay = def.overlay ?? true;
                const model = {
                    id: instanceId,
                    title: def.name,
                    overlay,
                    paneHint: overlay ? 'price' : 'new',
                    series,
                    fills: [],
                    backgrounds: [],
                    priceLines: [],
                    inputs: req.prepared.inputs,
                    inputValues: inputs,
                    trades,
                } as unknown as IndicatorModel;
                const m = result.metrics;
                snapshot = {
                    language: this.language,
                    phase: 'idle',
                    barIndex: bars.length - 1,
                    meta: { title: def.name, overlay },
                    plots: Object.fromEntries(result.plots.map((p) => [p.name, bars.map((b, i) => ({ time: b.time, value: p.values[i] }))])),
                    variables: { ...inputs },
                    strategy: {
                        position: result.position[result.endBar] ?? 0,
                        avgPrice: 0,
                        equity: m.finalEquity,
                        openPnl: m.openPnl,
                        netPnl: m.all.netProfit,
                        grossProfit: m.all.grossProfit,
                        grossLoss: m.all.grossLoss,
                        wins: m.all.winners,
                        losses: m.all.losers,
                        even: m.all.even,
                        maxDrawdown: m.maxDrawdown,
                        maxRunup: m.maxRunup,
                        initialCapital: m.initialCapital,
                        cagr: m.cagr,
                        sharpe: m.sharpe,
                        sortino: m.sortino,
                        buyHoldPnl: m.buyHoldPnl,
                        buyHoldPct: m.buyHoldPct,
                        outperformance: m.outperformance,
                    },
                    trades: result.trades.map((t) => ({
                        id: t.id,
                        side: t.side,
                        qty: t.qty,
                        entry: { id: t.entryId, time: t.entryTime, price: t.entryPrice, comment: t.entryComment },
                        exit: t.open ? undefined : { id: t.exitId ?? '', time: t.exitTime!, price: t.exitPrice!, comment: t.exitComment },
                        open: t.open,
                        pnl: t.pnl,
                        commission: t.commission,
                        maxDrawdown: t.maxDrawdown,
                        maxRunup: t.maxRunup,
                    })),
                    warnings: result.warnings.map((w) => ({ message: w, bar: 0 })),
                } as EngineContextSnapshot;
                handlers.onModel(model);
                for (const w of result.warnings.slice(0, 3)) handlers.onWarning?.({ message: w, bar: 0 });
                handlers.onDone?.();
                const info: RunInfo = { instanceId, def, bars, result, symbol: req.market.symbol, timeframe: req.market.timeframe };
                this.listeners.forEach((l) => l(info));
            } catch (e) {
                handlers.onError?.(e instanceof Error ? e : new Error(String(e)));
            }
        };

        // Defer the first run until history has finished backfilling.
        if (req.historyState !== 'backfill') queueMicrotask(run);

        return {
            getContext: (select?: ContextSelect) => {
                if (!snapshot || !select) return Promise.resolve(snapshot);
                const picked = Object.fromEntries(select.map((k) => [k, snapshot![k]]));
                return Promise.resolve({ ...snapshot, ...picked } as EngineContextSnapshot);
            },
            stop: () => {
                stopped = true;
            },
            update: (next, nextProps) => {
                Object.assign(inputs, next);
                if (nextProps) Object.assign(props, nextProps);
                run();
            },
            setVisibleRange: () => {},
            notifyBars: (reason) => {
                if (reason !== 'backfill') run();
            },
        };
    }
}
