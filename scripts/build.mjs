// Bundles the React client with esbuild into web/dist (index.html + app.js + app.css).
import { build, context } from 'esbuild';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';

const watch = process.argv.includes('--watch');
rmSync('web/dist', { recursive: true, force: true });
mkdirSync('web/dist', { recursive: true });
copyFileSync('web/index.html', 'web/dist/index.html');
const opts = {
  entryPoints: { app: 'web/src/main.tsx' },
  bundle: true,
  outdir: 'web/dist',
  minify: !watch,
  sourcemap: watch,
  target: 'es2022',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': watch ? '"development"' : '"production"' },
  logLevel: 'info',
};
if (watch) await (await context(opts)).watch();
else await build(opts);
