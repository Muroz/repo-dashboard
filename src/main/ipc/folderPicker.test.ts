import { describe, expect, it, vi } from 'vitest';
import { createFolderPicker } from './folderPicker';

const options: { properties: ['openDirectory'] } = { properties: ['openDirectory'] };
const picked = { canceled: false, filePaths: ['/work'] };

function setup(owner: object | null) {
  const fromWebContents = vi.fn((_sender: unknown) => owner);
  const showOpenDialog = vi.fn(async (..._args: unknown[]) => picked);
  const pick = createFolderPicker({ fromWebContents, dialog: { showOpenDialog } });
  return { pick, fromWebContents, showOpenDialog };
}

describe('createFolderPicker', () => {
  it('attaches the dialog to the window that asked', async () => {
    const owner = { id: 1 };
    const { pick, fromWebContents, showOpenDialog } = setup(owner);
    await expect(pick({ sender: 'contents-1' }, options)).resolves.toBe(picked);
    expect(fromWebContents).toHaveBeenCalledWith('contents-1');
    expect(showOpenDialog).toHaveBeenCalledWith(owner, options);
  });

  it('opens the dialog unparented when no window owns the sender', async () => {
    const { pick, showOpenDialog } = setup(null);
    await expect(pick({ sender: 'gone' }, options)).resolves.toBe(picked);
    expect(showOpenDialog).toHaveBeenCalledWith(options);
    expect(showOpenDialog.mock.calls[0]).toHaveLength(1);
  });
});
