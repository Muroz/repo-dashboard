// The only place the app sets its theme (ADR-0017 clause 9). Chromium then
// reports the matching `prefers-color-scheme` to the renderer, which picks the
// colour block in `tokens.css`. With `system`, Chromium follows the macOS
// appearance live, so neither main nor the renderer listens for changes.

import { nativeTheme } from 'electron';
import type { Theme } from '../shared/types';

export function applyTheme(theme: Theme): void {
  nativeTheme.themeSource = theme;
}
