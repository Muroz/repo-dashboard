// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { RepoDashboardApi } from '../shared/types';
import { App } from './App';

afterEach(cleanup);

// Every async call stays pending, so the test sees only the first render.
const api = new Proxy({} as RepoDashboardApi, {
  get: (_target, name) => {
    if (name === 'onScanEvent') return () => () => {};
    if (name === 'startScan') return () => {};
    return () => new Promise(() => {});
  },
});

describe('App header', () => {
  it('opens the Legend from the header', () => {
    render(<App api={api} />);
    fireEvent.click(within(screen.getByRole('banner')).getByRole('button', { name: 'Legend' }));
    expect(screen.getByRole('dialog', { name: 'Legend' })).toBeTruthy();
  });
});
