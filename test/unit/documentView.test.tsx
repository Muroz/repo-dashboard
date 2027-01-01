// @vitest-environment jsdom
// DocumentView draws a plugin document with the app's own elements, renders
// plugin strings only as text, and sends a link click to main's openLink
// instead of navigating (ADR-0049 clauses 3, 4 and 6). It draws a document the
// same on a plugin page opened with input as on one opened without.

import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginsApi } from '../../src/shared/types';
import { DocumentView } from '../../src/renderer/plugins/DocumentView';
import type { PluginActionHandlers } from '../../src/renderer/plugins/PluginActionRow';
import { PluginInputPage } from '../../src/renderer/plugins/PluginInputPage';
import { PluginNavPage } from '../../src/renderer/plugins/PluginNavPage';
import { exampleTaskStatus } from './helpers/exampleTaskPage';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const opened = () => vi.fn<PluginsApi['openLink']>().mockResolvedValue({ ok: true });

describe('DocumentView', () => {
  it('sends the raw href to openLink and prevents the default navigation', () => {
    const openLink = opened();
    // Not normalised: the href keeps its escapes, its case and its odd characters.
    const href = 'HTTPS://Example.com/a%20b?q=<x>#Frag';
    render(<DocumentView markdown={`See [the docs](${href}).`} openLink={openLink} />);
    const anchor = screen.getByRole('link', { name: 'the docs' });
    expect(anchor.getAttribute('href')).toBe(href);

    const click = createEvent.click(anchor);
    fireEvent(anchor, click);

    expect(click.defaultPrevented).toBe(true);
    expect(openLink).toHaveBeenCalledTimes(1);
    expect(openLink).toHaveBeenCalledWith(href);
  });

  it('passes a non-https href through unchanged for main to refuse', () => {
    const openLink = vi.fn<PluginsApi['openLink']>().mockResolvedValue({ ok: false, reason: 'REFUSED' });
    render(<DocumentView markdown="[x](file:///etc/passwd)" openLink={openLink} />);
    const anchor = screen.getByRole('link', { name: 'x' });
    const click = createEvent.click(anchor);
    fireEvent(anchor, click);
    expect(click.defaultPrevented).toBe(true);
    expect(openLink).toHaveBeenCalledWith('file:///etc/passwd');
  });

  it('swallows a rejected openLink call', async () => {
    const openLink = vi.fn<PluginsApi['openLink']>().mockRejectedValue(new Error('ipc closed'));
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      render(<DocumentView markdown="[x](https://example.com/)" openLink={openLink} />);
      fireEvent.click(screen.getByRole('link', { name: 'x' }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(openLink).toHaveBeenCalledTimes(1);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('draws each block type with its own element', () => {
    const markdown = [
      '# Title',
      '###### Small',
      '',
      'Some **bold**, *italic* and `code`.',
      '',
      '- one',
      '- two',
      '',
      '1. first',
      '',
      '> quoted',
      '',
      '| A | B |',
      '| - | - |',
      '| 1 | [x](https://example.com/) |',
      '',
      '```sh',
      'echo hi',
      '```',
    ].join('\n');
    const { container } = render(<DocumentView markdown={markdown} openLink={opened()} />);

    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Title');
    expect(screen.getByRole('heading', { level: 6 }).textContent).toBe('Small');
    expect(container.querySelector('strong')!.textContent).toBe('bold');
    expect(container.querySelector('em')!.textContent).toBe('italic');
    expect(container.querySelector('p code')!.textContent).toBe('code');
    expect([...container.querySelectorAll('ul > li')].map((li) => li.textContent)).toEqual(['one', 'two']);
    expect(container.querySelector('ol > li')!.textContent).toBe('first');
    expect(container.querySelector('blockquote')!.textContent).toBe('quoted');
    expect([...container.querySelectorAll('th')].map((th) => th.textContent)).toEqual(['A', 'B']);
    expect(container.querySelector('td a')!.getAttribute('href')).toBe('https://example.com/');
    const codes = [...container.querySelectorAll('pre code')].map((element) => element.textContent);
    // test/unit/mermaidBlock.test.tsx covers mermaid fences.
    expect(codes).toEqual(['echo hi']);
    expect(screen.getByText('sh')).toBeTruthy();
  });

  it('renders raw HTML as text and loads no image', () => {
    const html = '<img src=x onerror=alert(1)><script>alert(2)</script><iframe src="https://x/"></iframe>';
    const { container } = render(
      <DocumentView markdown={`${html}\n\n![alt](https://x/y.png)`} openLink={opened()} />,
    );
    expect(container.querySelector('img, script, iframe')).toBeNull();
    expect(container.querySelector('p')!.textContent).toBe(html);
    expect(container.textContent).not.toContain('alt');
  });

  it('draws paths and names that hold underscores as text, beside one inline code element', () => {
    const { container } = render(
      <DocumentView markdown="Files: `src/main/__tests__/`, src/renderer/__tests__/ and snake_case_name." openLink={opened()} />,
    );
    expect(container.querySelector('strong, em')).toBeNull();
    const codes = [...container.querySelectorAll('code')];
    expect(codes.map((element) => element.textContent)).toEqual(['src/main/__tests__/']);
    expect(container.querySelector('p')!.textContent).toBe('Files: src/main/__tests__/, src/renderer/__tests__/ and snake_case_name.');
  });
});

describe('DocumentView on plugin pages', () => {
  const handlers = (): PluginActionHandlers => ({
    declared: [],
    runAction: vi.fn(),
    onOpenJob: vi.fn(),
    openPage: vi.fn(),
  });

  /** The DocumentView root that holds the walkthrough summary, detached from the page. */
  async function documentRoot(page: ReactElement): Promise<Element> {
    render(page);
    await act(async () => {});
    const summary = await screen.findByText(/^Fix the login bug\./);
    const root = summary.parentElement!.cloneNode(true) as Element;
    cleanup();
    return root;
  }

  it("renders the task walkthrough the same on a page opened with input, less the leading heading its PageHeader shows", async () => {
    const status = exampleTaskStatus({ task: 't-1' });
    expect(status.primitives[0]).toMatchObject({ type: 'document' });
    const reply = { ok: true as const, value: status };

    const withInput = await documentRoot(
      <PluginInputPage
        openPage={async () => reply}
        cachedPage={async () => ({ entry: null })}
        pluginPath="/plugins/example"
        pageId="task"
        repoRealpath={null}
        input={{ task: 't-1' }}
        crumbs={[{ label: 'Example overview', onSelect: () => {} }]}
        actionHandlers={handlers()}
        openLink={opened()}
      />,
    );
    const withoutInput = await documentRoot(
      <PluginNavPage
        openPage={async () => reply}
        pluginPath="/plugins/example"
        pageId="task"
        title="Example task"
        actionHandlers={handlers()}
        openLink={opened()}
      />,
    );

    // Without input the walkthrough is its heading, the summary and files paragraphs and the list of steps.
    expect([...withoutInput.children].map((child) => child.tagName)).toEqual(['H2', 'P', 'P', 'UL']);
    expect(withoutInput.firstElementChild!.textContent).toBe('Task t-1');
    expect(withoutInput.querySelector('li')?.textContent).toBe('Reproduce the bug with a new test account');
    // With input the PageHeader shows `Task t-1`, so only the heading goes and the rest is the same markup.
    withoutInput.firstElementChild!.remove();
    expect(withInput.innerHTML).toBe(withoutInput.innerHTML);
    expect([...withInput.children].map((child) => child.tagName)).toEqual(['P', 'P', 'UL']);
  });
});
