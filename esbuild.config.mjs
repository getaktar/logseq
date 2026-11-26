import { copyFileSync, mkdirSync } from 'node:fs';

import esbuild from 'esbuild';

const production = process.argv[2] === 'production';

mkdirSync('dist', { recursive: true });
copyFileSync('src/index.html', 'dist/index.html');

const context = await esbuild.context({
  entryPoints: ['src/main.ts'],
  bundle: true,
  format: 'iife',
  target: 'es2022',
  platform: 'browser',
  logLevel: 'info',
  sourcemap: production ? false : 'inline',
  treeShaking: true,
  minify: production,
  legalComments: 'none',
  outfile: 'dist/main.js',
});

if (production) {
  await context.rebuild();
  await context.dispose();
} else {
  await context.watch();
}
