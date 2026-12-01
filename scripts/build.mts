import { rm } from 'node:fs/promises';
import { build, type BuildOptions } from 'esbuild';
import { copyRendererStatic, rendererBuildOptions } from './rendererBuild.mts';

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
  build(rendererBuildOptions('dist/renderer')),
]);

await copyRendererStatic('dist/renderer');
