import type { BacktestResult, Metrics, SideStats } from './types';

const iso = (t?: number) => (t == null ? '' : new Date(t).toISOString().replace('T', ' ').slice(0, 19));
const esc = (v: unknown) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const rows = (r: unknown[][]) => r.map((x) => x.map(esc).join(',')).join('\n');

export function tradesCsv(res: BacktestResult): string {
    const head = ['Trade #', 'Side', 'Entry signal', 'Entry time', 'Entry price', 'Exit signal', 'Exit time', 'Exit price', 'Qty', 'P&L', 'P&L %', 'Commission', 'Run-up', 'Drawdown', 'Bars', 'Cum P&L', 'Open'];
    return rows([head, ...res.trades.map((t, i) => [i + 1, t.side, t.entryComment ?? t.entryId, iso(t.entryTime), t.entryPrice, t.exitComment ?? t.exitId ?? '', iso(t.exitTime), t.exitPrice ?? '', t.qty, t.pnl.toFixed(2), t.pnlPct.toFixed(2), t.commission.toFixed(2), t.maxRunup.toFixed(2), t.maxDrawdown.toFixed(2), t.bars, t.cumPnl?.toFixed(2) ?? '', t.open])]);
}

export function metricsCsv(m: Metrics): string {
    const keys = Object.keys(m.all) as Array<keyof SideStats>;
    const acct = Object.entries(m).filter(([, v]) => typeof v === 'number');
    return rows([['Metric', 'All', 'Long', 'Short'], ...keys.map((k) => [k, m.all[k], m.long[k], m.short[k]]), [], ['Account metric', 'Value'], ...acct]);
}

export function equityCsv(res: BacktestResult): string {
    const out: unknown[][] = [['Time', 'Equity', 'Drawdown', 'Buy & hold', 'Position']];
    for (let i = res.startBar; i <= res.endBar; i++) out.push([iso(res.times[i]), res.equity[i].toFixed(2), res.drawdown[i].toFixed(2), res.buyHold[i].toFixed(2), res.position[i]]);
    return rows(out);
}
