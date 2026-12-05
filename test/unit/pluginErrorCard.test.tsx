// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PLUGIN_ERROR_TITLES,
  PluginErrorCard,
  type FailedPluginRunResult,
} from '../../src/renderer/plugins/PluginErrorCard';
import type { PluginRunErrorKind } from '../../src/shared/types';

afterEach(cleanup);

const failed = (overrides: Partial<FailedPluginRunResult> = {}): FailedPluginRunResult => ({
  ok: false,
  kind: 'EXIT',
  message: 'The plugin exited with code 1.',
  stderr: '',
  ...overrides,
});

const TITLES: [PluginRunErrorKind, string][] = [
  ['TIMEOUT', 'Plugin timed out'],
  ['EXIT', 'Plugin exited with an error'],
  ['OUTPUT_CAP', 'Plugin output was too large'],
  ['NOT_JSON', 'Plugin output is not JSON'],
  ['SCHEMA', 'Plugin output is not valid'],
  ['SPAWN', 'Plugin could not start'],
  ['STALE', 'Plugin view is out of date'],
  ['NEEDS_REVIEW', 'Plugin changed — review it in Settings'],
  ['REFUSED', 'Plugin could not be reviewed'],
];

describe('PluginErrorCard', () => {
  it('lists a title for all nine kinds and no other', () => {
    expect(Object.keys(PLUGIN_ERROR_TITLES).sort()).toEqual(TITLES.map(([kind]) => kind).sort());
  });

  it.each(TITLES)('shows the fixed title for %s', (kind, title) => {
    render(<PluginErrorCard result={failed({ kind })} />);
    const card = screen.getByRole('group', { name: title });
    expect(card.querySelector('p')?.textContent).toBe(title);
  });

  it('shows hostile stderr as verbatim text in a <pre>, with no element made from it', () => {
    const stderr = '<img src=x onerror=alert(1)>';
    const { container } = render(<PluginErrorCard result={failed({ stderr })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Plugin stderr' }));

    expect(container.querySelector('img')).toBeNull();
    const pre = container.querySelector('pre');
    expect(pre).not.toBeNull();
    expect(pre?.textContent).toBe(stderr);
    expect(pre?.childElementCount).toBe(0);
  });

  it('keeps the stderr closed until the user opens the disclosure', () => {
    render(<PluginErrorCard result={failed({ stderr: 'boom' })} />);
    const trigger = screen.getByRole('button', { name: 'Plugin stderr' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
  });

  it('renders no disclosure and no <pre> when stderr is empty', () => {
    const { container } = render(<PluginErrorCard result={failed({ stderr: '' })} />);
    expect(container.querySelector('pre')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows a markup-looking message as text', () => {
    const message = '<b>bold</b><script>alert(1)</script><img src=x onerror=alert(1)>';
    const { container } = render(<PluginErrorCard result={failed({ message })} />);

    expect(container.querySelector('b, script, img')).toBeNull();
    expect(screen.getByText(message).textContent).toBe(message);
  });
});
