import { useEffect, useRef } from 'react';
import type { BackNavigationApi } from '../../shared/types';

/** `MouseEvent.button` value of the mouse's back button. */
const MOUSE_BACK_BUTTON = 3;

/**
 * On Windows and Linux one press of the mouse back button reaches the hook
 * twice: as a `mouseup` and as the `browser-backward` app command that main
 * forwards. A mouse signal and a bridge signal less than this many
 * milliseconds apart count as one press. Two presses of a real button are
 * further apart than this.
 */
export const DUPLICATE_BACK_WINDOW_MS = 50;

/**
 * Calls `handler` once for each Cmd+[ keydown, mouse back button release, or
 * back swipe and `browser-backward` app command that main forwards. The hook
 * keeps no history; the caller decides what back means. It reads the latest
 * `handler` on each event, so a new one doesn't resubscribe.
 *
 * A mouse release and a bridge message within `DUPLICATE_BACK_WINDOW_MS` of
 * each other call `handler` once, whichever comes first. Each signal pairs
 * with at most one other.
 *
 * `api` defaults to the preload bridge. When neither is there, as in tests
 * that don't stub it, the hook listens only for the key and the mouse.
 */
export function useBackNavigation(
  handler: () => void,
  api: BackNavigationApi | undefined = window.repoDashboard as BackNavigationApi | undefined,
): void {
  const latest = useRef(handler);
  latest.current = handler;

  useEffect(() => {
    let lastMouse = -Infinity;
    let lastBridge = -Infinity;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.metaKey || event.key !== '[') return;
      event.preventDefault();
      latest.current();
    };
    // A suppressed signal clears its partner's time and records none of its
    // own, so each signal pairs at most once and can't swallow the next press.
    const onMouseUp = (event: MouseEvent) => {
      if (event.button !== MOUSE_BACK_BUTTON) return;
      const now = performance.now();
      if (now - lastBridge < DUPLICATE_BACK_WINDOW_MS) {
        lastBridge = -Infinity;
        return;
      }
      lastMouse = now;
      latest.current();
    };
    const onBridge = () => {
      const now = performance.now();
      if (now - lastMouse < DUPLICATE_BACK_WINDOW_MS) {
        lastMouse = -Infinity;
        return;
      }
      lastBridge = now;
      latest.current();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mouseup', onMouseUp);
    const unsubscribe = api?.onNavigateBack(onBridge);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mouseup', onMouseUp);
      unsubscribe?.();
    };
  }, [api]);
}
