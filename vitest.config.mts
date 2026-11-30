import stylex from '@stylexjs/unplugin';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  // stylex.create throws unless a compiler removes it, so tests compile it too.
  // `css-only` keeps the plugin on under Vitest's dev server without its HMR runtime.
  plugins: [stylex.vite({ devMode: 'css-only' })],
  test: {
    // Playwright runs these against the built app (`pnpm run test:e2e`).
    exclude: [...configDefaults.exclude, 'e2e/**'],
  },
});
