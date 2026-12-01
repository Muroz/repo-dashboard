import stylex from '@stylexjs/unplugin';
import { playwright } from '@vitest/browser-playwright';
import { configDefaults, defineConfig } from 'vitest/config';

// Layout tests measure real boxes, which jsdom can't compute, so they run in
// headless Chromium. Name them `*.layout.test.tsx`.
const LAYOUT_TESTS = 'src/**/*.layout.test.tsx';

export default defineConfig({
  // stylex.create throws unless a compiler removes it, so tests compile it too.
  // `css-only` keeps the plugin on under Vitest's dev server without its HMR
  // runtime, and serves the compiled CSS the layout tests load.
  plugins: [stylex.vite({ devMode: 'css-only' })],
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          // `e2e/**` runs under Playwright against the built app (`pnpm run
          // test:e2e`). Layout tests run in the `layout` project below.
          exclude: [...configDefaults.exclude, 'e2e/**', LAYOUT_TESTS],
        },
      },
      {
        extends: true,
        test: {
          name: 'layout',
          include: [LAYOUT_TESTS],
          setupFiles: ['test/layout/setup.ts'],
          browser: {
            enabled: true,
            headless: true,
            // Screenshots would land in the worktree; the failure text is enough.
            screenshotFailures: false,
            provider: playwright(),
            instances: [{ browser: 'chromium', viewport: { width: 960, height: 800 } }],
          },
        },
      },
    ],
  },
});
