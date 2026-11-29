const path = require('node:path');
const esbuild = require('esbuild');
const root = path.resolve(__dirname, '..');
for (const [entry, output] of [['src/plugin.ts', 'runtime.js'], ['src/worker.ts', 'scan-worker.js']]) {
  esbuild.buildSync({
    entryPoints: [path.join(root, entry)], outfile: path.join(root, output),
    bundle: true, platform: 'node', format: 'cjs', target: 'node18', external: ['hydrooj'],
    tsconfigRaw: { compilerOptions: { experimentalDecorators: true } },
    sourcemap: 'external', legalComments: 'external',
  });
}
