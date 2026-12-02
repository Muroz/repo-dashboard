// How `scripts/build.mts` builds the renderer into dist/renderer/. It lives
// here so test/unit/packaging.fonts.test.ts can run the same build. Forge
// packages all of dist/ (see forge.config.ts), so whatever lands in the
// renderer folder ships inside the app bundle.

import { readFileSync } from 'node:fs';
import { copyFile, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import stylex from '@stylexjs/unplugin';
import type { BuildOptions } from 'esbuild';
import picomatch from 'picomatch';
import { extractFetchHelpSection } from './fetchHelpSection.mts';

export const FONTS_DIR = 'src/renderer/assets/fonts';

/**
 * Every file the app bundle takes from FONTS_DIR (ADR-0018 clause 1). It leaves
 * out fonts.css, which esbuild already folds into renderer.css.
 */
export const FONT_FILES_GLOB = `${FONTS_DIR}/{*.woff2,OFL.txt}`;

/** Where the fonts sit inside the renderer output folder. */
export const FONTS_OUT_DIR = 'assets/fonts';

/**
 * The Fetch on refresh help section of `readmePath`, which the renderer reads
 * as `__FETCH_HELP_MARKDOWN__` (ADR-0038 clause 1). Throws when the section is
 * missing or empty, which fails `pnpm run build` (ADR-0038 clause 2).
 */
export function readFetchHelpSection(readmePath = 'README.md'): string {
  return extractFetchHelpSection(readFileSync(readmePath, 'utf8'));
}

export function rendererBuildOptions(outdir: string, readmePath = 'README.md'): BuildOptions {
  return {
    bundle: true,
    sourcemap: true,
    logLevel: 'warning',
    entryPoints: ['src/renderer/renderer.ts'],
    outfile: path.join(outdir, 'renderer.js'),
    platform: 'browser',
    format: 'iife',
    jsx: 'automatic',
    define: {
      'process.env.NODE_ENV': '"production"',
      __FETCH_HELP_MARKDOWN__: JSON.stringify(readFetchHelpSection(readmePath)),
    },
    // The CSS the entry imports (fonts.css, tokens.css) goes to renderer.css.
    // The StyleX plugin compiles stylex.create calls and appends their CSS to
    // that same file. index.html links it.
    plugins: [stylex.esbuild({ dev: false })],
    // assets/fonts/fonts.css names each .woff2 by url(). Keeping the file name, with no
    // hash, makes the emitted file the same one copyRendererStatic copies.
    loader: { '.woff2': 'file' },
    assetNames: `${FONTS_OUT_DIR}/[name]`,
  };
}

/** Repo-relative paths of the files FONT_FILES_GLOB selects, sorted. */
export async function bundledFontFiles(): Promise<string[]> {
  const isBundled = picomatch(FONT_FILES_GLOB);
  const entries = await readdir(FONTS_DIR, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative('.', path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .filter((file) => isBundled(file))
    .sort();
}

/**
 * Copies index.html and every bundled font file, OFL.txt included, into
 * `outdir`. The OFL licence must travel with the fonts, and no CSS names it,
 * so esbuild would not emit it.
 */
export async function copyRendererStatic(outdir: string): Promise<void> {
  await mkdir(outdir, { recursive: true });
  await copyFile('src/renderer/index.html', path.join(outdir, 'index.html'));
  for (const file of await bundledFontFiles()) {
    const target = path.join(outdir, FONTS_OUT_DIR, path.relative(FONTS_DIR, file));
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(file, target);
  }
}
