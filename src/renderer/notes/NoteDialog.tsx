import * as Dialog from '@radix-ui/react-dialog';
import * as stylex from '@stylexjs/stylex';
import { NoteView } from './NoteView';

export const noteDialogStyles = stylex.create({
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
    maxWidth: 640,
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
  body: {
    minHeight: 0,
    overflowY: 'auto',
  },
  actions: {
    display: 'flex',
    gap: 8,
    justifyContent: 'flex-end',
  },
  button: {
    font: 'inherit',
    paddingBlock: 4,
    paddingInline: 10,
  },
});

export interface NoteDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** The repo's name, for the title. */
  label: string;
  /** The note's Markdown. */
  text: string;
  /** Called when the user picks Edit. The dialog does not close itself. */
  onEdit(): void;
}

const styles = noteDialogStyles;

/** Shows a whole note, rendered and scrollable. Escape closes it. */
export function NoteDialog({ open, onOpenChange, label, text, onEdit }: NoteDialogProps) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay {...stylex.props(styles.overlay)} />
        <Dialog.Content aria-describedby={undefined} {...stylex.props(styles.dialog)}>
          <Dialog.Title {...stylex.props(styles.title)}>Note for {label}</Dialog.Title>
          <div data-testid="note-dialog-body" {...stylex.props(styles.body)}>
            <NoteView text={text} />
          </div>
          <div {...stylex.props(styles.actions)}>
            <button type="button" onClick={onEdit} {...stylex.props(styles.button)}>
              Edit
            </button>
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
