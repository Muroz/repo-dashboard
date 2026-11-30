// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOTE_SAVE_DELAY_MS, useDebouncedNoteSave } from './useDebouncedNoteSave';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  const save = vi.fn<(text: string) => void>();
  const hook = renderHook(() => useDebouncedNoteSave(save));
  const advance = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  return { save, hook, advance, api: () => hook.result.current };
}

describe('useDebouncedNoteSave', () => {
  it('waits 750 ms after the last keystroke and saves the final text once', () => {
    expect(NOTE_SAVE_DELAY_MS).toBe(750);
    const { save, advance, api } = setup();

    for (const text of ['h', 'he', 'hel', 'hell', 'hello']) {
      api().schedule(text);
      advance(100);
    }
    expect(save).not.toHaveBeenCalled();

    // The loop already waited 100 ms after the last keystroke, so this reaches 499 ms.
    advance(399);
    expect(save).not.toHaveBeenCalled();

    advance(250);
    expect(save).not.toHaveBeenCalled();

    // 750 ms.
    advance(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('hello');

    advance(5000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('flushes pending text at once, as on blur, and then has nothing left to save', () => {
    const { save, advance, api } = setup();
    api().schedule('draft');
    api().flush();
    expect(save).toHaveBeenCalledWith('draft');

    advance(NOTE_SAVE_DELAY_MS);
    api().flush();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('saves nothing on flush when no edit is pending', () => {
    const { save, api } = setup();
    api().flush();
    expect(save).not.toHaveBeenCalled();
  });

  it('flushes pending text on unmount', () => {
    const { save, hook, advance, api } = setup();
    api().schedule('closing');
    hook.unmount();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('closing');

    advance(NOTE_SAVE_DELAY_MS);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('calls the latest save function when the timer fires', () => {
    const first = vi.fn<(text: string) => void>();
    const second = vi.fn<(text: string) => void>();
    const hook = renderHook(({ save }) => useDebouncedNoteSave(save), { initialProps: { save: first } });
    hook.result.current.schedule('x');
    hook.rerender({ save: second });
    act(() => {
      vi.advanceTimersByTime(NOTE_SAVE_DELAY_MS);
    });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith('x');
  });
});
