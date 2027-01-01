# Design system rollout: layout tokens everywhere, one Button, and lint that keeps them, 2027-01-01

The visual polish batch (RD-203 to RD-229) added the layout tokens and heading ramp (ADR-0070), the page patterns (ADR-0071) and StyleX-only styles (ADR-0074), and moved the views the review named onto them. It deferred three pieces so the batch stayed small: moving every other component's gaps, padding and headings onto the tokens, one shared Button for every text button, and lint rules that keep both in place. This feedback asks for those three, in at most 10 tasks, each S or M.

## Feedback

- Every gap, padding and margin in `src/renderer` StyleX objects uses a layout token (`--space-section`, `--space-group`, `--space-item`, `--space-panel`) or a spacing step that ADR-0070 allows for a named case. Every heading's font size and weight come from the heading ramp. Move the folders the polish batch didn't reach, such as `App.tsx`, `components/`, `notes/`, `views/` and the remaining `plugins/` files, with no change to how they look beyond bringing their gaps onto the tokens. Group the work by folder so each task is S or M.
- Add one `Button` pattern component with `primary`, `secondary` and `quiet` variants and sizes that match the current buttons, styled in StyleX with the shared hover colours and focus ring. Every text button in the renderer renders through it, except the row-sized list target button and the controls that ADR-0062 clause 4 and R-189 fix, which keep their current look.
- Lint, in `pnpm run lint:renderer` or `lint:styles` on parsed code: refuse a raw spacing length or spacing step for a gap, padding or margin outside the token and pattern files, refuse a heading font size or weight outside the ramp, and refuse a `<button>` with a text child outside the patterns folder and the named exceptions. Each rule has a test that shows it fails on a sample violation.
- The visual spec's baselines change only where a gap moves onto a token; each task updates the baselines it alters with `pnpm run test:e2e:update-visual`, and the contrast check keeps passing.
- No test produces real load (the hardware safety rule).
