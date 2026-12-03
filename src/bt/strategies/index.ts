import { EXTRA_STRATEGIES } from './extra';
import type { StrategyDef, StrategyContext } from '../strategy';

const MA_KINDS = ['SMA', 'EMA', 'WMA', 'HMA', 'RMA'];

/** Shared optional filters every built-in exposes: a trend filter and an ATR stop / target. */
function atrExits(ctx: StrategyContext, side: 'long' | 'short', id: string): void {
    const { p, i } = ctx;
    const slMult = p.atrStop as number;
    const tpMult = p.atrTarget as number;
    if (!slMult && !tpMult) return;
    const a = ctx.ta.atr(14)[i];
    if (!Number.isFinite(a)) return;
    const c = ctx.d.close[i];
    const s = side === 'long' ? 1 : -1;
    ctx.exit('ATR ' + id, id, {
        stop: slMult ? c - s * slMult * a : undefined,
        limit: tpMult ? c + s * tpMult * a : undefined,
    });
}
const atrParams = [
    { key: 'atrStop', title: 'ATR stop (×ATR, 0=off)', type: 'float', default: 0, min: 0, max: 6, step: 0.5 },
    { key: 'atrTarget', title: 'ATR target (×ATR, 0=off)', type: 'float', default: 0, min: 0, max: 10, step: 1 },
] as const;
const sideParam = { key: 'mode', title: 'Trade', type: 'enum', default: 'both', options: ['both', 'long', 'short'], fixed: true } as const;
const allowLong = (ctx: StrategyContext) => ctx.p.mode !== 'short';
const allowShort = (ctx: StrategyContext) => ctx.p.mode !== 'long';

/** Enter long/short on signals; flips if allowed, otherwise flattens. */
function signal(ctx: StrategyContext, longSig: boolean, shortSig: boolean, label = ''): void {
    if (longSig) {
        if (allowLong(ctx)) {
            ctx.entry('Long', 'long', { comment: label ? 'L ' + label : undefined });
            atrExits(ctx, 'long', 'Long');
        } else if (ctx.position.size < 0) ctx.closeAll('Exit');
    } else if (shortSig) {
        if (allowShort(ctx)) {
            ctx.entry('Short', 'short', { comment: label ? 'S ' + label : undefined });
            atrExits(ctx, 'short', 'Short');
        } else if (ctx.position.size > 0) ctx.closeAll('Exit');
    }
}

export const maCross: StrategyDef = {
    id: 'ma-cross',
    name: 'MA Crossover',
    description: 'Long when the fast MA crosses above the slow MA, short on the cross below.',
    params: [
        { key: 'kind', title: 'MA type', type: 'enum', default: 'EMA', options: MA_KINDS },
        { key: 'fast', title: 'Fast length', type: 'int', default: 12, min: 3, max: 60, step: 1 },
        { key: 'slow', title: 'Slow length', type: 'int', default: 26, min: 10, max: 250, step: 2 },
        sideParam,
        ...atrParams,
    ],
    onBar(ctx) {
        const { p, d, i } = ctx;
        if ((p.fast as number) >= (p.slow as number)) return;
        const f = ctx.ta.ma(p.kind as string, d.close, p.fast as number);
        const s = ctx.ta.ma(p.kind as string, d.close, p.slow as number);
        ctx.plot('Fast MA', f[i], { color: '#f0b90b' });
        ctx.plot('Slow MA', s[i], { color: '#2962ff' });
        signal(ctx, ctx.crossover(f, s), ctx.crossunder(f, s));
    },
};

export const rsiReversion: StrategyDef = {
    id: 'rsi-reversion',
    name: 'RSI Mean Reversion',
    description: 'Buy oversold, sell overbought; exit at the mid line. Optional trend filter.',
    params: [
        { key: 'len', title: 'RSI length', type: 'int', default: 14, min: 2, max: 30, step: 1 },
        { key: 'os', title: 'Oversold', type: 'int', default: 30, min: 5, max: 45, step: 5 },
        { key: 'ob', title: 'Overbought', type: 'int', default: 70, min: 55, max: 95, step: 5 },
        { key: 'exitLevel', title: 'Exit level', type: 'int', default: 50, min: 40, max: 60, step: 5 },
        { key: 'trendLen', title: 'Trend filter SMA (0=off)', type: 'int', default: 200, min: 0, max: 300, step: 50 },
        sideParam,
        ...atrParams,
    ],
    onBar(ctx) {
        const { p, d, i } = ctx;
        const r = ctx.ta.rsi(d.close, p.len as number);
        const tl = p.trendLen as number;
        const trend = tl > 0 ? ctx.ta.sma(d.close, tl)[i] : NaN;
        const upOk = tl === 0 || d.close[i] > trend;
        const dnOk = tl === 0 || d.close[i] < trend;
        if (ctx.position.size > 0 && r[i] >= (p.exitLevel as number)) ctx.close('Long', 'RSI exit');
        if (ctx.position.size < 0 && r[i] <= (p.exitLevel as number)) ctx.close('Short', 'RSI exit');
        if (ctx.position.size === 0) {
            if (allowLong(ctx) && upOk && ctx.crossover(r, p.os as number)) {
                ctx.entry('Long', 'long');
                atrExits(ctx, 'long', 'Long');
            } else if (allowShort(ctx) && dnOk && ctx.crossunder(r, p.ob as number)) {
                ctx.entry('Short', 'short');
                atrExits(ctx, 'short', 'Short');
            }
        }
    },
};

export const bollinger: StrategyDef = {
    id: 'bollinger',
    name: 'Bollinger Bands',
    description: 'Mode "revert": fade the bands, exit at the basis. Mode "breakout": follow closes outside the bands.',
    params: [
        { key: 'len', title: 'Length', type: 'int', default: 20, min: 10, max: 60, step: 5 },
        { key: 'mult', title: 'StdDev mult', type: 'float', default: 2, min: 1, max: 3.5, step: 0.25 },
        { key: 'style', title: 'Style', type: 'enum', default: 'revert', options: ['revert', 'breakout'] },
        sideParam,
        ...atrParams,
    ],
    onBar(ctx) {
        const { p, d, i } = ctx;
        const b = ctx.ta.bb(d.close, p.len as number, p.mult as number);
        ctx.plot('Basis', b.basis[i], { color: '#ff9800' });
        ctx.plot('Upper', b.upper[i], { color: '#787b86' });
        ctx.plot('Lower', b.lower[i], { color: '#787b86' });
        if (p.style === 'revert') {
            if (ctx.position.size > 0 && d.close[i] >= b.basis[i]) ctx.close('Long', 'Basis');
            if (ctx.position.size < 0 && d.close[i] <= b.basis[i]) ctx.close('Short', 'Basis');
            if (ctx.position.size === 0) signal(ctx, ctx.crossover(d.close, b.lower), ctx.crossunder(d.close, b.upper));
        } else {
            if (ctx.position.size > 0 && ctx.crossunder(d.close, b.basis)) ctx.close('Long', 'Basis');
            if (ctx.position.size < 0 && ctx.crossover(d.close, b.basis)) ctx.close('Short', 'Basis');
            signal(ctx, ctx.crossover(d.close, b.upper), ctx.crossunder(d.close, b.lower));
        }
    },
};

export const donchianBreakout: StrategyDef = {
    id: 'donchian',
    name: 'Donchian Breakout (Turtle)',
    description: 'Stop entries at the N-bar high/low channel, exits at the opposite M-bar channel.',
    params: [
        { key: 'entryLen', title: 'Entry channel', type: 'int', default: 20, min: 10, max: 100, step: 5 },
        { key: 'exitLen', title: 'Exit channel', type: 'int', default: 10, min: 5, max: 50, step: 5 },
        sideParam,
    ],
    onBar(ctx) {
        const { p, d, i } = ctx;
        const up = ctx.ta.highest(d.high, p.entryLen as number);
        const dn = ctx.ta.lowest(d.low, p.entryLen as number);
        const xUp = ctx.ta.highest(d.high, p.exitLen as number);
        const xDn = ctx.ta.lowest(d.low, p.exitLen as number);
        if (!Number.isFinite(up[i])) return;
        ctx.plot('Upper', up[i], { color: '#26a69a', style: 'step' });
        ctx.plot('Lower', dn[i], { color: '#ef5350', style: 'step' });
        const pos = ctx.position.size;
        if (pos <= 0 && allowLong(ctx)) ctx.entry('Long', 'long', { stop: up[i] + ctx.settings.mintick });
        if (pos >= 0 && allowShort(ctx)) ctx.entry('Short', 'short', { stop: dn[i] - ctx.settings.mintick });
        if (pos > 0) ctx.exit('LX', 'Long', { stop: xDn[i] });
        if (pos < 0) ctx.exit('SX', 'Short', { stop: xUp[i] });
    },
};

export const supertrend: StrategyDef = {
    id: 'supertrend',
    name: 'Supertrend',
    description: 'Always-in-the-market trend following on Supertrend flips.',
    params: [
        { key: 'factor', title: 'Factor', type: 'float', default: 3, min: 1, max: 6, step: 0.5 },
        { key: 'atrLen', title: 'ATR length', type: 'int', default: 10, min: 5, max: 30, step: 1 },
        sideParam,
        ...atrParams,
    ],
    onBar(ctx) {
        const { p, i } = ctx;
        const st = ctx.ta.supertrend(p.factor as number, p.atrLen as number);
        ctx.plot('Supertrend', st.line[i], { color: st.dir[i] < 0 ? '#26a69a' : '#ef5350', style: 'step' });
        if (i < 1) return;
        signal(ctx, st.dir[i] < 0 && st.dir[i - 1] > 0, st.dir[i] > 0 && st.dir[i - 1] < 0);
    },
};

export const macdStrat: StrategyDef = {
    id: 'macd',
    name: 'MACD Signal Cross',
    description: 'MACD line crossing its signal line, optionally only on the matching side of zero.',
    overlay: false,
    params: [
        { key: 'fast', title: 'Fast', type: 'int', default: 12, min: 4, max: 30, step: 2 },
        { key: 'slow', title: 'Slow', type: 'int', default: 26, min: 14, max: 80, step: 2 },
        { key: 'signal', title: 'Signal', type: 'int', default: 9, min: 3, max: 20, step: 1 },
        { key: 'zeroFilter', title: 'Zero-line filter', type: 'bool', default: false },
        sideParam,
        ...atrParams,
    ],
    onBar(ctx) {
        const { p, d, i } = ctx;
        if ((p.fast as number) >= (p.slow as number)) return;
        const m = ctx.ta.macd(d.close, p.fast as number, p.slow as number, p.signal as number);
        ctx.plot('MACD', m.macd[i], { color: '#2962ff', overlay: false });
        ctx.plot('Signal', m.signal[i], { color: '#ff6d00', overlay: false });
        ctx.plot('Hist', m.hist[i], { color: m.hist[i] >= 0 ? '#26a69a' : '#ef5350', overlay: false, style: 'histogram' });
        const zf = !!p.zeroFilter;
        signal(ctx, ctx.crossover(m.macd, m.signal) && (!zf || m.macd[i] < 0), ctx.crossunder(m.macd, m.signal) && (!zf || m.macd[i] > 0));
    },
};

export const keltnerBreakout: StrategyDef = {
    id: 'keltner',
    name: 'Keltner Channel Breakout',
    description: 'Close outside the Keltner channel with ADX trend-strength confirmation.',
    params: [
        { key: 'len', title: 'Length', type: 'int', default: 20, min: 10, max: 60, step: 5 },
        { key: 'mult', title: 'ATR mult', type: 'float', default: 2, min: 1, max: 4, step: 0.5 },
        { key: 'adxMin', title: 'Min ADX (0=off)', type: 'int', default: 20, min: 0, max: 35, step: 5 },
        sideParam,
        ...atrParams,
    ],
    onBar(ctx) {
        const { p, d, i } = ctx;
        const k = ctx.ta.keltner(p.len as number, p.mult as number);
        const adx = ctx.ta.dmi(14, 14).adx[i];
        ctx.plot('KC Upper', k.upper[i], { color: '#26a69a' });
        ctx.plot('KC Lower', k.lower[i], { color: '#ef5350' });
        const strong = (p.adxMin as number) === 0 || adx >= (p.adxMin as number);
        if (ctx.position.size > 0 && ctx.crossunder(d.close, k.basis)) ctx.close('Long', 'Basis');
        if (ctx.position.size < 0 && ctx.crossover(d.close, k.basis)) ctx.close('Short', 'Basis');
        if (strong) signal(ctx, ctx.crossover(d.close, k.upper), ctx.crossunder(d.close, k.lower));
    },
};

export const trendPullback: StrategyDef = {
    id: 'trend-pullback',
    name: 'Trend Pullback',
    description: 'In an EMA-defined trend, buy RSI pullbacks; trailing stop exit.',
    params: [
        { key: 'trend', title: 'Trend EMA', type: 'int', default: 100, min: 50, max: 250, step: 25 },
        { key: 'rsiLen', title: 'RSI length', type: 'int', default: 3, min: 2, max: 14, step: 1 },
        { key: 'pull', title: 'Pullback RSI', type: 'int', default: 20, min: 5, max: 40, step: 5 },
        { key: 'trail', title: 'Trailing stop %', type: 'float', default: 3, min: 0.5, max: 10, step: 0.5 },
        sideParam,
    ],
    onBar(ctx) {
        const { p, d, i } = ctx;
        const t = ctx.ta.ema(d.close, p.trend as number);
        const r = ctx.ta.rsi(d.close, p.rsiLen as number);
        ctx.plot('Trend EMA', t[i], { color: '#ab47bc' });
        const pull = p.pull as number;
        if (ctx.position.size === 0) {
            if (allowLong(ctx) && d.close[i] > t[i] && r[i] < pull) ctx.entry('Long', 'long');
            else if (allowShort(ctx) && d.close[i] < t[i] && r[i] > 100 - pull) ctx.entry('Short', 'short');
        }
        ctx.exit('Trail L', 'Long', { trailOffsetPct: p.trail as number });
        ctx.exit('Trail S', 'Short', { trailOffsetPct: p.trail as number });
    },
};

export const BUILTIN_STRATEGIES: StrategyDef[] = [maCross, rsiReversion, bollinger, donchianBreakout, supertrend, macdStrat, keltnerBreakout, trendPullback, ...EXTRA_STRATEGIES];

export const getStrategy = (id: string): StrategyDef | undefined => BUILTIN_STRATEGIES.find((s) => s.id === id);
