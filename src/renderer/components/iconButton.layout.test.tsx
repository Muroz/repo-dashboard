// ADR-0034 clause 7, measured in Chromium: icon buttons are 32px or 28px
// square and draw a 16px glyph, all from the tokens in `tokens.css`.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IconButton } from './IconButton';
import { CheckIcon, ChevronDownIcon, FolderOpenIcon, GearIcon, InfoCircleIcon, TerminalIcon } from './icons';

afterEach(cleanup);

describe('icon button size', () => {
  it.each([
    ['md', 32],
    ['sm', 28],
  ] as const)('a %s button is %ipx square with a 16px glyph', (size, px) => {
    render(<IconButton label="Reveal in Finder" icon={FolderOpenIcon} size={size} onClick={vi.fn()} />);
    const button = screen.getByRole('button').getBoundingClientRect();
    expect([button.width, button.height]).toEqual([px, px]);
    const glyph = screen.getByRole('button').querySelector('svg')!.getBoundingClientRect();
    expect([glyph.width, glyph.height]).toEqual([16, 16]);
  });

  it.each([
    ['CheckIcon', CheckIcon],
    ['ChevronDownIcon', ChevronDownIcon],
    ['FolderOpenIcon', FolderOpenIcon],
    ['GearIcon', GearIcon],
    ['InfoCircleIcon', InfoCircleIcon],
    ['TerminalIcon', TerminalIcon],
  ])('%s is 16px square on its own', (_name, Icon) => {
    const { container } = render(<Icon />);
    const glyph = container.querySelector('svg')!.getBoundingClientRect();
    expect([glyph.width, glyph.height]).toEqual([16, 16]);
  });});
