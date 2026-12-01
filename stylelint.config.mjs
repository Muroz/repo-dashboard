// `pnpm run lint:styles` checks every renderer stylesheet with both rules:
// - no-literal-style-values (ADR-0017 clause 3), except in tokens.css, which
//   defines the values the others must refer to;
// - focus-visible-ring (ADR-0027), everywhere, so no exemption from the value
//   rule also exempts a file from the focus ring check.

export default {
  plugins: ['./tools/stylelint/no-literal-style-values.mjs', './tools/stylelint/focus-visible-ring.mjs'],
  rules: {
    'repo-dashboard/no-literal-style-values': true,
    'repo-dashboard/focus-visible-ring': true,
  },
  overrides: [
    {
      files: ['src/renderer/styles/tokens.css'],
      rules: { 'repo-dashboard/no-literal-style-values': null },
    },
  ],
};
