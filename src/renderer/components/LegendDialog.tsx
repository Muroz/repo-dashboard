// The Legend button and the dialog it opens, which lists every glossary term
// with a sample of its label and its explanation. Radix Dialog closes it on
// Escape and returns focus to the button.

import * as Dialog from '@radix-ui/react-dialog';
import * as stylex from '@stylexjs/stylex';
import { glossary, TERMS } from '../glossary';
import { termLookStyle } from './termLook';

const styles = stylex.create({
  button: {
    font: 'inherit',
    marginInlineEnd: 8,
    paddingBlock: 6,
    paddingInline: 12,
  },
  overlay: {
    backgroundColor: 'rgba(0, 0, 0, 0.3)',
    inset: 0,
    position: 'fixed',
  },
  dialog: {
    backgroundColor: 'white',
    borderRadius: 8,
    boxShadow: '0 8px 24px rgba(0, 0, 0, 0.2)',
    display: 'flex',
    flexDirection: 'column',
    fontFamily: 'system-ui, sans-serif',
    gap: 12,
    left: '50%',
    maxHeight: '80vh',
    maxWidth: 600,
    padding: 20,
    position: 'fixed',
    top: '50%',
    transform: 'translate(-50%, -50%)',
    width: '90vw',
  },
  title: {
    fontSize: 16,
    margin: 0,
  },
  list: {
    columnGap: 12,
    display: 'grid',
    fontSize: 13,
    gridTemplateColumns: 'max-content max-content 1fr',
    margin: 0,
    overflowY: 'auto',
    rowGap: 8,
  },
  entry: {
    display: 'contents',
  },
  term: {
    fontWeight: 600,
  },
  sample: {
    alignSelf: 'start',
    margin: 0,
  },
  explanation: {
    margin: 0,
  },
  actions: {
    display: 'flex',
    justifyContent: 'flex-end',
  },
});

export function LegendDialog() {
  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <button type="button" {...stylex.props(styles.button)}>
          Legend
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay {...stylex.props(styles.overlay)} />
        <Dialog.Content aria-modal="true" aria-describedby={undefined} {...stylex.props(styles.dialog)}>
          <Dialog.Title {...stylex.props(styles.title)}>Legend</Dialog.Title>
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
          <div {...stylex.props(styles.actions)}>
            <Dialog.Close asChild>
              <button type="button" {...stylex.props(styles.button)}>
                Close
              </button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
