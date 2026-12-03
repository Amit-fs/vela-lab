// Local UI server: static app + live search status + TradingView actions. Binds to 127.0.0.1 only.
import { createServer } from 'node:http';
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { P, UI_DIR, readConfig } from './paths';
import { status } from './daemon';
import { tvShow } from './tv';

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2' };

export function serve(): void {
    const cfg = readConfig();
    const server = createServer(async (req, res) => {
        const url = new URL(req.url ?? '/', 'http://x');
        const json = (o: unknown, code = 200) => {
            res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
            res.end(JSON.stringify(o));
        };
        try {
            if (url.pathname === '/api/status') return json(await status());
            if (url.pathname === '/leaderboard.json') {
                if (!existsSync(P.leaderboard)) return json({ error: 'no leaderboard yet' }, 404);
                res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
                return createReadStream(P.leaderboard).pipe(res);
            }
            if (url.pathname === '/api/log') {
                const t = existsSync(P.log) ? readFileSync(P.log, 'utf8').split('\n').slice(-200).join('\n') : '';
                res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
                return res.end(t);
            }
            if (url.pathname === '/api/tv/show' && req.method === 'POST') {
                // Only accept same-origin calls (blocks other websites from driving the chart).
                const origin = req.headers.origin;
                if (origin && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) return json({ ok: false, error: 'forbidden' }, 403);
                const c = readConfig();
                if (!c.tradingview.enabled) return json({ ok: false, error: 'TradingView not connected — run `vela-lab tv`' });
                const shown = await tvShow(c.tradingview.port, url.searchParams.get('symbol') ?? '', url.searchParams.get('tf') ?? '240');
                return json({ ok: true, shown });
            }
            let file = normalize(join(UI_DIR, decodeURIComponent(url.pathname)));
            if (!file.startsWith(UI_DIR) || !existsSync(file) || statSync(file).isDirectory()) file = join(UI_DIR, 'index.html');
            res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
            createReadStream(file).pipe(res);
        } catch (e) {
            json({ ok: false, error: (e as Error).message }, 500);
        }
    });
    let port = cfg.port;
    server.on('error', (e: NodeJS.ErrnoException) => {
        if (e.code === 'EADDRINUSE' && port < cfg.port + 20) server.listen(++port, '127.0.0.1');
        else throw e;
    });
    server.on('listening', () => {
        writeFileSync(P.serverPid + '.json', JSON.stringify({ port }));
        console.log(`[${new Date().toISOString()}] UI on http://127.0.0.1:${port}`);
    });
    server.listen(port, '127.0.0.1');
}
