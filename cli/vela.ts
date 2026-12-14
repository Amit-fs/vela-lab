// LuxAlgo Vela (vela.luxalgo.com) bridge over the Chrome DevTools Protocol.
// Vela Lab opens a SEPARATE Chrome profile (~/.vela-lab/chrome-profile) with a debugging port —
// Chrome 136+ refuses remote debugging on the default profile. The user signs in to Vela there once.
// Drives Quant's `/loop` ("Backtest strategies until one meets your goals") and reads the result.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import WebSocket from 'ws';
import { HOME } from './paths';

export const VELA_URL = 'https://vela.luxalgo.com/chart';
export const PROFILE = join(HOME, 'chrome-profile');

interface Target {
    type: string;
    url: string;
    webSocketDebuggerUrl?: string;
}

export async function velaTarget(port: number): Promise<Target | null> {
    const r = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) });
    const list = (await r.json()) as Target[];
    return list.find((t) => t.type === 'page' && /vela\.luxalgo\.com/.test(t.url)) ?? null;
}
export async function velaConnected(port: number): Promise<boolean> {
    try {
        return !!(await velaTarget(port));
    } catch {
        return false;
    }
}

const MAC_APPS = ['Google Chrome', 'Dia', 'Brave Browser', 'Microsoft Edge', 'Arc', 'Chromium', 'Vivaldi', 'Opera'];

/** Path of a Chromium-based browser: $VELA_BROWSER first, then Chrome, Dia, Brave, Edge, Arc, Chromium… */
export function browserPath(): string | null {
    const env = process.env.VELA_BROWSER;
    if (env) {
        if (existsSync(env) && !env.endsWith('.app')) return env;
        const app = env.endsWith('.app') ? env : `/Applications/${env}.app`;
        const name = basename(app, '.app');
        const exe = join(app, 'Contents/MacOS', name);
        if (existsSync(exe)) return exe;
    }
    const H = process.env.HOME ?? '';
    const c =
        process.platform === 'darwin'
            ? MAC_APPS.flatMap((a) => [`/Applications/${a}.app/Contents/MacOS/${a}`, join(H, `Applications/${a}.app/Contents/MacOS/${a}`)])
            : process.platform === 'win32'
              ? [process.env.PROGRAMFILES ?? 'C:\\Program Files', process.env['PROGRAMFILES(X86)'] ?? '', process.env.LOCALAPPDATA ?? ''].filter(Boolean).flatMap((d) => [
                    join(d, 'Google\\Chrome\\Application\\chrome.exe'),
                    join(d, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'),
                    join(d, 'Microsoft\\Edge\\Application\\msedge.exe'),
                    join(d, 'Chromium\\Application\\chrome.exe'),
                ])
              : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/brave-browser', '/usr/bin/microsoft-edge'];
    return c.find((p) => existsSync(p)) ?? null;
}

/** Open (or reuse) the Vela Lab browser window on vela.luxalgo.com. */
export async function velaLaunch(port: number): Promise<boolean> {
    try {
        const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000) });
        if (r.ok) {
            if (!(await velaTarget(port))) await fetch(`http://127.0.0.1:${port}/json/new?${VELA_URL}`, { method: 'PUT' });
            return true;
        }
    } catch {}
    const exe = browserPath();
    if (!exe) return false;
    mkdirSync(PROFILE, { recursive: true });
    const args = [`--remote-debugging-port=${port}`, `--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check', VELA_URL];
    spawn(exe, args, { detached: true, stdio: 'ignore' }).unref();
    return true;
}

export async function velaEval<T = unknown>(port: number, expression: string, timeoutMs = 20_000): Promise<T> {
    const t = await velaTarget(port);
    if (!t?.webSocketDebuggerUrl) throw new Error('Vela is not open. Run `vela-lab vela` and sign in to vela.luxalgo.com.');
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(t.webSocketDebuggerUrl!);
        const timer = setTimeout(() => (ws.terminate(), reject(new Error('CDP timeout'))), timeoutMs);
        ws.on('open', () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true, userGesture: true } })));
        ws.on('message', (m) => {
            const msg = JSON.parse(String(m));
            if (msg.id !== 1) return;
            clearTimeout(timer);
            ws.close();
            if (msg.result?.exceptionDetails) reject(new Error(msg.result.exceptionDetails.exception?.description ?? msg.result.exceptionDetails.text ?? 'eval error'));
            else resolve(msg.result?.result?.value as T);
        });
        ws.on('error', (e) => (clearTimeout(timer), reject(e)));
    });
}

/** Signed in? (the account menu exists only for signed-in users) */
export const velaSignedIn = (port: number) => velaEval<boolean>(port, `!!document.querySelector('[aria-label="Account menu"]') && !/\\bSign in\\b/.test(document.querySelector('header')?.innerText ?? '')`);

/** Plan form criteria, keyed by the aria-labels Vela uses on its loop plan. */
export interface VelaCriteria {
    isSharePct?: number;
    commissionPct?: number;
    slippageTicks?: number;
    minNetIs?: number;
    minNetOos?: number;
    minPfIs?: number;
    minPfOos?: number;
    maxDdIs?: number;
    maxDdOos?: number;
    minTradesIs?: number;
    minTradesOos?: number;
    maxPbo?: number;
    purgedCv?: boolean;
}
const LABELS: Record<keyof Omit<VelaCriteria, 'purgedCv'>, string> = {
    isSharePct: 'In-sample share of the range, in %',
    commissionPct: 'Commission',
    slippageTicks: 'Slippage in ticks',
    minNetIs: 'Net profit %, in-sample minimum',
    minNetOos: 'Net profit %, out-of-sample minimum',
    minPfIs: 'Profit factor, in-sample minimum',
    minPfOos: 'Profit factor, out-of-sample minimum',
    maxDdIs: 'Max drawdown %, in-sample maximum',
    maxDdOos: 'Max drawdown %, out-of-sample maximum',
    minTradesIs: 'Closed trades, in-sample minimum',
    minTradesOos: 'Closed trades, out-of-sample minimum',
    maxPbo: 'Overfitting prob. (PBO), in-sample maximum',
};

const HELPERS = `
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chat = () => document.querySelector('[data-testid=quant-chat]') || document.body;
const composer = () => document.querySelector('[data-testid=quant-composer]');
const setVal = (el, v) => {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, String(v));
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.dispatchEvent(new Event('blur', { bubbles: true }));
};
const btn = (re, root = chat()) => [...root.querySelectorAll('button')].filter((b) => re.test(b.innerText.trim()) && !b.disabled).pop();
`;

/** Open a new Quant chat in loop mode and send the goal. Returns the chat URL. */
export async function velaStartLoop(port: number, prompt: string): Promise<string> {
    return velaEval<string>(
        port,
        `(async () => {${HELPERS}
        const nc = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'New chat');
        if (nc) { nc.click(); await sleep(1200); }
        let c = composer();
        if (!c) { document.querySelector('[aria-label="Quant"]')?.click(); await sleep(1200); c = composer(); }
        if (!c) throw new Error('Quant composer not found');
        if (!document.querySelector('[aria-label="Remove backtest loop"]')) {
          c.focus(); setVal(c, '/'); await sleep(600);
          const list = document.getElementById(c.getAttribute('aria-controls'));
          const opt = list && [...list.querySelectorAll('[role=option]')].find((o) => /-loop$/.test(o.id) || /^\\/loop/.test(o.innerText));
          if (!opt) throw new Error('Vela /loop command not available on this account');
          opt.click(); await sleep(800);
        }
        c = composer(); setVal(c, ${JSON.stringify(prompt)}); await sleep(400);
        const send = c.closest('form')?.querySelector('button[type=submit]');
        if (send && !send.disabled) send.click(); else c.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
        await sleep(2500);
        return location.href;
      })()`,
    );
}

export type VelaPhase = 'questions' | 'plan' | 'running' | 'done' | 'idle' | 'error';

/** One tick of the driver: answers Quant's questions (recommended), fills the plan, presses Execute. */
export async function velaTick(port: number, crit: VelaCriteria): Promise<{ phase: VelaPhase; text: string; url: string }> {
    const fill = Object.entries(crit)
        .filter(([k, v]) => k !== 'purgedCv' && v != null)
        .map(([k, v]) => [LABELS[k as keyof typeof LABELS], v]);
    return velaEval(
        port,
        `(async () => {${HELPERS}
        const root = chat();
        // 1) clarifying questions → pick "Recommended" (else the first option) and continue
        for (let q = 0; q < 6; q++) {
          const next = btn(/^(Continue|Send answers)$/);
          if (!next) break;
          const opts = [...root.querySelectorAll('button,[role=radio]')].filter((e) => /^[A-D]\\n/.test(e.innerText));
          const pick = opts.filter((e) => /Recommended/.test(e.innerText)).pop() || opts[0];
          pick?.click(); await sleep(400); next.click(); await sleep(1200);
        }
        // 2) plan form → write our gates, then Execute
        const exec = btn(/^Execute$/);
        if (exec) {
          for (const [label, v] of ${JSON.stringify(fill)}) {
            const el = root.querySelector('input[aria-label="' + label + '"]');
            if (el) setVal(el, v);
            if (label.startsWith('Overfitting')) { const o = root.querySelector('input[aria-label="' + label.replace('in-sample', 'out-of-sample') + '"]'); if (o) setVal(o, v); }
          }
          ${crit.purgedCv ? `const sw = [...root.querySelectorAll('[role=switch],button[aria-pressed],input[type=checkbox]')].find((e) => /Purged/i.test((e.getAttribute('aria-label') || '') + (e.closest('label,div')?.innerText || '')));
          if (sw && !(sw.getAttribute('aria-checked') === 'true' || sw.checked)) { sw.click(); await sleep(300); }` : ''}
          await sleep(500); btn(/^Execute$/)?.click(); await sleep(1500);
        }
        const text = root.innerText;
        const busy = !!document.querySelector('button[aria-label="Stop and keep results"]');
        const tail = text.slice(-6000);
        let phase = 'idle';
        if (btn(/^(Continue|Send answers)$/)) phase = 'questions';
        else if (btn(/^Execute$/)) phase = 'plan';
        else if (busy) phase = 'running';
        else if (/Backtest loop\n/.test(text)) phase = 'done';
        return { phase, text: tail, url: location.href };
      })()`,
        60_000,
    );
}

/** Stop a running loop in the current chat. */
export const velaStop = (port: number) => velaEval(port, `(() => { const b = document.querySelector('button[aria-label="Stop and keep results"]'); b?.click(); return !!b; })()`);

export interface VelaCriterion {
    name: string;
    op: string;
    target: string;
    is: string;
    isMet: boolean;
    oos: string;
    oosMet: boolean;
}
export interface VelaLoopView {
    status: string;
    running: boolean;
    attempts: number;
    found: number;
    wanted: number;
    best: string | null;
    meets: [number, number] | null;
    description: string | null;
    criteria: VelaCriterion[];
    usage: string | null;
    timeLeft: string | null;
    url: string;
}

/** Parse the loop card Vela renders in the Quant chat. */
export function parseVelaLoop(text: string, url: string, running: boolean): VelaLoopView | null {
    // The loop card: "Backtest loop\n<Status>\n\nA strategy for …" (the plan card has status "Plan").
    const cards = [...text.matchAll(/Backtest loop\n([^\n]+)\n+A strategy for/g)].filter((m) => m[1].trim() !== 'Plan');
    const card = cards.pop();
    if (!card) return null;
    const t = text.slice(card.index);
    const status = card[1].trim();
    const af = t.match(/(\d+)\s*\n\s*attempts? · (\d+)\/(\d+) found/);
    const best = t.match(/(?:Best so far|Found|Winner|Best) · ([^\n]+)/) || t.match(/Score by attempt\n+([^\n]+)\n/);
    const meets = t.match(/Meets (\d+) of (\d+) criteria/);
    const criteria: VelaCriterion[] = [];
    const re = /^(.+?)([≥≤]) ?([\d.,-]+%?)\t([^\n]*)\n(Met|Not met)\n\t([^\n]*)\n(Met|Not met)/gm;
    for (const m of t.matchAll(re)) criteria.push({ name: m[1].trim(), op: m[2], target: m[3], is: m[4].trim(), isMet: m[5] === 'Met', oos: m[6].trim(), oosMet: m[7] === 'Met' });
    const desc = t.match(/criteria\n\n([^\n]{40,})/) || t.match(/out of sample\n\n([^\n]{40,})/i);
    return {
        status,
        running,
        attempts: af ? +af[1] : 0,
        found: af ? +af[2] : 0,
        wanted: af ? +af[3] : 1,
        best: best ? best[1].trim() : null,
        meets: meets ? [+meets[1], +meets[2]] : null,
        description: desc ? desc[1].trim() : null,
        criteria,
        usage: t.match(/([<\d.]+%)\s*\nof weekly usage/)?.[1] ?? null,
        timeLeft: t.match(/([\d]+ min) left/)?.[1] ?? null,
        url,
    };
}

/** Current loop card in the open chat (null when no loop is shown). */
export async function velaReadLoop(port: number): Promise<VelaLoopView | null> {
    const r = await velaEval<{ text: string; url: string; running: boolean }>(
        port,
        `(() => { const c = document.querySelector('[data-testid=quant-chat]') || document.body; return { text: c.innerText, url: location.href, running: !!document.querySelector('button[aria-label="Stop and keep results"]') }; })()`,
    );
    return parseVelaLoop(r.text, r.url, r.running);
}

/** Put the best loop result on the Vela chart ("Add to chart"). */
export const velaAddToChart = (port: number) =>
    velaEval<boolean>(port, `(() => { const b = [...document.querySelectorAll('button')].filter((x) => x.innerText.trim() === 'Add to chart').pop(); b?.click(); return !!b; })()`);
