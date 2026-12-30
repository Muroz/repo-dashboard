// @vitest-environment jsdom
// ADR-0017 clause 7 for Settings, Orphaned notes, the Legend and every dialog:
// each button, field, select and checkbox has a hover colour from a
// `--color-*-hover` token and the `--focus-ring-*` ring. jsdom applies no
// StyleX CSS, so the test checks the atomic classes. StyleX names a class after
// its property, value and pseudo-class, so the classes of a `:hover` value
// built here match the ones a component carries for the same value.
// `e2e/settingsDialogs.spec.ts` checks the rings in the running app.

import '../../src/renderer/notes/testDom';
import { readFileSync } from 'node:fs';
import * as stylex from '@stylexjs/stylex';
import type { Editor } from '@tiptap/core';
import postcss from 'postcss';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NoteRecord, OrphansApi, RepoEntry, SettingsApi, Theme } from '../../src/shared/types';
import { controlStyles } from '../../src/renderer/components/controlStyles';
import { FetchHelpProvider } from '../../src/renderer/components/FetchHelpDialog';
import { LegendDialog } from '../../src/renderer/components/LegendDialog';
import type { GroupsState } from '../../src/renderer/hooks/useGroups';
import { NoteDialog } from '../../src/renderer/notes/NoteDialog';
import { NoteEditor } from '../../src/renderer/notes/NoteEditor';
import { NOTE_CONTENT_CLASS } from '../../src/renderer/notes/noteStyles';
import { OrphanedNotesView } from '../../src/renderer/views/OrphanedNotes';
import { SettingsView } from '../../src/renderer/views/Settings';

afterEach(cleanup);

const classesOf = (props: { className?: string | undefined }) => (props.className ?? '').split(' ').filter(Boolean);

const RING = classesOf(stylex.props(controlStyles.focusRing));

// Every `:hover` value a control in these views may use.
const hovers = stylex.create({
  controlBg: { backgroundColor: { default: null, ':hover': 'var(--color-control-bg-hover)' } },
  controlBorder: { borderColor: { default: null, ':hover': 'var(--color-control-border-hover)' } },
  accentBg: { backgroundColor: { default: null, ':hover': 'var(--color-accent-hover)' } },
  accentBorder: { borderColor: { default: null, ':hover': 'var(--color-accent-hover)' } },
  accentColor: { accentColor: { default: null, ':hover': 'var(--color-accent-hover)' } },
  surface: { backgroundColor: { default: null, ':hover': 'var(--color-surface-hover)' } },
  link: { color: { default: null, ':hover': 'var(--color-link-hover)' } },
});
const HOVER = new Set(Object.values(hovers).flatMap((style) => classesOf(stylex.props(style))));

const INTERACTIVE = 'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])';

/** Every keyboard-reachable control on the page, apart from the focus guards Radix places around a dialog. */
function controls() {
  return [...document.body.querySelectorAll<HTMLElement>(INTERACTIVE)]
    .filter((element) => !element.hasAttribute('data-radix-focus-guard'))
    // The note body is ProseMirror's own element, styled by `notes/noteStyles.ts`.
    .filter((element) => element.getAttribute('role') !== 'textbox' || element.tagName === 'INPUT')
    .map((element) => ({
      name: element.getAttribute('aria-label') ?? (element.textContent ?? '').trim(),
      ringed: RING.every((name) => element.classList.contains(name)),
      hovered: [...element.classList].some((name) => HOVER.has(name)),
    }));
}

function expectStyled(names: string[]) {
  const found = controls();
  expect(found.map((control) => control.name)).toEqual(expect.arrayContaining(names));
  expect(found.filter((control) => !control.ringed).map((control) => control.name)).toEqual([]);
  expect(found.filter((control) => !control.hovered).map((control) => control.name)).toEqual([]);
}

const settle = () => act(async () => {});

function settingsApi(): SettingsApi {
  return {
    getTheme: vi.fn(async (): Promise<Theme> => 'system'),
    setTheme: vi.fn(async (theme: Theme) => theme),
    getFetchOnRefresh: vi.fn(async () => false),
    setFetchOnRefresh: vi.fn(async (on: boolean) => on),
    getAllowFastForward: vi.fn(async () => false),
    setAllowFastForward: vi.fn(async (on: boolean) => on),
    getShowHostCounts: vi.fn(async () => false),
    setShowHostCounts: vi.fn(async (on: boolean) => on),
    getScanSettings: vi.fn(async () => ({ roots: ['/code'], ignorePatterns: ['**/archive'], skipList: ['node_modules'] })),
    addRootViaPicker: vi.fn(async () => null),
    removeRoot: vi.fn(async () => []),
    addIgnorePattern: vi.fn(async () => ({ ok: true as const, list: [] })),
    removeIgnorePattern: vi.fn(async () => []),
    addSkipEntry: vi.fn(async () => ({ ok: true as const, list: [] })),
    removeSkipEntry: vi.fn(async () => []),
    resetSkipList: vi.fn(async () => []),
    getPluginSettingsSections: vi.fn(async () => []),
    setPluginSettingValue: vi.fn(async () => ({ ok: false as const, error: 'STALE' as const })),
    plugins: {
      list: vi.fn(async () => [
        { path: '/p/on', kind: 'executable' as const, enabled: true, approvedHashes: { command: 'a' } },
        { path: '/p/off', kind: 'folder' as const, enabled: false, approvedHashes: null },
      ]),
      summaries: vi.fn(async () => [
        { path: '/p/on', kind: 'executable' as const, enabled: true, status: 'Enabled' as const, name: 'On', version: '1.0.0', describe: { contributions: [] } },
        { path: '/p/off', kind: 'folder' as const, enabled: false, status: 'Needs review' as const, name: 'off', version: null, describe: null },
      ]),
      pick: vi.fn(async () => ({ canceled: true as const })),
      review: vi.fn(async (path: string) => ({
        stage: 'review' as const,
        path,
        kind: 'folder' as const,
        commandPath: `${path}/run`,
        result: { ok: true as const, value: { contributions: [] } },
        hashes: { command: 'a', manifest: 'b' },
      })),
      confirmWarning: vi.fn(async (path: string) => ({ stage: 'warning' as const, path })),
      approve: vi.fn(async () => ({ ok: true as const })),
      disable: vi.fn(async () => ({ ok: true as const })),
      remove: vi.fn(async () => ({ ok: true as const })),
      openLink: vi.fn(async () => ({ ok: true as const })),
      openPage: vi.fn(async () => ({ ok: false as const, kind: 'STALE' as const, message: '', stderr: '' })),
      contributions: vi.fn(async () => []),
      onCardResult: vi.fn(() => () => {}),
    },
  };
}

function groupsState(): GroupsState {
  const ok = vi.fn(async () => ({ ok: true as const, changeToken: null, undoMs: 0 }));
  return {
    loaded: true,
    groups: [
      { id: 'g1', name: 'Work' },
      { id: 'g2', name: 'Side' },
    ],
    members: [],
    reload: vi.fn(async () => {}),
    createGroup: ok,
    renameGroup: ok,
    deleteGroup: ok,
    moveRepoToGroup: ok,
    moveGroup: vi.fn(async () => ({ ok: true as const })),
    moveRepos: ok,
    createGroupWithMembers: ok,
    undoGroupChange: vi.fn(async () => ({ ok: true as const })),
  };
}

const orphan: NoteRecord = {
  id: 'orphan',
  realpath: '/old/app',
  normalizedOriginUrl: null,
  lastKnownPath: '/old/app',
  lastKnownRemote: null,
  text: 'Remember to rebase',
  updatedAt: '2026-11-01T00:00:00.000Z',
  orphaned: true,
};

const target: RepoEntry = { id: '/code/beta', name: 'beta', path: '/code/beta', displayPath: '~/code/beta', status: 'loaded' };

function orphansApi(): OrphansApi {
  return {
    listOrphanedNotes: vi.fn(async () => [orphan]),
    reattachNote: vi.fn(async () => ({ ok: false as const, code: 'CONFLICT' as const })),
    deleteOrphanedNote: vi.fn(async () => ({ ok: true as const })),
  };
}

async function renderOrphans() {
  render(
    <OrphanedNotesView
      api={orphansApi()}
      entries={[target]}
      noteTexts={new Map([[target.id, 'Beta note']])}
      reloadKey={0}
      onNotesChanged={vi.fn()}
    />,
  );
  await settle();
}

describe('hover and focus ring on every control in Settings, Orphaned notes, the Legend and dialogs', () => {
  it('builds the ring and hover classes it checks against', () => {
    expect(RING).toHaveLength(4);
    expect(HOVER.size).toBe(Object.keys(hovers).length);
  });

  it('Settings', async () => {
    render(
      <FetchHelpProvider>
        <SettingsView api={settingsApi()} groups={groupsState()} />
      </FetchHelpProvider>,
    );
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Rename Work' }));
    expectStyled([
      'New name for Work',
      'Save',
      'Cancel',
      'Rename Side',
      'Delete Side',
      'New group name',
      'Add group',
      'Remove /code',
      'Add folder…',
      'How to set up git access',
      'Remove **/archive',
      'New ignore pattern',
      'Add',
      'Remove node_modules',
      'New skip list entry',
      'Reset to defaults',
      'On 1.0.0 Enabled',
      'off Needs review',
      'Add plugin…',
    ]);
    // `expectStyled` checks every control, these unnamed ones included: the
    // three switches and the three theme radios, named by their labels.
    expect(controls().filter((control) => control.name === '')).toHaveLength(6);
    expect(screen.getAllByRole('switch')).toHaveLength(3);
    expect(screen.getAllByRole('radio')).toHaveLength(3);

    // An enabled plugin's details and their Disable, Remove and Back buttons.
    fireEvent.click(screen.getByRole('button', { name: 'On 1.0.0 Enabled' }));
    await settle();
    expectStyled(['Disable', 'Remove', 'Back']);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await settle();

    // The plugin review screen and its Enable button, filled with the accent.
    fireEvent.click(screen.getByRole('button', { name: 'off Needs review' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    await settle();
    expectStyled(['Enable', 'Cancel']);
  });

  it('Orphaned notes and its Reattach dialog', async () => {
    await renderOrphans();
    expectStyled(['Reattach note from /old/app', 'Delete note from /old/app']);
    fireEvent.click(screen.getByRole('button', { name: 'Reattach note from /old/app' }));
    expectStyled(['beta~/code/beta', 'Cancel']);
  });

  it('the Replace or Merge confirmation', async () => {
    await renderOrphans();
    fireEvent.click(screen.getByRole('button', { name: 'Reattach note from /old/app' }));
    fireEvent.click(screen.getByRole('button', { name: /^beta/ }));
    await settle();
    expect(screen.getByRole('alertdialog', { name: 'beta already has a note' })).toBeTruthy();
    expectStyled(['Cancel', 'Merge', 'Replace']);
  });

  it('the Delete confirmation', async () => {
    await renderOrphans();
    fireEvent.click(screen.getByRole('button', { name: 'Delete note from /old/app' }));
    expect(screen.getByRole('alertdialog', { name: 'Delete this note?' })).toBeTruthy();
    expectStyled(['Cancel', 'Delete']);
  });

  it('the Legend button and dialog', () => {
    render(<LegendDialog />);
    expectStyled(['Legend']);
    fireEvent.click(screen.getByRole('button', { name: 'Legend' }));
    expectStyled(['Legend', 'Close']);
  });

  it('the full-note dialog', () => {
    render(<NoteDialog open onOpenChange={vi.fn()} label="app" text="Ship it" onEdit={vi.fn()} />);
    expectStyled(['Edit', 'Close']);
  });

  // Tiptap draws these checkboxes outside React, so `noteContent.css` styles them.
  it('the task checkboxes in the full-note dialog', () => {
    render(<NoteDialog open onOpenChange={vi.fn()} label="app" text="- [ ] Ship it" onEdit={vi.fn()} />);
    const checkbox = screen.getByRole('dialog').querySelector('input[type="checkbox"]');
    expect(checkbox?.closest(`.${NOTE_CONTENT_CLASS}`)).not.toBeNull();

    const rules = new Map<string, Map<string, string>>();
    postcss.parse(readFileSync('src/renderer/notes/noteContent.css', 'utf8')).walkRules((rule) => {
      const decls = new Map<string, string>();
      rule.walkDecls((decl) => void decls.set(decl.prop, decl.value));
      rules.set(rule.selector, decls);
    });
    const selector = `.${NOTE_CONTENT_CLASS} input[type="checkbox"]`;
    expect(rules.get(`${selector}:hover`)?.get('accent-color')).toBe('var(--color-accent-hover)');
    expect(rules.get(`${selector}:focus-visible`)?.get('outline')).toBe(
      'var(--focus-ring-width) solid var(--focus-ring-color)',
    );
    expect(rules.get(`${selector}:focus-visible`)?.get('outline-offset')).toBe('var(--focus-ring-offset)');
  });

  it('loads noteContent.css with the app', () => {
    expect(readFileSync('src/renderer/renderer.ts', 'utf8')).toContain("import './notes/noteContent.css';");
  });

  it('the note editor toolbar and link bar', () => {
    render(<NoteEditor initialText="**word**" label="app" onChange={vi.fn()} onBlur={vi.fn()} />);
    expectStyled(['Bold', 'Italic', 'Heading 1', 'Code block', 'Link']);
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    // The URL field has a `<label>`, not an aria-label, so `controls()` lists it unnamed.
    expect(screen.getByRole('textbox', { name: 'URL' })).toBeTruthy();
    expectStyled(['Apply', 'Cancel']);
  });

  // A pressed tool swaps in accent border colours, so it needs its own accent hover.
  it.each([
    { tool: 'Bold', text: '**word**' },
    { tool: 'Link', text: '[word](https://example.com)' },
  ])('the pressed $tool tool keeps an accent hover', async ({ tool, text }) => {
    render(<NoteEditor initialText={text} label="app" onChange={vi.fn()} onBlur={vi.fn()} />);
    // Tiptap puts its editor on the content element. A link mark doesn't
    // extend past its last letter, so once autofocus has moved the caret to
    // the end, move it inside the word.
    await settle();
    const content = screen.getByRole('textbox', { name: 'Note for app' }) as HTMLElement & { editor: Editor };
    act(() => void content.editor.commands.setTextSelection(2));
    await settle();
    const button = screen.getByRole('button', { name: tool });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect([...button.classList]).toEqual(expect.arrayContaining(classesOf(stylex.props(hovers.accentBorder))));
  });
});
