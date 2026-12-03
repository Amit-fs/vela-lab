// Historical klines from Binance's public REST API (no key). Works in browser and Node 18+.
import type { Bar } from './types';

export const TIMEFRAMES: Record<string, { binance: string; ms: number }> = {
    '1': { binance: '1m', ms: 60e3 },
    '5': { binance: '5m', ms: 300e3 },
    '15': { binance: '15m', ms: 900e3 },
    '30': { binance: '30m', ms: 1800e3 },
    '60': { binance: '1h', ms: 3600e3 },
    '120': { binance: '2h', ms: 7200e3 },
    '240': { binance: '4h', ms: 14400e3 },
    '720': { binance: '12h', ms: 43200e3 },
    '1D': { binance: '1d', ms: 86400e3 },
    '1W': { binance: '1w', ms: 604800e3 },
};

export async function fetchBinanceBars(symbol: string, timeframe: string, count: number, opts: { endTime?: number; base?: string; signal?: AbortSignal } = {}): Promise<Bar[]> {
    const tf = TIMEFRAMES[timeframe];
    if (!tf) throw new Error(`Unsupported timeframe ${timeframe}`);
    const base = opts.base ?? 'https://api.binance.com';
    const out: Bar[] = [];
    let end = opts.endTime;
    while (out.length < count) {
        const limit = Math.min(1000, count - out.length);
        const url = `${base}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${tf.binance}&limit=${limit}${end ? `&endTime=${end}` : ''}`;
        const res = await fetch(url, { signal: opts.signal });
        if (!res.ok) throw new Error(`Binance ${res.status}: ${await res.text()}`);
        const rows = (await res.json()) as Array<[number, string, string, string, string, string]>;
        if (!rows.length) break;
        const bars = rows.map((r) => ({ time: r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5] }));
        out.unshift(...bars);
        end = bars[0].time - 1;
        if (rows.length < limit) break;
    }
    // dedupe + sort
    const seen = new Set<number>();
    return out.filter((b) => (seen.has(b.time) ? false : (seen.add(b.time), true))).sort((a, b) => a.time - b.time);
}

/** Parse a CSV with columns time/date, open, high, low, close[, volume]. */
export function parseCsvBars(text: string): Bar[] {
    const lines = text.trim().split(/\r?\n/);
    const head = lines[0].toLowerCase().split(/[,;\t]/).map((s) => s.trim());
    const col = (names: string[]) => head.findIndex((h) => names.includes(h));
    const ti = col(['time', 'date', 'timestamp', 'datetime', 'open time']);
    const oi = col(['open', 'o']);
    const hi = col(['high', 'h']);
    const li = col(['low', 'l']);
    const ci = col(['close', 'c']);
    const vi = col(['volume', 'vol', 'v']);
    if ([ti, oi, hi, li, ci].some((x) => x < 0)) throw new Error('CSV needs time, open, high, low, close columns');
    return lines
        .slice(1)
        .map((ln) => ln.split(/[,;\t]/))
        .map((c) => {
            const raw = c[ti].trim();
            const num = Number(raw);
            const time = Number.isFinite(num) ? (num < 1e11 ? num * 1000 : num) : Date.parse(raw);
            return { time, open: +c[oi], high: +c[hi], low: +c[li], close: +c[ci], volume: vi >= 0 ? +c[vi] : 0 };
        })
        .filter((b) => Number.isFinite(b.time) && Number.isFinite(b.close))
        .sort((a, b) => a.time - b.time);
}
