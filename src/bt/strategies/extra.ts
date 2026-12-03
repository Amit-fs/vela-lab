import type { StrategyDef, StrategyContext } from '../strategy';

// Second batch of strategy families for the search daemon.
const sideParam = { key: 'mode', title: 'Trade', type: 'enum', default: 'both', options: ['both', 'long', 'short'], fixed: true } as const;
const atrParams = [
    { key: 'atrStop', title: 'ATR stop (×ATR, 0=off)', type: 'float', default: 0, min: 0, max: 6, step: 0.5 },
    { key: 'atrTarget', title: 'ATR target (×ATR, 0=off)', type: 'float', default: 0, min: 0, max: 10, step: 1 },
] as const;
const L = (c: StrategyContext) => c.p.mode !== 'short';
const S = (c: StrategyContext) => c.p.mode !== 'long';
const n = (c: StrategyContext, k: string) => c.p[k] as number;

function enter(ctx: StrategyContext, side: 'long' | 'short'): void {
    const id = side === 'long' ? 'Long' : 'Short';
    ctx.entry(id, side);
    ctx.state.entryBar = ctx.i;
    const sl = n(ctx, 'atrStop'), tp = n(ctx, 'atrTarget');
    if (!sl && !tp) return;
    const a = ctx.ta.atr(14)[ctx.i];
    if (!Number.isFinite(a)) return;
    const c = ctx.d.close[ctx.i], s = side === 'long' ? 1 : -1;
    ctx.exit('ATR ' + id, id, { stop: sl ? c - s * sl * a : undefined, limit: tp ? c + s * tp * a : undefined });
}
/** Time stop: flatten after maxBars (0 = off). */
function timeStop(ctx: StrategyContext): void {
    const mb = n(ctx, 'maxBars');
    if (mb > 0 && ctx.position.size !== 0 && ctx.i - (ctx.state.entryBar as number ?? ctx.i) >= mb) ctx.closeAll('Time');
}
const maxBarsParam = { key: 'maxBars', title: 'Max bars held (0=off)', type: 'int', default: 0, min: 0, max: 60, step: 5 } as const;
const trendOk = (ctx: StrategyContext, len: number, side: 1 | -1) => {
    if (!len) return true;
    const t = ctx.ta.sma(ctx.d.close, len)[ctx.i];
    return side > 0 ? ctx.d.close[ctx.i] > t : ctx.d.close[ctx.i] < t;
};
const trendParam = { key: 'trendLen', title: 'Trend SMA (0=off)', type: 'int', default: 200, min: 0, max: 300, step: 50 } as const;

export const squeeze: StrategyDef = {
    id: 'squeeze',
    name: 'BB/KC Squeeze Breakout',
    description: 'Bollinger inside Keltner = squeeze; trade the release in the direction of momentum.',
    params: [
        { key: 'len', title: 'Length', type: 'int', default: 20, min: 10, max: 50, step: 5 },
        { key: 'bbMult', title: 'BB mult', type: 'float', default: 2, min: 1.5, max: 3, step: 0.25 },
        { key: 'kcMult', title: 'KC mult', type: 'float', default: 1.5, min: 1, max: 2.5, step: 0.25 },
        { key: 'mom', title: 'Momentum length', type: 'int', default: 12, min: 5, max: 30, step: 1 },
        sideParam, maxBarsParam, ...atrParams,
    ],
    onBar(ctx) {
        const { d, i } = ctx;
        if (i < 2) return;
        const b = ctx.ta.bb(d.close, n(ctx, 'len'), n(ctx, 'bbMult'));
        const k = ctx.ta.keltner(n(ctx, 'len'), n(ctx, 'kcMult'));
        const sq = (j: number) => b.upper[j] < k.upper[j] && b.lower[j] > k.lower[j];
        const m = ctx.ta.roc(d.close, n(ctx, 'mom'));
        timeStop(ctx);
        if (ctx.position.size > 0 && ctx.crossunder(d.close, b.basis)) ctx.close('Long', 'Basis');
        if (ctx.position.size < 0 && ctx.crossover(d.close, b.basis)) ctx.close('Short', 'Basis');
        if (ctx.position.size === 0 && sq(i - 1) && !sq(i)) {
            if (m[i] > 0 && L(ctx)) enter(ctx, 'long');
            else if (m[i] < 0 && S(ctx)) enter(ctx, 'short');
        }
    },
};

export const zscoreRevert: StrategyDef = {
    id: 'zscore',
    name: 'Z-Score Mean Reversion',
    description: 'Fade |z| > entry with a trend filter, exit when z reverts past the exit level.',
    params: [
        { key: 'len', title: 'Lookback', type: 'int', default: 20, min: 10, max: 100, step: 5 },
        { key: 'entryZ', title: 'Entry |z|', type: 'float', default: 2, min: 1, max: 3.5, step: 0.25 },
        { key: 'exitZ', title: 'Exit z', type: 'float', default: 0, min: -0.5, max: 1, step: 0.25 },
        trendParam, sideParam, maxBarsParam, ...atrParams,
    ],
    onBar(ctx) {
        const z = ctx.ta.zscore(ctx.d.close, n(ctx, 'len'))[ctx.i];
        if (!Number.isFinite(z)) return;
        const ez = n(ctx, 'entryZ'), xz = n(ctx, 'exitZ'), tl = n(ctx, 'trendLen');
        timeStop(ctx);
        if (ctx.position.size > 0 && z >= xz) ctx.close('Long', 'Z exit');
        if (ctx.position.size < 0 && z <= -xz) ctx.close('Short', 'Z exit');
        if (ctx.position.size === 0) {
            if (z < -ez && L(ctx) && trendOk(ctx, tl, 1)) enter(ctx, 'long');
            else if (z > ez && S(ctx) && trendOk(ctx, tl, -1)) enter(ctx, 'short');
        }
    },
};

export const ibsRevert: StrategyDef = {
    id: 'ibs',
    name: 'IBS + RSI2 Reversion',
    description: 'Internal bar strength (close position in range) plus short RSI: buy weak closes in uptrends, exit on strength.',
    params: [
        { key: 'ibsLo', title: 'IBS entry <', type: 'float', default: 0.2, min: 0.05, max: 0.4, step: 0.05 },
        { key: 'ibsHi', title: 'IBS exit >', type: 'float', default: 0.7, min: 0.5, max: 0.95, step: 0.05 },
        { key: 'rsiLen', title: 'RSI length', type: 'int', default: 2, min: 2, max: 6, step: 1 },
        { key: 'rsiLo', title: 'RSI entry <', type: 'int', default: 15, min: 5, max: 40, step: 5 },
        trendParam, sideParam, maxBarsParam, ...atrParams,
    ],
    onBar(ctx) {
        const { d, i } = ctx;
        const rng = d.high[i] - d.low[i];
        if (!(rng > 0)) return;
        const ibs = (d.close[i] - d.low[i]) / rng;
        const r = ctx.ta.rsi(d.close, n(ctx, 'rsiLen'))[i];
        const tl = n(ctx, 'trendLen');
        timeStop(ctx);
        if (ctx.position.size > 0 && ibs > n(ctx, 'ibsHi')) ctx.close('Long', 'IBS');
        if (ctx.position.size < 0 && ibs < 1 - n(ctx, 'ibsHi')) ctx.close('Short', 'IBS');
        if (ctx.position.size === 0) {
            if (L(ctx) && ibs < n(ctx, 'ibsLo') && r < n(ctx, 'rsiLo') && trendOk(ctx, tl, 1)) enter(ctx, 'long');
            else if (S(ctx) && ibs > 1 - n(ctx, 'ibsLo') && r > 100 - n(ctx, 'rsiLo') && trendOk(ctx, tl, -1)) enter(ctx, 'short');
        }
    },
};

export const volBreakout: StrategyDef = {
    id: 'vol-breakout',
    name: 'Volume-Confirmed Breakout',
    description: 'Close above the N-bar high on volume > k× average; ATR trailing exit via lowest-low channel.',
    params: [
        { key: 'len', title: 'Breakout length', type: 'int', default: 20, min: 10, max: 100, step: 5 },
        { key: 'volLen', title: 'Volume avg length', type: 'int', default: 20, min: 10, max: 50, step: 5 },
        { key: 'volMult', title: 'Volume ×avg', type: 'float', default: 1.5, min: 1, max: 4, step: 0.25 },
        { key: 'exitLen', title: 'Exit channel', type: 'int', default: 10, min: 3, max: 40, step: 1 },
        sideParam, maxBarsParam, ...atrParams,
    ],
    onBar(ctx) {
        const { d, i } = ctx;
        if (i < 1) return;
        const hi = ctx.ta.highest(d.high, n(ctx, 'len')), lo = ctx.ta.lowest(d.low, n(ctx, 'len'));
        const xHi = ctx.ta.highest(d.high, n(ctx, 'exitLen')), xLo = ctx.ta.lowest(d.low, n(ctx, 'exitLen'));
        const va = ctx.ta.sma(d.volume, n(ctx, 'volLen'))[i];
        const volOk = d.volume[i] > n(ctx, 'volMult') * va;
        timeStop(ctx);
        if (ctx.position.size > 0) ctx.exit('LX', 'Long', { stop: xLo[i] });
        if (ctx.position.size < 0) ctx.exit('SX', 'Short', { stop: xHi[i] });
        if (ctx.position.size === 0 && volOk) {
            if (L(ctx) && d.close[i] > hi[i - 1]) enter(ctx, 'long');
            else if (S(ctx) && d.close[i] < lo[i - 1]) enter(ctx, 'short');
        }
    },
};

export const dualMomentum: StrategyDef = {
    id: 'roc-momentum',
    name: 'ROC Momentum + ADX',
    description: 'Long when N-bar rate of change crosses above a threshold with ADX confirming trend; exit on ROC < 0 or MA loss.',
    params: [
        { key: 'roc', title: 'ROC length', type: 'int', default: 20, min: 5, max: 120, step: 5 },
        { key: 'thr', title: 'ROC threshold %', type: 'float', default: 2, min: 0, max: 15, step: 1 },
        { key: 'adxMin', title: 'Min ADX (0=off)', type: 'int', default: 20, min: 0, max: 35, step: 5 },
        { key: 'exitMa', title: 'Exit EMA', type: 'int', default: 50, min: 10, max: 200, step: 10 },
        sideParam, maxBarsParam, ...atrParams,
    ],
    onBar(ctx) {
        const { d, i } = ctx;
        const r = ctx.ta.roc(d.close, n(ctx, 'roc'));
        const e = ctx.ta.ema(d.close, n(ctx, 'exitMa'));
        const adx = ctx.ta.dmi(14, 14).adx[i];
        const strong = n(ctx, 'adxMin') === 0 || adx >= n(ctx, 'adxMin');
        const t = n(ctx, 'thr');
        timeStop(ctx);
        if (ctx.position.size > 0 && (r[i] < 0 || d.close[i] < e[i])) ctx.close('Long', 'Mom exit');
        if (ctx.position.size < 0 && (r[i] > 0 || d.close[i] > e[i])) ctx.close('Short', 'Mom exit');
        if (ctx.position.size === 0 && strong) {
            if (L(ctx) && ctx.crossover(r, t) && d.close[i] > e[i]) enter(ctx, 'long');
            else if (S(ctx) && ctx.crossunder(r, -t) && d.close[i] < e[i]) enter(ctx, 'short');
        }
    },
};

export const stochCross: StrategyDef = {
    id: 'stoch',
    name: 'Stochastic Reversal',
    description: '%K/%D cross out of oversold/overbought zones, with trend filter.',
    params: [
        { key: 'len', title: '%K length', type: 'int', default: 14, min: 5, max: 30, step: 1 },
        { key: 'smooth', title: '%D smoothing', type: 'int', default: 3, min: 2, max: 7, step: 1 },
        { key: 'os', title: 'Oversold', type: 'int', default: 20, min: 5, max: 35, step: 5 },
        trendParam, sideParam, maxBarsParam, ...atrParams,
    ],
    onBar(ctx) {
        const { i } = ctx;
        const k = ctx.ta.stoch(n(ctx, 'len'));
        const dd = ctx.ta.sma(k, n(ctx, 'smooth'));
        const os = n(ctx, 'os'), tl = n(ctx, 'trendLen');
        timeStop(ctx);
        if (ctx.position.size > 0 && k[i] > 100 - os) ctx.close('Long', 'OB');
        if (ctx.position.size < 0 && k[i] < os) ctx.close('Short', 'OS');
        if (ctx.position.size === 0) {
            if (L(ctx) && ctx.crossover(k, dd) && dd[i] < os && trendOk(ctx, tl, 1)) enter(ctx, 'long');
            else if (S(ctx) && ctx.crossunder(k, dd) && dd[i] > 100 - os && trendOk(ctx, tl, -1)) enter(ctx, 'short');
        }
    },
};

export const EXTRA_STRATEGIES: StrategyDef[] = [squeeze, zscoreRevert, ibsRevert, volBreakout, dualMomentum, stochCross];
