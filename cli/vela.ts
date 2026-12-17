// LuxAlgo Vela (vela.luxalgo.com) bridge over the Chrome DevTools Protocol.
// Vela Lab opens a SEPARATE Chrome profile (~/.vela-lab/chrome-profile) with a debugging port —
// Chrome 136+ refuses remote debugging on the default profile. The user signs in to Vela there once.
// Drives Quant's `/loop` ("Backtest strategies until one meets your goals") and reads the result.
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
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

interface Browser {
    name: string;
    exe: string[];
    /** Chromium user-data dir (holds "Local State" and profile folders). */
    data: string;
}

const HOME_DIR = homedir();
const LAD = process.env.LOCALAPPDATA ?? '';
const PF = [process.env.PROGRAMFILES ?? 'C:\\Program Files', process.env['PROGRAMFILES(X86)'] ?? '', LAD].filter(Boolean);
const mac = (app: string, data: string): Browser => ({
    name: app,
    exe: [`/Applications/${app}.app/Contents/MacOS/${app}`, join(HOME_DIR, `Applications/${app}.app/Contents/MacOS/${app}`)],
    data: join(HOME_DIR, 'Library/Application Support', data),
});
const win = (name: string, rel: string, exe: string): Browser => ({ name, exe: PF.map((d) => join(d, rel, 'Application', exe)), data: join(LAD, rel, 'User Data') });
const lin = (name: string, exe: string[], data: string): Browser => ({ name, exe, data: join(HOME_DIR, '.config', data) });

export const BROWSERS: Browser[] =
    process.platform === 'darwin'
        ? [
              mac('Google Chrome', 'Google/Chrome'),
              mac('Dia', 'Dia/User Data'),
              mac('Brave Browser', 'BraveSoftware/Brave-Browser'),
              mac('Microsoft Edge', 'Microsoft Edge'),
              mac('Arc', 'Arc/User Data'),
              mac('Chromium', 'Chromium'),
              mac('Vivaldi', 'Vivaldi'),
          ]
        : process.platform === 'win32'
          ? [win('Google Chrome', 'Google\\Chrome', 'chrome.exe'), win('Brave', 'BraveSoftware\\Brave-Browser', 'brave.exe'), win('Microsoft Edge', 'Microsoft\\Edge', 'msedge.exe'), win('Chromium', 'Chromium', 'chrome.exe')]
          : [
                lin('Google Chrome', ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'], 'google-chrome'),
                lin('Chromium', ['/usr/bin/chromium', '/usr/bin/chromium-browser'], 'chromium'),
                lin('Brave', ['/usr/bin/brave-browser'], 'BraveSoftware/Brave-Browser'),
                lin('Microsoft Edge', ['/usr/bin/microsoft-edge'], 'microsoft-edge'),
            ];

const exeOf = (b: Browser) => b.exe.find((p) => existsSync(p)) ?? null;

function envBrowser(): string | null {
    const env = process.env.VELA_BROWSER;
    if (!env) return null;
    if (existsSync(env) && !env.endsWith('.app')) return env;
    const app = env.endsWith('.app') ? env : `/Applications/${env}.app`;
    const exe = join(app, 'Contents/MacOS', basename(app, '.app'));
    return existsSync(exe) ? exe : null;
}

/** Browser to launch: $VELA_BROWSER, then the one saved by `vela --import`, then Chrome, Dia, Brave, Edge, Arc… */
export function browserPath(saved?: string): string | null {
    return envBrowser() ?? (saved && existsSync(saved) ? saved : null) ?? BROWSERS.map(exeOf).find(Boolean) ?? null;
}

/** Open (or reuse) the Vela Lab browser window on vela.luxalgo.com. */
export async function velaLaunch(port: number, saved?: string): Promise<boolean> {
    if (await debugPortUp(port)) {
        if (!(await velaTarget(port))) await fetch(`http://127.0.0.1:${port}/json/new?${VELA_URL}`, { method: 'PUT' });
        return true;
    }
    const exe = browserPath(saved);
    if (!exe) return false;
    mkdirSync(PROFILE, { recursive: true });
    const args = [`--remote-debugging-port=${port}`, `--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check', VELA_URL];
    spawn(exe, args, { detached: true, stdio: 'ignore' }).unref();
    return true;
}

async function debugPortUp(port: number): Promise<boolean> {
    try {
        return (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000) })).ok;
    } catch {
        return false;
    }
}

function running(exe: string): boolean {
    if (process.platform === 'win32') {
        const r = spawnSync('tasklist', ['/FI', `IMAGENAME eq ${basename(exe)}`], { encoding: 'utf8' });
        return r.stdout?.toLowerCase().includes(basename(exe).toLowerCase()) ?? false;
    }
    // match the browser binary but not our own Vela Lab instance
    const r = spawnSync('ps', ['-axo', 'command='], { encoding: 'utf8' });
    return (r.stdout ?? '').split('\n').some((l) => l.startsWith(exe) && !l.includes(PROFILE));
}

const SKIP = new Set(['Cache', 'Code Cache', 'GPUCache', 'DawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GrShaderCache', 'ShaderCache', 'CacheStorage', 'ScriptCache', 'Crashpad', 'SingletonLock', 'SingletonSocket', 'SingletonCookie', 'LOCK']);

/**
 * Copy an existing browser profile (cookies/logins) into the Vela Lab profile, so the Vela window
 * starts signed in. The same browser must then launch it (cookie keys are per browser), so its path is returned to save.
 */
export async function importProfile(port: number, want?: string, profile?: string): Promise<{ browser: string; exe: string; profile: string }> {
    const found = BROWSERS.filter((b) => exeOf(b) && existsSync(join(b.data, 'Local State')));
    const b = want ? found.find((x) => x.name.toLowerCase().includes(want.toLowerCase())) : found[0];
    if (!b) throw new Error(want ? `No "${want}" browser profile found. Installed: ${found.map((x) => x.name).join(', ') || 'none'}` : 'No Chromium browser profile found (Chrome, Dia, Brave, Edge, Arc…)');
    const exe = exeOf(b)!;
    if (await debugPortUp(port)) throw new Error('Close the Vela Lab browser window first (Cmd+Q / quit it), then retry.');
    if (running(exe)) throw new Error(`Quit ${b.name} completely first (Cmd+Q), then retry — its profile can't be copied while open.`);
    const localState = join(b.data, 'Local State');
    let prof = profile;
    if (!prof) {
        try {
            prof = JSON.parse(readFileSync(localState, 'utf8'))?.profile?.last_used;
        } catch {}
    }
    prof ||= 'Default';
    const src = join(b.data, prof);
    if (!existsSync(src)) throw new Error(`Profile "${prof}" not found in ${b.data}`);
    if (existsSync(PROFILE)) {
        rmSync(PROFILE + '.bak', { recursive: true, force: true });
        renameSync(PROFILE, PROFILE + '.bak');
    }
    mkdirSync(PROFILE, { recursive: true });
    copyFileSync(localState, join(PROFILE, 'Local State'));
    cpSync(src, join(PROFILE, 'Default'), { recursive: true, filter: (p) => !SKIP.has(basename(p)) });
    return { browser: b.name, exe, profile: prof };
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
    /** Strategies Vela should find before its loop stops (best-effort: only if the plan has that field). */
    wanted?: number;
    /** Trade direction (best-effort: only if the plan has that control; the prompt also states it). */
    direction?: 'both' | 'long' | 'short';
}
const LABELS: Record<keyof Omit<VelaCriteria, 'purgedCv' | 'wanted' | 'direction'>, string> = {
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
        .filter(([k, v]) => k in LABELS && v != null)
        .map(([k, v]) => [LABELS[k as keyof typeof LABELS], v]);
    return velaEval(
        port,
        `(async () => {${HELPERS}
        const root = chat();
        // 1) clarifying questions → "Skip all": Quant proceeds with what it already knows (its recommended defaults)
        const anyBtn = (re) => [...root.querySelectorAll('button')].filter((b) => re.test(b.innerText.trim())).pop();
        const skip = btn(/^Skip all$/);
        if (skip && anyBtn(/^(Continue|Send answers|Submit)$/)) { skip.click(); await sleep(2000); }
        // 2) plan form → write our gates, then Execute
        const exec = btn(/^Execute$/);
        if (exec) {
          for (const [label, v] of ${JSON.stringify(fill)}) {
            const el = root.querySelector('input[aria-label="' + label + '"]');
            if (el) setVal(el, v);
            if (label.startsWith('Overfitting')) { const o = root.querySelector('input[aria-label="' + label.replace('in-sample', 'out-of-sample') + '"]'); if (o) setVal(o, v); }
          }
          ${crit.wanted ? `{ const w = [...root.querySelectorAll('input')].find((e) => /strateg(y|ies) to find|number of strategies|strategies wanted/i.test(e.getAttribute('aria-label') || '')); if (w) setVal(w, ${crit.wanted}); }` : ''}
          ${crit.direction && crit.direction !== 'both' ? `{ const want = ${JSON.stringify(crit.direction === 'long' ? 'Long only' : 'Short only')};
            const sel = [...root.querySelectorAll('select')].find((e) => /direction/i.test((e.getAttribute('aria-label') || '') + (e.closest('label')?.innerText || '')));
            const opt = sel && [...sel.options].find((o) => o.text.trim().toLowerCase().startsWith(want.split(' ')[0].toLowerCase()));
            if (sel && opt) setVal(sel, opt.value);
            else { const b = [...root.querySelectorAll('button,[role=radio],[role=tab]')].find((e) => new RegExp('^' + want.split(' ')[0] + '( only)?$', 'i').test(e.innerText.trim())); b?.click(); } }` : ''}
          ${crit.purgedCv ? `const sw = [...root.querySelectorAll('[role=switch],button[aria-pressed],input[type=checkbox]')].find((e) => /Purged/i.test((e.getAttribute('aria-label') || '') + (e.closest('label,div')?.innerText || '')));
          if (sw && !(sw.getAttribute('aria-checked') === 'true' || sw.checked)) { sw.click(); await sleep(300); }` : ''}
          await sleep(500); btn(/^Execute$/)?.click(); await sleep(1500);
        }
        const text = root.innerText;
        const busy = !!document.querySelector('button[aria-label="Stop and keep results"]');
        const tail = text.slice(-6000);
        let phase = 'idle';
        if (anyBtn(/^(Continue|Send answers|Submit)$/)) phase = 'questions';
        else if (btn(/^Execute$/)) phase = 'plan';
        else if (busy) phase = 'running';
        else if (/Backtest loop\\n/.test(text)) phase = 'done';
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
/** Per-side results, when Vela's card shows Long / Short columns (best-effort parse). */
export interface VelaSide {
    pf: number | null;
    net: number | null;
    trades: number | null;
}
export interface VelaSides {
    is: { long?: VelaSide; short?: VelaSide; largestShare?: number | null } | null;
    oos: { long?: VelaSide; short?: VelaSide; largestShare?: number | null } | null;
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
    sides: VelaSides | null;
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
        sides: parseSides(t),
        usage: t.match(/([<\d.]+%)\s*\nof weekly usage/)?.[1] ?? null,
        timeLeft: t.match(/([\d]+ min) left/)?.[1] ?? null,
        url,
    };
}

const n = (s?: string) => {
    const m = s?.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
    return m ? Number(m[0]) : null;
};

/**
 * Long / Short tables in the loop card: a header row with "Long" and "Short" (tab-separated) followed by metric rows,
 * once per window ("In-sample" / "Out-of-sample" heading before it, else first = in-sample). Null when not shown.
 */
export function parseSides(t: string): VelaSides | null {
    const lines = t.split('\n');
    const out: VelaSides = { is: null, oos: null };
    let win: 'is' | 'oos' | null = null;
    for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (/^\s*in[- ]sample\b/i.test(l)) win = 'is';
        else if (/^\s*out[- ]of[- ]sample\b/i.test(l)) win = 'oos';
        const cols = l.split('\t').map((x) => x.trim());
        const li = cols.findIndex((c) => /^long$/i.test(c)),
            si = cols.findIndex((c) => /^short$/i.test(c));
        if (li < 0 || si < 0) continue;
        const w = win ?? (out.is ? 'oos' : 'is');
        if (out[w]) continue;
        const side: Record<'long' | 'short', VelaSide> = { long: { pf: null, net: null, trades: null }, short: { pf: null, net: null, trades: null } };
        let largest: number | null = null,
            gross: number | null = null;
        for (let j = i + 1; j < Math.min(lines.length, i + 40); j++) {
            const r = lines[j].split('\t').map((x) => x.trim());
            if (r.length < 2) {
                if (/sample/i.test(lines[j])) break;
                continue;
            }
            const name = r[0];
            const key = /profit factor/i.test(name) ? 'pf' : /net profit/i.test(name) ? 'net' : /(closed |total )?trades/i.test(name) && !/avg|average|largest/i.test(name) ? 'trades' : null;
            if (key) {
                side.long[key] ??= n(r[li]);
                side.short[key] ??= n(r[si]);
            }
            const all = n(r[1]);
            if (/largest win/i.test(name)) largest = all;
            if (/gross profit/i.test(name)) gross = all;
        }
        out[w] = { ...side, largestShare: largest != null && gross ? (Math.abs(largest) / Math.abs(gross)) * 100 : null };
    }
    return out.is || out.oos ? out : null;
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

/** Send a plain (non-loop) message in the current Quant chat, e.g. the robustness report request. */
export async function velaSend(port: number, text: string): Promise<boolean> {
    return velaEval<boolean>(
        port,
        `(async () => {${HELPERS}
        document.querySelector('[aria-label="Remove backtest loop"]')?.click(); await sleep(400);
        const c = composer(); if (!c) return false;
        c.focus(); setVal(c, ${JSON.stringify(text)}); await sleep(400);
        const send = c.closest('form')?.querySelector('button[type=submit]');
        if (send && !send.disabled) send.click(); else c.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
        await sleep(1500);
        return true;
      })()`,
        30_000,
    );
}

/** Whole text of the current Quant chat. */
export const velaChatText = (port: number) => velaEval<string>(port, `(document.querySelector('[data-testid=quant-chat]') || document.body).innerText`);

/** Quant still writing (any stop/cancel button shown)? */
export const velaBusy = (port: number) =>
    velaEval<boolean>(port, `!!document.querySelector('button[aria-label="Stop and keep results"],button[aria-label="Stop"],button[aria-label="Stop generating"],button[aria-label="Cancel"]')`);
