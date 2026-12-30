// @vitest-environment jsdom

import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackNavigationApi } from '../../shared/types';
import { DUPLICATE_BACK_WINDOW_MS, useBackNavigation } from './useBackNavigation';

/**
 * A stub of the preload bridge. `callbacks` keeps every callback the hook
 * subscribed; `emit` sends a message to those not yet unsubscribed, as
 * `ipcRenderer` would.
 */
function fakeBridge() {
  const callbacks: Array<() => void> = [];
  const live = new Set<() => void>();
  const unsubscribe = vi.fn();
  const api = {
    onNavigateBack: vi.fn((callback: () => void) => {
      callbacks.push(callback);
      live.add(callback);
      return () => {
        unsubscribe();
        live.delete(callback);
      };
    }),
  } satisfies BackNavigationApi;
  const emit = () => {
    for (const callback of live) callback();
  };
  return { callbacks, unsubscribe, api, emit };
}

function keydown(init: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  window.dispatchEvent(event);
  return event;
}

function mouseup(button: number) {
  window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button }));
}

let bridge: ReturnType<typeof fakeBridge>;

beforeEach(() => {
  bridge = fakeBridge();
  vi.stubGlobal('repoDashboard', bridge.api);
  // Fake `performance.now()` so a test sets the gap between signals.
  vi.useFakeTimers({ toFake: ['performance'] });
  vi.advanceTimersByTime(1000);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useBackNavigation', () => {
  it('calls the handler once for Meta+[ and stops the key reaching the page', () => {
    const handler = vi.fn();
    renderHook(() => useBackNavigation(handler));
    const event = keydown({ key: '[', metaKey: true });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it.each([
    { name: 'plain [', init: { key: '[' } },
    { name: 'Ctrl+[', init: { key: '[', ctrlKey: true } },
    { name: 'Meta+]', init: { key: ']', metaKey: true } },
  ])('ignores $name and leaves the key alone', ({ init }) => {
    const handler = vi.fn();
    renderHook(() => useBackNavigation(handler));
    const event = keydown(init);
    expect(handler).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('calls the handler once for a mouse back button release', () => {
    const handler = vi.fn();
    renderHook(() => useBackNavigation(handler));
    mouseup(3);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it.each([0, 1, 2, 4])('ignores a release of mouse button %i', (button) => {
    const handler = vi.fn();
    renderHook(() => useBackNavigation(handler));
    mouseup(button);
    expect(handler).not.toHaveBeenCalled();
  });

  it('subscribes once through the preload bridge and calls the handler once per message', () => {
    const handler = vi.fn();
    renderHook(() => useBackNavigation(handler));
    expect(bridge.api.onNavigateBack).toHaveBeenCalledTimes(1);
    bridge.callbacks[0]!();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('uses an api passed in rather than the preload bridge', () => {
    const own = fakeBridge();
    const handler = vi.fn();
    renderHook(() => useBackNavigation(handler, own.api));
    expect(bridge.api.onNavigateBack).not.toHaveBeenCalled();
    own.callbacks[0]!();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('calls the latest handler after a rerender without subscribing again', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(({ handler }) => useBackNavigation(handler), { initialProps: { handler: first } });
    rerender({ handler: second });
    keydown({ key: '[', metaKey: true });
    mouseup(3);
    vi.advanceTimersByTime(DUPLICATE_BACK_WINDOW_MS);
    bridge.callbacks[0]!();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(3);
    expect(bridge.api.onNavigateBack).toHaveBeenCalledTimes(1);
    expect(bridge.unsubscribe).not.toHaveBeenCalled();
  });

  it('moves its subscription to a new api passed on rerender', () => {
    const a = fakeBridge();
    const b = fakeBridge();
    const handler = vi.fn();
    const { rerender } = renderHook(({ api }) => useBackNavigation(handler, api), { initialProps: { api: a.api } });
    rerender({ api: b.api });
    expect(a.unsubscribe).toHaveBeenCalledTimes(1);
    expect(b.api.onNavigateBack).toHaveBeenCalledTimes(1);
    expect(b.unsubscribe).not.toHaveBeenCalled();
    a.emit();
    expect(handler).not.toHaveBeenCalled();
    b.emit();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  const W = DUPLICATE_BACK_WINDOW_MS;
  type Signal = 'mouse' | 'bridge' | 'key';
  const fire = (signal: Signal) => {
    if (signal === 'mouse') mouseup(3);
    else if (signal === 'bridge') bridge.callbacks[0]!();
    else keydown({ key: '[', metaKey: true });
  };
  it.each<{ first: Signal; second: Signal; gap: number; calls: number }>([
    { first: 'mouse', second: 'bridge', gap: 0, calls: 1 },
    { first: 'mouse', second: 'bridge', gap: W - 1, calls: 1 },
    { first: 'bridge', second: 'mouse', gap: 0, calls: 1 },
    { first: 'bridge', second: 'mouse', gap: W - 1, calls: 1 },
    { first: 'mouse', second: 'bridge', gap: W, calls: 2 },
    { first: 'bridge', second: 'mouse', gap: W, calls: 2 },
    { first: 'mouse', second: 'mouse', gap: 0, calls: 2 },
    { first: 'bridge', second: 'bridge', gap: 0, calls: 2 },
    { first: 'key', second: 'mouse', gap: 0, calls: 2 },
    { first: 'key', second: 'bridge', gap: 0, calls: 2 },
    { first: 'mouse', second: 'key', gap: 0, calls: 2 },
  ])('calls the handler $calls time(s) for $first then $second $gap ms later', ({ first, second, gap, calls }) => {
    const handler = vi.fn();
    renderHook(() => useBackNavigation(handler));
    fire(first);
    vi.advanceTimersByTime(gap);
    fire(second);
    expect(handler).toHaveBeenCalledTimes(calls);
  });

  // Each step is a signal and the ms since the step before. Two quick presses
  // that each arrive as a mouse and a bridge signal must navigate twice.
  it.each<{ name: string; steps: Array<[Signal, number]>; calls: number }>([
    { name: 'mouse, bridge, mouse, bridge', steps: [['mouse', 0], ['bridge', 10], ['mouse', 20], ['bridge', 10]], calls: 2 },
    { name: 'bridge, mouse, bridge, mouse', steps: [['bridge', 0], ['mouse', 10], ['bridge', 20], ['mouse', 10]], calls: 2 },
    { name: 'mouse, bridge, bridge', steps: [['mouse', 0], ['bridge', 10], ['bridge', 10]], calls: 2 },
    { name: 'bridge, mouse, mouse', steps: [['bridge', 0], ['mouse', 10], ['mouse', 10]], calls: 2 },
    { name: 'mouse, bridge, then mouse, bridge after the window', steps: [['mouse', 0], ['bridge', 10], ['mouse', W], ['bridge', 10]], calls: 2 },
  ])('calls the handler $calls times for $name', ({ steps, calls }) => {
    const handler = vi.fn();
    renderHook(() => useBackNavigation(handler));
    for (const [signal, gap] of steps) {
      vi.advanceTimersByTime(gap);
      fire(signal);
    }
    expect(handler).toHaveBeenCalledTimes(calls);
  });

  it('removes its listeners and unsubscribes on unmount', () => {
    const handler = vi.fn();
    const { unmount } = renderHook(() => useBackNavigation(handler));
    unmount();
    expect(bridge.unsubscribe).toHaveBeenCalledTimes(1);
    const event = keydown({ key: '[', metaKey: true });
    mouseup(3);
    expect(handler).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('still handles the key and the mouse when there is no bridge', () => {
    vi.stubGlobal('repoDashboard', undefined);
    const handler = vi.fn();
    const { unmount } = renderHook(() => useBackNavigation(handler));
    keydown({ key: '[', metaKey: true });
    mouseup(3);
    expect(handler).toHaveBeenCalledTimes(2);
    unmount();
  });
});
