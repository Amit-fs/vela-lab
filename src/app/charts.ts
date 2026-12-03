// Small canvas charts for the tester panel (equity, drawdown, Monte Carlo bands, bars, heatmap).

export interface LineSpec {
    values: ArrayLike<number>;
    color: string;
    width?: number;
    fill?: string; // area fill down to `baseline`
    baseline?: number;
    dash?: number[];
    label?: string;
}

export interface ChartSpec {
    x?: ArrayLike<number>; // times (ms) or indices
    lines: LineSpec[];
    bars?: { values: ArrayLike<number>; up: string; down: string; label?: string };
    yFormat?: (v: number) => string;
    xFormat?: (v: number) => string;
    zeroLine?: boolean;
}

const css = (el: Element, v: string, fb: string) => getComputedStyle(el).getPropertyValue(v).trim() || fb;

export function drawChart(canvas: HTMLCanvasElement, spec: ChartSpec): void {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const g = canvas.getContext('2d')!;
    g.scale(dpr, dpr);
    g.clearRect(0, 0, w, h);
    const text = css(canvas, '--muted', '#888');
    const grid = css(canvas, '--grid', 'rgba(128,128,128,.15)');
    const pad = { l: 8, r: 64, t: 8, b: 20 };
    const series = [...spec.lines.map((l) => l.values), ...(spec.bars ? [spec.bars.values] : [])];
    const n = Math.max(0, ...series.map((s) => s.length));
    if (!n) return;
    let lo = Infinity;
    let hi = -Infinity;
    for (const s of series) for (let i = 0; i < s.length; i++) if (Number.isFinite(s[i])) ((lo = Math.min(lo, s[i])), (hi = Math.max(hi, s[i])));
    if (spec.zeroLine || spec.bars) ((lo = Math.min(lo, 0)), (hi = Math.max(hi, 0)));
    if (!Number.isFinite(lo)) return;
    if (hi === lo) ((hi += 1), (lo -= 1));
    const m = (hi - lo) * 0.06;
    hi += m;
    lo -= m;
    const X = (i: number) => pad.l + (i / Math.max(1, n - 1)) * (w - pad.l - pad.r);
    const Y = (v: number) => pad.t + ((hi - v) / (hi - lo)) * (h - pad.t - pad.b);
    const fy = spec.yFormat ?? ((v: number) => fmtNum(v));
    g.font = '11px system-ui, sans-serif';
    g.fillStyle = text;
    g.strokeStyle = grid;
    g.lineWidth = 1;
    for (let k = 0; k <= 4; k++) {
        const v = lo + ((hi - lo) * k) / 4;
        const y = Math.round(Y(v)) + 0.5;
        g.beginPath();
        g.moveTo(pad.l, y);
        g.lineTo(w - pad.r, y);
        g.stroke();
        g.fillText(fy(v), w - pad.r + 6, y + 4);
    }
    if (spec.x && spec.xFormat) {
        for (let k = 0; k <= 4; k++) {
            const i = Math.round(((n - 1) * k) / 4);
            const label = spec.xFormat(spec.x[i]);
            const tw = g.measureText(label).width;
            g.fillText(label, Math.min(w - pad.r - tw, Math.max(pad.l, X(i) - tw / 2)), h - 5);
        }
    }
    if (spec.zeroLine || spec.bars) {
        g.strokeStyle = text;
        g.globalAlpha = 0.4;
        g.beginPath();
        g.moveTo(pad.l, Y(0));
        g.lineTo(w - pad.r, Y(0));
        g.stroke();
        g.globalAlpha = 1;
    }
    if (spec.bars) {
        const bw = Math.max(1, ((w - pad.l - pad.r) / n) * 0.7);
        const b = spec.bars.values;
        for (let i = 0; i < b.length; i++) {
            if (!Number.isFinite(b[i])) continue;
            g.fillStyle = b[i] >= 0 ? spec.bars.up : spec.bars.down;
            const y0 = Y(0);
            const y1 = Y(b[i]);
            g.fillRect(X(i) - bw / 2, Math.min(y0, y1), bw, Math.max(1, Math.abs(y1 - y0)));
        }
    }
    for (const l of spec.lines) {
        const v = l.values;
        if (l.fill) {
            g.fillStyle = l.fill;
            g.beginPath();
            let started = false;
            let lastX = 0;
            let firstX = 0;
            for (let i = 0; i < v.length; i++) {
                if (!Number.isFinite(v[i])) continue;
                if (!started) {
                    firstX = X(i);
                    g.moveTo(firstX, Y(l.baseline ?? 0));
                    started = true;
                }
                g.lineTo(X(i), Y(v[i]));
                lastX = X(i);
            }
            g.lineTo(lastX, Y(l.baseline ?? 0));
            g.closePath();
            g.fill();
        }
        g.strokeStyle = l.color;
        g.lineWidth = l.width ?? 1.5;
        g.setLineDash(l.dash ?? []);
        g.beginPath();
        let pen = false;
        for (let i = 0; i < v.length; i++) {
            if (!Number.isFinite(v[i])) {
                pen = false;
                continue;
            }
            if (pen) g.lineTo(X(i), Y(v[i]));
            else g.moveTo(X(i), Y(v[i]));
            pen = true;
        }
        g.stroke();
        g.setLineDash([]);
    }
    // legend
    let lx = pad.l + 6;
    for (const l of [...spec.lines.filter((x) => x.label), ...(spec.bars?.label ? [{ label: spec.bars.label, color: spec.bars.up }] : [])]) {
        g.fillStyle = l.color;
        g.fillRect(lx, pad.t + 4, 10, 3);
        g.fillStyle = text;
        g.fillText(l.label!, lx + 14, pad.t + 9);
        lx += g.measureText(l.label!).width + 30;
    }
}

/** 2-D heatmap of an objective over two parameters. */
export function drawHeatmap(canvas: HTMLCanvasElement, xs: Array<string | number>, ys: Array<string | number>, z: number[][], xLabel: string, yLabel: string): void {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const g = canvas.getContext('2d')!;
    g.scale(dpr, dpr);
    g.clearRect(0, 0, w, h);
    const pad = { l: 56, r: 10, t: 10, b: 36 };
    const cw = (w - pad.l - pad.r) / xs.length;
    const ch = (h - pad.t - pad.b) / ys.length;
    const flat = z.flat().filter(Number.isFinite);
    const lo = Math.min(...flat);
    const hi = Math.max(...flat);
    const text = css(canvas, '--muted', '#888');
    g.font = '10px system-ui, sans-serif';
    for (let yi = 0; yi < ys.length; yi++)
        for (let xi = 0; xi < xs.length; xi++) {
            const v = z[yi]?.[xi];
            if (!Number.isFinite(v)) continue;
            const t = hi === lo ? 0.5 : (v - lo) / (hi - lo);
            // red → amber → green
            const r = t < 0.5 ? 220 : Math.round(220 - (t - 0.5) * 2 * 180);
            const gr = t < 0.5 ? Math.round(60 + t * 2 * 140) : 200;
            g.fillStyle = `rgb(${r},${gr},70)`;
            g.fillRect(pad.l + xi * cw, pad.t + (ys.length - 1 - yi) * ch, Math.ceil(cw), Math.ceil(ch));
        }
    g.fillStyle = text;
    const stepX = Math.ceil(xs.length / 10);
    xs.forEach((x, i) => i % stepX === 0 && g.fillText(String(x), pad.l + i * cw + 2, h - pad.b + 14));
    const stepY = Math.ceil(ys.length / 8);
    ys.forEach((y, i) => i % stepY === 0 && g.fillText(String(y), 4, pad.t + (ys.length - 1 - i) * ch + ch / 2 + 4));
    g.fillText(xLabel, w / 2, h - 4);
    g.save();
    g.translate(12, h / 2);
    g.rotate(-Math.PI / 2);
    g.fillText(yLabel, 0, 0);
    g.restore();
}

export function fmtNum(v: number, digits = 2): string {
    if (!Number.isFinite(v)) return v === Infinity ? '∞' : '—';
    const a = Math.abs(v);
    if (a >= 1e9) return (v / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (a >= 1e4) return (v / 1e3).toFixed(1) + 'K';
    return v.toFixed(digits);
}

export const fmtDate = (t: number): string => {
    const d = new Date(t);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
};
export const fmtDateTime = (t: number): string => new Date(t).toISOString().replace('T', ' ').slice(0, 16);
