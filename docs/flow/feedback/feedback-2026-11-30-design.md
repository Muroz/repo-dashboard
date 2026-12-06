# Design feedback, 2026-11-30

From using the app after T-019 to T-028.

## Feedback

- The styling feels outdated and inconsistent across the app.
- Things shift around a lot: layout moves as content loads and changes.
- The labels and layouts look outdated.
- Redesign it like a modern web app: slicker and more visually functional, following current UI best practices.
- Take inspiration from the theming of my portfolio site (summarised below).

## Reference: the portfolio's theme

These are the portfolio's design tokens, for inspiration rather than an exact copy.

- **Palette:** indigo as identity, cyan as energy, slate neutrals as foundation. Every colour is a semantic token (background primary, secondary and tertiary; text primary, secondary, tertiary and muted; border and border-secondary; accent, accent-hover, accent-active, accent-bg and accent-text; focus ring; success, warning and error), never a raw colour in a component.
- **Light:** backgrounds slate-50 `#F8FAFC`, slate-100 `#F1F5F9` and slate-200 `#E2E8F0`; text slate-900 `#0F172A` to slate-500 `#64748B`; accent indigo-600 `#4F46E5`, cyan-600 `#0891B2`.
- **Dark:** backgrounds `#0B0F14`, `#111827` and `#1F2937`; text `#E5E7EB` to `#6B7280`; accent indigo-500 `#6366F1`, cyan-400 `#22D3EE`.
- **Theme:** follows the system's light or dark setting, with a manual light, dark or system toggle.
- **Type:** Inter, sizes from 14 px to 48 px in a fixed scale.
- **Shape:** radii 4, 6, 8, 12 and 16 px; three soft shadows (sm, md, lg).
- **Motion:** transitions of 150, 200 and 300 ms.
- **Spacing:** one consistent spacing scale for padding and gaps.
