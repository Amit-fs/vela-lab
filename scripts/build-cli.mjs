// Bundles the CLI + search daemon into self-contained ESM files under bin/ (no runtime deps).
import { build } from 'esbuild';
import { readFileSync, rmSync } from 'node:fs';
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const common = {
    define: { __VERSION__: JSON.stringify(version) },
    bundle: true, platform: 'node', format: 'esm', target: 'node18', external: ['bufferutil', 'utf-8-validate'],
    banner: { js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
};
await build({ ...common, entryPoints: ['cli/main.ts'], outfile: 'bin/vela-lab.mjs' });
await build({ ...common, entryPoints: ['scripts/search.ts'], outfile: 'bin/search.mjs' });
await build({ ...common, entryPoints: ['scripts/velaloop.ts'], outfile: 'bin/loop.mjs' });
for (const f of ['leaderboard.json', 'magnifier.json']) rmSync('dist/' + f, { force: true });
console.log('built bin/vela-lab.mjs, bin/search.mjs, bin/loop.mjs');
