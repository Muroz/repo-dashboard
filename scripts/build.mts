import { copyFile, mkdir, rm } from 'node:fs/promises';
import stylex from '@stylexjs/unplugin';
import { build, type BuildOptions } from 'esbuild';

await rm('dist', { recursive: true, force: true });

const common: BuildOptions = {
  bundle: true,
  sourcemap: true,
  logLevel: 'warning',
};

await Promise.all([
  build({
    ...common,
    entryPoints: ['src/main/main.ts'],
    outfile: 'dist/main/main.js',
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
  }),
  // A sandboxed preload can only require `electron`, so it must be one file.
  build({
    ...common,
    entryPoints: ['src/preload/preload.ts'],
    outfile: 'dist/preload/preload.js',
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
  }),
  build({
    ...common,
    entryPoints: ['src/renderer/renderer.ts'],
    outfile: 'dist/renderer/renderer.js',
    platform: 'browser',
    format: 'iife',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    // Compiles stylex.create calls and writes their CSS to
    // dist/renderer/stylex.css, which index.html links.
    plugins: [stylex.esbuild({ dev: false })],
  }),
]);

await mkdir('dist/renderer', { recursive: true });
await copyFile('src/renderer/index.html', 'dist/renderer/index.html');
