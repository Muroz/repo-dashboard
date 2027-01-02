import * as Dialog from '@radix-ui/react-dialog';
import * as stylex from '@stylexjs/stylex';
import { dialogStyles } from '../components/dialogStyles';
import { Button } from '../components/patterns/Button';
import { NoteView } from './NoteView';

export const noteDialogStyles = stylex.create({
  body: {
    minHeight: 0,
    overflowY: 'auto',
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

/** Shows a whole note, rendered and scrollable. Escape closes it. */
export function NoteDialog({ open, onOpenChange, label, text, onEdit }: NoteDialogProps) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay {...stylex.props(dialogStyles.overlay)} />
        <Dialog.Content aria-describedby={undefined} {...stylex.props(dialogStyles.panel, dialogStyles.wide)}>
          <Dialog.Title {...stylex.props(dialogStyles.title)}>Note for {label}</Dialog.Title>
          <div data-testid="note-dialog-body" {...stylex.props(noteDialogStyles.body)}>
            <NoteView text={text} />
          </div>
          <div {...stylex.props(dialogStyles.actions)}>
            <Button variant="primary" onClick={onEdit}>
              Edit
            </Button>
            <Dialog.Close asChild>
              <Button variant="secondary">Close</Button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
