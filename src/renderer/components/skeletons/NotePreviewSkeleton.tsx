import { NOTE_BAR_ROWS } from '../rowLayout';
import { SkeletonRows } from './SkeletonRows';

/** Stands in for a note preview until `notes.json` has loaded. */
export function NotePreviewSkeleton() {
  return <SkeletonRows rows={NOTE_BAR_ROWS} label="Loading note" testId="note-preview-skeleton" />;
}
