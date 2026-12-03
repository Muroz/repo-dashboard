// The Legend icon button and the dialog it opens, which lists every glossary term
// with a sample of its label and its explanation, then a swatch for each
// project type and upstream state in the card's own badge colours (ADR-0017
// clause 5). Radix Dialog closes it on Escape and returns focus to the button.

import * as Dialog from '@radix-ui/react-dialog';
import * as stylex from '@stylexjs/stylex';
import { useRef, useState } from 'react';
import { PROJECT_TYPE_LABELS } from '../../shared/types';
import { glossary, TERMS } from '../glossary';
import { selectLegendTypes } from '../selectors/repoList';
import { upstreamPillStyle, upstreamTone } from '../repo/upstreamColors';
import { upstreamLabel, type UpstreamInput, type UpstreamState } from '../repo/upstreamState';
import { typeColorStyle } from '../theme/projectTypeColors';
import { badgeStyles } from './badgeStyles';
import { controlStyles } from './controlStyles';
import { dialogStyles } from './dialogStyles';
import { IconButton } from './IconButton';
import { InfoCircleIcon } from './icons';
import { termLookStyle } from './termLook';

const styles = stylex.create({
  body: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-6)',
    minHeight: 0,
    overflowY: 'auto',
  },
  list: {
    columnGap: 'var(--space-5)',
    display: 'grid',
    fontSize: 'var(--font-size-md)',
    gridTemplateColumns: 'max-content max-content 1fr',
    margin: 0,
    rowGap: 'var(--space-4)',
  },
  entry: {
    display: 'contents',
  },
  term: {
    fontWeight: 'var(--font-weight-semibold)',
  },
  sample: {
    alignSelf: 'start',
    margin: 0,
  },
  explanation: {
    color: 'var(--color-text-muted)',
    margin: 0,
  },
  swatches: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 'var(--space-3)',
    listStyle: 'none',
    margin: 0,
    padding: 0,
  },
});

/** Every state a card's upstream label can show, in the order of a card's life. */
const UPSTREAM_STATES: readonly UpstreamState[] = ['upToDate', 'ahead', 'behind', 'diverged', 'none'];

/** Counts that match the glossary's Ahead and Behind samples. */
const SAMPLE_UPSTREAM: UpstreamInput = {
  head: { kind: 'branch', name: 'main' },
  upstream: { name: 'origin/main', ahead: 2, behind: 1 },
};

export function LegendDialog() {
  const [open, setOpen] = useState(false);
  // IconButton takes no extra props, so it can't be a Radix `Dialog.Trigger`.
  // Without a trigger Radix has nowhere to send focus on close, so the dialog
  // sends it back to the button itself.
  const buttonRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <IconButton ref={buttonRef} icon={InfoCircleIcon} size="md" label="Legend" onClick={() => setOpen(true)} />
      <Dialog.Portal>
        <Dialog.Overlay {...stylex.props(dialogStyles.overlay)} />
        <Dialog.Content
          aria-modal="true"
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            buttonRef.current?.focus();
          }}
          {...stylex.props(dialogStyles.panel, dialogStyles.wide)}
        >
          <Dialog.Title {...stylex.props(dialogStyles.title)}>Legend</Dialog.Title>
          <div {...stylex.props(styles.body)}>
            <dl aria-label="Terms" {...stylex.props(styles.list)}>
              {TERMS.map((term) => {
                const { label, explanation, sample, look } = glossary[term];
                return (
                  <div key={term} data-testid="legend-entry" {...stylex.props(styles.entry)}>
                    <dt {...stylex.props(styles.term)}>{label}</dt>
                    <dd data-testid="legend-sample" {...stylex.props(styles.sample)}>
                      <span {...stylex.props(termLookStyle(look))}>{sample}</span>
                    </dd>
                    <dd {...stylex.props(styles.explanation)}>{explanation}</dd>
                  </div>
                );
              })}
            </dl>
            <ul aria-label="Project type" {...stylex.props(styles.swatches)}>
              {selectLegendTypes().map((type) => (
                <li
                  key={type}
                  data-testid="legend-type-swatch"
                  data-type={type}
                  {...stylex.props(badgeStyles.badge, typeColorStyle(type))}
                >
                  {PROJECT_TYPE_LABELS[type]}
                </li>
              ))}
            </ul>
            <ul aria-label={glossary.upstream.label} {...stylex.props(styles.swatches)}>
              {UPSTREAM_STATES.map((state) => (
                <li
                  key={state}
                  data-testid="legend-upstream-swatch"
                  data-upstream-state={state}
                  data-tone={upstreamTone(state)}
                  {...stylex.props(badgeStyles.badge, upstreamPillStyle(state))}
                >
                  {upstreamLabel(state, SAMPLE_UPSTREAM)}
                </li>
              ))}
            </ul>
          </div>
          <div {...stylex.props(dialogStyles.actions)}>
            <Dialog.Close asChild>
              <button
                type="button"
                {...stylex.props(controlStyles.button, controlStyles.focusRing, dialogStyles.button)}
              >
                Close
              </button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
