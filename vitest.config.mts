import stylex from '@stylexjs/unplugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // stylex.create throws unless a compiler removes it, so tests compile it too.
  // `css-only` keeps the plugin on under Vitest's dev server without its HMR runtime.
  plugins: [stylex.vite({ devMode: 'css-only' })],
});
