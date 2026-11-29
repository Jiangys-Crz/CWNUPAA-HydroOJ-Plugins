const path = require('node:path');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
esbuild.buildSync({
  entryPoints: [path.join(root, 'src/plugin.ts')],
  outfile: path.join(root, 'runtime.js'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  external: ['hydrooj'],
  tsconfigRaw: { compilerOptions: { experimentalDecorators: true } },
  sourcemap: 'external',
  legalComments: 'external',
});

esbuild.buildSync({
  entryPoints: [path.join(root, 'src/worker.ts')],
  outfile: path.join(root, 'token-worker.js'),
  bundle: true, platform: 'node', format: 'cjs', target: 'node18',
  sourcemap: 'external', legalComments: 'external',
});
