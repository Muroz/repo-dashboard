// Lets a layout test draw the page in the light or dark theme. Chromium's
// DevTools protocol sets the media feature tokens.css reads, as macOS
// appearance would; the app itself never does this (ADR-0025).

/// <reference types="@vitest/browser-playwright" />

import { cdp } from 'vitest/browser';

/** Emulates a light or dark system theme; `''` goes back to the default. */
export async function emulateColorScheme(scheme: 'light' | 'dark' | ''): Promise<void> {
  await cdp().send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
}
