// Setup for the `layout` Vitest project, which runs `*.layout.test.tsx` in
// headless Chromium so tests can measure real boxes. It loads the design
// tokens and the CSS that StyleX compiled for the modules the test imported.

import '../../src/renderer/styles/tokens.css';
import { beforeAll } from 'vitest';

// The StyleX plugin serves the rules it has compiled so far at this path. A
// test file's imports are compiled before its hooks run, so by then every
// rule the file can use is there.
const STYLEX_CSS = '/virtual:stylex.css';

beforeAll(async () => {
  const response = await fetch(STYLEX_CSS, { cache: 'no-store' });
  if (!response.ok) throw new Error(`Could not load ${STYLEX_CSS}: ${response.status}`);
  const style = document.createElement('style');
  style.dataset.source = 'stylex';
  style.textContent = await response.text();
  document.head.append(style);
});
