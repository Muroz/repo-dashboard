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
    // CSS the entry imports (tokens.css) goes to dist/renderer/renderer.css.
    // The StyleX plugin compiles stylex.create calls and appends their CSS to
    // that same file, after the tokens. index.html links it.
    plugins: [stylex.esbuild({ dev: false })],
  }),
]);

await mkdir('dist/renderer', { recursive: true });
await copyFile('src/renderer/index.html', 'dist/renderer/index.html');
