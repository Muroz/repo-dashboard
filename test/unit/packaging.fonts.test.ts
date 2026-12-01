// ADR-0018 clause 1: the renderer build puts every bundled font file and
// OFL.txt in dist/renderer/, and Forge packages that folder into the app.

import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import picomatch from 'picomatch';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ignoreFile } from '../../forge.config';
import {
  FONTS_DIR,
  FONTS_OUT_DIR,
  FONT_FILES_GLOB,
  bundledFontFiles,
  copyRendererStatic,
  rendererBuildOptions,
} from '../../scripts/rendererBuild.mts';

const FONT_NAMES = ['Inter-Medium.woff2', 'Inter-Regular.woff2', 'Inter-SemiBold.woff2', 'OFL.txt'];

describe('the font glob', () => {
  it('covers each .woff2 file and OFL.txt', async () => {
    const isBundled = picomatch(FONT_FILES_GLOB);
    for (const name of FONT_NAMES) expect(isBundled(`${FONTS_DIR}/${name}`), name).toBe(true);
    expect(await bundledFontFiles()).toEqual(FONT_NAMES.map((name) => `${FONTS_DIR}/${name}`));
  });

  it('selects nothing outside the fonts folder', () => {
    const isBundled = picomatch(FONT_FILES_GLOB);
    expect(isBundled('src/renderer/styles/tokens.css')).toBe(false);
    expect(isBundled('src/renderer/assets/other.woff2')).toBe(false);
  });

  // esbuild folds src/renderer/assets/fonts/fonts.css into renderer.css, so a
  // copy beside the fonts would only ship dead weight.
  it('leaves out fonts.css', () => {
    expect(picomatch(FONT_FILES_GLOB)(`${FONTS_DIR}/fonts.css`)).toBe(false);
  });
});

describe('Forge packaging', () => {
  it.each(FONT_NAMES)('keeps dist/renderer/assets/fonts/%s in the app', (name) => {
    expect(ignoreFile(`/dist/renderer/${FONTS_OUT_DIR}/${name}`)).toBe(false);
  });
});

describe('the renderer build', () => {
  let outdir: string;

  beforeAll(async () => {
    outdir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-build-'));
    await build({ ...rendererBuildOptions(outdir), logLevel: 'silent' });
    await copyRendererStatic(outdir);
  }, 60_000);

  afterAll(() => {
    rmSync(outdir, { recursive: true, force: true });
  });

  it('writes every font file and OFL.txt beside the bundle, unchanged', () => {
    const fontsOut = path.join(outdir, FONTS_OUT_DIR);
    expect(readdirSync(fontsOut).sort()).toEqual(FONT_NAMES);
    for (const name of FONT_NAMES) {
      expect(readFileSync(path.join(fontsOut, name)).equals(readFileSync(path.join(FONTS_DIR, name))), name).toBe(true);
    }
  });

  it('points each url() in renderer.css at a font file inside the output folder', () => {
    const css = readFileSync(path.join(outdir, 'renderer.css'), 'utf8');
    const urls = [...css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)].map((match) => match[1] ?? '');
    expect(urls.sort()).toEqual(
      ['Inter-Medium.woff2', 'Inter-Regular.woff2', 'Inter-SemiBold.woff2'].map((name) => `./${FONTS_OUT_DIR}/${name}`),
    );
  });

  it('copies index.html', () => {
    expect(readFileSync(path.join(outdir, 'index.html'), 'utf8')).toBe(readFileSync('src/renderer/index.html', 'utf8'));
  });
});
