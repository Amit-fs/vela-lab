// Vectorised technical-analysis library. Every function returns a Float64Array aligned with
// its input; warm-up values are NaN. Semantics follow Pine's `ta.*` where one exists.

export type Src = ArrayLike<number>;
const NaNArr = (n: number): Float64Array => new Float64Array(n).fill(NaN);

export function sma(src: Src, len: number): Float64Array {
    const n = src.length;
    const out = NaNArr(n);
    let sum = 0;
    let count = 0;
    for (let i = 0; i < n; i++) {
        const v = src[i];
        if (Number.isNaN(v)) {
            sum = 0;
            count = 0;
            continue;
        }
        sum += v;
        count++;
        if (count > len) {
            sum -= src[i - len];
            count = len;
        }
        if (count === len) out[i] = sum / len;
    }
    return out;
}

export function ema(src: Src, len: number): Float64Array {
    const n = src.length;
    const out = NaNArr(n);
    const k = 2 / (len + 1);
    let prev = NaN;
    let seed = 0;
    let seen = 0;
    for (let i = 0; i < n; i++) {
        const v = src[i];
        if (Number.isNaN(v)) continue;
        if (seen < len) {
            seed += v;
            seen++;
            if (seen === len) {
                prev = seed / len;
                out[i] = prev;
            }
            continue;
        }
        prev = v * k + prev * (1 - k);
        out[i] = prev;
    }
    return out;
}

/** Wilder's moving average (Pine `ta.rma`). */
export function rma(src: Src, len: number): Float64Array {
    const n = src.length;
    const out = NaNArr(n);
    const a = 1 / len;
    let prev = NaN;
    let seed = 0;
    let seen = 0;
    for (let i = 0; i < n; i++) {
        const v = src[i];
        if (Number.isNaN(v)) continue;
        if (seen < len) {
            seed += v;
            seen++;
            if (seen === len) {
                prev = seed / len;
                out[i] = prev;
            }
            continue;
        }
        prev = a * v + (1 - a) * prev;
        out[i] = prev;
    }
    return out;
}

export function wma(src: Src, len: number): Float64Array {
    const n = src.length;
    const out = NaNArr(n);
    const denom = (len * (len + 1)) / 2;
    for (let i = len - 1; i < n; i++) {
        let s = 0;
        for (let j = 0; j < len; j++) s += src[i - j] * (len - j);
        out[i] = s / denom;
    }
    return out;
}

export function hma(src: Src, len: number): Float64Array {
    const half = wma(src, Math.max(1, Math.floor(len / 2)));
    const full = wma(src, len);
    const diff = new Float64Array(src.length);
    for (let i = 0; i < src.length; i++) diff[i] = 2 * half[i] - full[i];
    return wma(diff, Math.max(1, Math.round(Math.sqrt(len))));
}

export function ma(kind: string, src: Src, len: number): Float64Array {
    switch (kind) {
        case 'EMA':
            return ema(src, len);
        case 'RMA':
            return rma(src, len);
        case 'WMA':
            return wma(src, len);
        case 'HMA':
            return hma(src, len);
        default:
            return sma(src, len);
    }
}

export function stdev(src: Src, len: number): Float64Array {
    const n = src.length;
    const out = NaNArr(n);
    let sum = 0;
    let sum2 = 0;
    for (let i = 0; i < n; i++) {
        const v = src[i];
        sum += v;
        sum2 += v * v;
        if (i >= len) {
            const o = src[i - len];
            sum -= o;
            sum2 -= o * o;
        }
        if (i >= len - 1) {
            const m = sum / len;
            out[i] = Math.sqrt(Math.max(0, sum2 / len - m * m));
        }
    }
    return out;
}

export function highest(src: Src, len: number): Float64Array {
    const n = src.length;
    const out = NaNArr(n);
    const dq: number[] = [];
    for (let i = 0; i < n; i++) {
        while (dq.length && src[dq[dq.length - 1]] <= src[i]) dq.pop();
        dq.push(i);
        if (dq[0] <= i - len) dq.shift();
        if (i >= len - 1) out[i] = src[dq[0]];
    }
    return out;
}

export function lowest(src: Src, len: number): Float64Array {
    const n = src.length;
    const out = NaNArr(n);
    const dq: number[] = [];
    for (let i = 0; i < n; i++) {
        while (dq.length && src[dq[dq.length - 1]] >= src[i]) dq.pop();
        dq.push(i);
        if (dq[0] <= i - len) dq.shift();
        if (i >= len - 1) out[i] = src[dq[0]];
    }
    return out;
}

export function change(src: Src, len = 1): Float64Array {
    const out = NaNArr(src.length);
    for (let i = len; i < src.length; i++) out[i] = src[i] - src[i - len];
    return out;
}

export function roc(src: Src, len: number): Float64Array {
    const out = NaNArr(src.length);
    for (let i = len; i < src.length; i++) out[i] = (100 * (src[i] - src[i - len])) / src[i - len];
    return out;
}

export function rsi(src: Src, len: number): Float64Array {
    const n = src.length;
    const up = new Float64Array(n).fill(NaN);
    const dn = new Float64Array(n).fill(NaN);
    for (let i = 1; i < n; i++) {
        const d = src[i] - src[i - 1];
        up[i] = Math.max(d, 0);
        dn[i] = Math.max(-d, 0);
    }
    const au = rma(up, len);
    const ad = rma(dn, len);
    const out = NaNArr(n);
    for (let i = 0; i < n; i++) {
        if (Number.isNaN(au[i])) continue;
        out[i] = ad[i] === 0 ? 100 : au[i] === 0 ? 0 : 100 - 100 / (1 + au[i] / ad[i]);
    }
    return out;
}

export function trueRange(high: Src, low: Src, close: Src): Float64Array {
    const n = high.length;
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        if (i === 0) out[i] = high[i] - low[i];
        else out[i] = Math.max(high[i] - low[i], Math.abs(high[i] - close[i - 1]), Math.abs(low[i] - close[i - 1]));
    }
    return out;
}

export function atr(high: Src, low: Src, close: Src, len: number): Float64Array {
    return rma(trueRange(high, low, close), len);
}

export function bb(src: Src, len: number, mult: number): { basis: Float64Array; upper: Float64Array; lower: Float64Array } {
    const basis = sma(src, len);
    const sd = stdev(src, len);
    const upper = new Float64Array(src.length);
    const lower = new Float64Array(src.length);
    for (let i = 0; i < src.length; i++) {
        upper[i] = basis[i] + mult * sd[i];
        lower[i] = basis[i] - mult * sd[i];
    }
    return { basis, upper, lower };
}

export function keltner(high: Src, low: Src, close: Src, len: number, mult: number) {
    const basis = ema(close, len);
    const a = atr(high, low, close, len);
    const upper = new Float64Array(close.length);
    const lower = new Float64Array(close.length);
    for (let i = 0; i < close.length; i++) {
        upper[i] = basis[i] + mult * a[i];
        lower[i] = basis[i] - mult * a[i];
    }
    return { basis, upper, lower };
}

export function macd(src: Src, fast: number, slow: number, signal: number) {
    const f = ema(src, fast);
    const s = ema(src, slow);
    const line = new Float64Array(src.length);
    for (let i = 0; i < src.length; i++) line[i] = f[i] - s[i];
    const sig = ema(line, signal);
    const hist = new Float64Array(src.length);
    for (let i = 0; i < src.length; i++) hist[i] = line[i] - sig[i];
    return { macd: line, signal: sig, hist };
}

export function stoch(close: Src, high: Src, low: Src, len: number): Float64Array {
    const hh = highest(high, len);
    const ll = lowest(low, len);
    const out = NaNArr(close.length);
    for (let i = 0; i < close.length; i++) {
        const r = hh[i] - ll[i];
        if (!Number.isNaN(r)) out[i] = r === 0 ? 50 : (100 * (close[i] - ll[i])) / r;
    }
    return out;
}

/** Directional movement: +DI, -DI, ADX (Pine `ta.dmi`). */
export function dmi(high: Src, low: Src, close: Src, diLen: number, adxLen: number) {
    const n = high.length;
    const plusDM = new Float64Array(n);
    const minusDM = new Float64Array(n);
    for (let i = 1; i < n; i++) {
        const up = high[i] - high[i - 1];
        const down = low[i - 1] - low[i];
        plusDM[i] = up > down && up > 0 ? up : 0;
        minusDM[i] = down > up && down > 0 ? down : 0;
    }
    const tr = rma(trueRange(high, low, close), diLen);
    const p = rma(plusDM, diLen);
    const m = rma(minusDM, diLen);
    const plus = NaNArr(n);
    const minus = NaNArr(n);
    const dx = NaNArr(n);
    for (let i = 0; i < n; i++) {
        if (Number.isNaN(tr[i]) || tr[i] === 0) continue;
        plus[i] = (100 * p[i]) / tr[i];
        minus[i] = (100 * m[i]) / tr[i];
        const s = plus[i] + minus[i];
        dx[i] = s === 0 ? 0 : (100 * Math.abs(plus[i] - minus[i])) / s;
    }
    return { plus, minus, adx: rma(dx, adxLen) };
}

/** Supertrend: line + direction (-1 = up trend, 1 = down trend, Pine convention). */
export function supertrend(high: Src, low: Src, close: Src, factor: number, atrLen: number) {
    const n = close.length;
    const a = atr(high, low, close, atrLen);
    const line = NaNArr(n);
    const dir = NaNArr(n);
    let prevUpper = NaN;
    let prevLower = NaN;
    let prevDir = 1;
    let prevLine = NaN;
    for (let i = 0; i < n; i++) {
        if (Number.isNaN(a[i])) continue;
        const mid = (high[i] + low[i]) / 2;
        let upper = mid + factor * a[i];
        let lower = mid - factor * a[i];
        const pc = i > 0 ? close[i - 1] : close[i];
        lower = !Number.isNaN(prevLower) && (lower > prevLower || pc < prevLower) ? lower : Number.isNaN(prevLower) ? lower : prevLower;
        upper = !Number.isNaN(prevUpper) && (upper < prevUpper || pc > prevUpper) ? upper : Number.isNaN(prevUpper) ? upper : prevUpper;
        let d: number;
        if (Number.isNaN(prevLine)) d = 1;
        else if (prevLine === prevUpper) d = close[i] > upper ? -1 : 1;
        else d = close[i] < lower ? 1 : -1;
        const st = d === -1 ? lower : upper;
        line[i] = st;
        dir[i] = d;
        prevUpper = upper;
        prevLower = lower;
        prevDir = d;
        prevLine = st;
    }
    void prevDir;
    return { line, dir };
}

export function donchian(high: Src, low: Src, len: number) {
    const upper = highest(high, len);
    const lower = lowest(low, len);
    const mid = new Float64Array(high.length);
    for (let i = 0; i < high.length; i++) mid[i] = (upper[i] + lower[i]) / 2;
    return { upper, lower, mid };
}

/** Commodity Channel Index. */
export function cci(src: Src, len: number): Float64Array {
    const n = src.length;
    const m = sma(src, len);
    const out = NaNArr(n);
    for (let i = len - 1; i < n; i++) {
        let dev = 0;
        for (let j = 0; j < len; j++) dev += Math.abs(src[i - j] - m[i]);
        dev /= len;
        out[i] = dev === 0 ? 0 : (src[i] - m[i]) / (0.015 * dev);
    }
    return out;
}

/** Rolling VWAP over `len` bars (session-free, works on crypto). */
export function vwma(src: Src, volume: Src, len: number): Float64Array {
    const pv = new Float64Array(src.length);
    for (let i = 0; i < src.length; i++) pv[i] = src[i] * volume[i];
    const a = sma(pv, len);
    const b = sma(volume, len);
    const out = new Float64Array(src.length);
    for (let i = 0; i < src.length; i++) out[i] = a[i] / b[i];
    return out;
}

/** Z-score of `src` over `len`. */
export function zscore(src: Src, len: number): Float64Array {
    const m = sma(src, len);
    const sd = stdev(src, len);
    const out = new Float64Array(src.length);
    for (let i = 0; i < src.length; i++) out[i] = sd[i] === 0 ? 0 : (src[i] - m[i]) / sd[i];
    return out;
}

export const crossover = (a: Src, b: Src | number, i: number): boolean => {
    if (i < 1) return false;
    const b0 = typeof b === 'number' ? b : b[i];
    const b1 = typeof b === 'number' ? b : b[i - 1];
    return a[i] > b0 && a[i - 1] <= b1;
};

export const crossunder = (a: Src, b: Src | number, i: number): boolean => {
    if (i < 1) return false;
    const b0 = typeof b === 'number' ? b : b[i];
    const b1 = typeof b === 'number' ? b : b[i - 1];
    return a[i] < b0 && a[i - 1] >= b1;
};

export const cross = (a: Src, b: Src | number, i: number): boolean => crossover(a, b, i) || crossunder(a, b, i);
