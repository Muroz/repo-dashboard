// `pnpm run lint:styles` (ADR-0017 clause 3). Every renderer stylesheet except
// tokens.css, which defines the values the others must refer to, is checked.

export default {
  plugins: ['./tools/stylelint/no-literal-style-values.mjs'],
  rules: {
    'repo-dashboard/no-literal-style-values': true,
  },
  ignoreFiles: ['src/renderer/styles/tokens.css'],
};
