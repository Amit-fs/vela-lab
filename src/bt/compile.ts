// Turn user-written JavaScript into a StrategyDef. The source is the BODY of a module that
// must `return { name, params, onBar(ctx) { … } }` — see USER_TEMPLATE.
import type { StrategyDef } from './strategy';
import * as ta from './ta';

export const USER_TEMPLATE = `// Custom strategy — plain JavaScript. Return a strategy definition.
// ctx.d.{open,high,low,close,volume,time}[i], ctx.i, ctx.p (params), ctx.position
// ctx.ta.{sma,ema,rma,wma,hma,rsi,atr,bb,macd,stoch,dmi,supertrend,donchian,keltner,highest,lowest,...}
// ctx.entry(id, 'long'|'short', {qty, limit, stop, comment})
// ctx.exit(id, fromEntry, {stop, limit, lossPct, profitPct, loss, profit, trailOffsetPct, qtyPercent})
// ctx.close(entryId) · ctx.closeAll() · ctx.cancel(id) · ctx.plot(name, value, {color, overlay})
return {
  name: 'EMA cross + RSI filter',
  params: [
    { key: 'fast', type: 'int', default: 9,  min: 3,  max: 50,  step: 1 },
    { key: 'slow', type: 'int', default: 21, min: 10, max: 200, step: 5 },
    { key: 'rsiMax', type: 'int', default: 70, min: 50, max: 90, step: 5 },
    { key: 'slPct', type: 'float', default: 2, min: 0.5, max: 8, step: 0.5 },
    { key: 'tpPct', type: 'float', default: 4, min: 1, max: 20, step: 1 },
  ],
  onBar(ctx) {
    const { d, i, p } = ctx;
    const fast = ctx.ta.ema(d.close, p.fast);
    const slow = ctx.ta.ema(d.close, p.slow);
    const rsi = ctx.ta.rsi(d.close, 14);
    ctx.plot('Fast', fast[i], { color: '#f0b90b' });
    ctx.plot('Slow', slow[i], { color: '#2962ff' });
    if (ctx.crossover(fast, slow) && rsi[i] < p.rsiMax) ctx.entry('Long', 'long');
    if (ctx.crossunder(fast, slow)) ctx.close('Long', 'Cross down');
    ctx.exit('Bracket', 'Long', { lossPct: p.slPct, profitPct: p.tpPct });
  },
};`;

export function compileStrategy(source: string, id = 'custom'): StrategyDef {
    // eslint-disable-next-line no-new-func
    const factory = new Function('ta', 'Math', source) as (t: typeof ta, m: Math) => Partial<StrategyDef>;
    const def = factory(ta, Math);
    if (!def || typeof def.onBar !== 'function') throw new Error('The script must return an object with an onBar(ctx) function');
    return {
        id,
        name: def.name ?? 'Custom strategy',
        description: def.description,
        overlay: def.overlay ?? true,
        params: (def.params ?? []).map((p) => ({ title: p.key, ...p })),
        settings: def.settings,
        onBar: def.onBar,
    };
}
