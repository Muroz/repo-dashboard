// Copies the Inter files the app ships from the @fontsource/inter package into
// src/renderer/assets/fonts/ (ADR-0018 clauses 1 and 4). Run it after you
// upgrade that package:
//
//   pnpm exec tsx scripts/copy-inter-fonts.mts
//
// It takes only the latin, upright weights the type scale in tokens.css uses.
// A new weight goes in WEIGHTS here, in src/renderer/assets/fonts/fonts.css
// and in the tests.

import { copyFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const PACKAGE_DIR = 'node_modules/@fontsource/inter';
const FONTS_DIR = 'src/renderer/assets/fonts';

const WEIGHTS: readonly (readonly [number, string])[] = [
  [400, 'Inter-Regular.woff2'],
  [500, 'Inter-Medium.woff2'],
  [600, 'Inter-SemiBold.woff2'],
];

mkdirSync(FONTS_DIR, { recursive: true });
for (const [weight, name] of WEIGHTS) {
  copyFileSync(path.join(PACKAGE_DIR, 'files', `inter-latin-${weight}-normal.woff2`), path.join(FONTS_DIR, name));
}
// The package names its SIL Open Font License file LICENSE.
copyFileSync(path.join(PACKAGE_DIR, 'LICENSE'), path.join(FONTS_DIR, 'OFL.txt'));
