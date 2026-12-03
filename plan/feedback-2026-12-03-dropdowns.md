# Feedback, 2026-12-03

From feedback-2026-12-03-dropdowns.md: each item and what answers it.

| Feedback | Answered by |
|---|---|
| The dropdowns look bad across the app: the Sort control in the toolbar and the Group control on each card. They are native selects, so macOS draws a half-native control with its own arrow and padding, and the open list is the plain system menu, which ignores the app's tokens and dark theme. Replace both with one shared Select component built on Radix Select (`@radix-ui/react-select`), styled with StyleX and the design tokens like the other controls. The closed control matches the app's buttons, with a chevron from the vendored Lucide icons, the shared hover and the focus ring. The open list sits on the raised surface with a shadow and rounded corners, highlights the option under the pointer or keyboard, marks the chosen option, and follows the light and dark themes. Keep keyboard use, typeahead and screen-reader labels working, keep group names as plain text, and don't let the open list change any card's height. | R-83, R-84, R-85, R-86, T-080, T-081, T-082, T-083 |
