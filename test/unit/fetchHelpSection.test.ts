// ADR-0038 clauses 1 and 2: the build bundles the README.md section headed
// "Set up git access before Fetch on refresh" into the renderer, and fails
// when that section is missing or empty.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { afterAll, describe, expect, it } from 'vitest';
import { FETCH_HELP_HEADING, extractFetchHelpSection } from '../../scripts/fetchHelpSection.mts';
import { readFetchHelpSection, rendererBuildOptions } from '../../scripts/rendererBuild.mts';
import { FETCH_HELP_MARKDOWN, FETCH_HELP_TITLE } from '../../src/renderer/fetchHelpSection';

const README = path.resolve(__dirname, '../../README.md');

describe('extractFetchHelpSection', () => {
  it('returns the body up to the next heading of the same level, trimming blank lines', () => {
    const markdown = [
      '# Title',
      '',
      '## Set up git access before Fetch on refresh',
      '',
      '',
      'Run ssh-add.',
      '',
      '### SSH',
      '',
      'Load your key.',
      '',
      '## Checks',
      'Not part of it.',
    ].join('\n');
    expect(extractFetchHelpSection(markdown)).toBe(
      ['Run ssh-add.', '', '### SSH', '', 'Load your key.'].join('\n'),
    );
  });

  it('stops at a higher-level heading', () => {
    const markdown = '### Set up git access before Fetch on refresh\nBody.\n## Next\nOther.';
    expect(extractFetchHelpSection(markdown)).toBe('Body.');
  });

  it('runs to the end of the file when no later heading closes it', () => {
    const markdown = '## Set up git access before Fetch on refresh\r\n\r\nLine one.\r\nLine two.\r\n\r\n';
    expect(extractFetchHelpSection(markdown)).toBe('Line one.\nLine two.');
  });

  it('ignores # lines inside fenced code blocks, indented or not', () => {
    const markdown = [
      '## Set up git access before Fetch on refresh',
      '- Item:',
      '',
      '  ```sh',
      '# not a heading',
      '  ```',
      '~~~',
      '## also not a heading',
      '~~~',
      'After.',
      '## Next',
    ].join('\n');
    expect(extractFetchHelpSection(markdown)).toBe(
      ['- Item:', '', '  ```sh', '# not a heading', '  ```', '~~~', '## also not a heading', '~~~', 'After.'].join(
        '\n',
      ),
    );
  });

  it('does not match the heading text inside a fenced code block', () => {
    const markdown = '```\n## Set up git access before Fetch on refresh\n```\nBody.';
    expect(() => extractFetchHelpSection(markdown)).toThrow(FETCH_HELP_HEADING);
  });

  it('accepts a closing # sequence on the heading', () => {
    expect(extractFetchHelpSection('## Set up git access before Fetch on refresh ##\nBody.')).toBe('Body.');
  });

  it('throws naming the heading when no heading has exactly that text', () => {
    for (const markdown of [
      '# Title\n\nNothing here.',
      '## Set up git access before Fetch on refresh, step by step\nBody.',
      '## set up git access before fetch on refresh\nBody.',
      '##Set up git access before Fetch on refresh\nBody.',
      'Set up git access before Fetch on refresh\nBody.',
    ]) {
      expect(() => extractFetchHelpSection(markdown), markdown).toThrow(FETCH_HELP_HEADING);
    }
  });

  it('throws naming the heading when the section is empty or whitespace only', () => {
    for (const markdown of [
      '## Set up git access before Fetch on refresh',
      '## Set up git access before Fetch on refresh\n\n## Next\nOther.',
      '## Set up git access before Fetch on refresh\n   \n\t\n# Next',
    ]) {
      expect(() => extractFetchHelpSection(markdown), JSON.stringify(markdown)).toThrow(FETCH_HELP_HEADING);
    }
  });

  it("finds a non-empty section in the repo's README.md", () => {
    const section = extractFetchHelpSection(readFileSync(README, 'utf8'));
    expect(section.trim()).not.toBe('');
    expect(section).toContain('ssh-add');
    expect(section).toContain('credential');
  });
});

describe('bundling the section into the renderer', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'fetch-help-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  const expected = extractFetchHelpSection(readFileSync(README, 'utf8'));

  it('defines __FETCH_HELP_MARKDOWN__ in the renderer build from README.md', () => {
    const define = rendererBuildOptions(tmp).define ?? {};
    expect(define['__FETCH_HELP_MARKDOWN__']).toBe(JSON.stringify(expected));
    expect(define['process.env.NODE_ENV']).toBe('"production"');
  });

  it('fails the renderer build options when README.md lacks the section', () => {
    const readme = path.join(tmp, 'README.md');
    writeFileSync(readme, '# Title\n\nNo help here.\n');
    expect(() => readFetchHelpSection(readme)).toThrow(FETCH_HELP_HEADING);
    expect(() => rendererBuildOptions(tmp, readme)).toThrow(FETCH_HELP_HEADING);
  });

  it('compiles the README section into src/renderer/fetchHelpSection.ts', async () => {
    const result = await build({
      entryPoints: ['src/renderer/fetchHelpSection.ts'],
      bundle: true,
      write: false,
      format: 'cjs',
      platform: 'browser',
      define: rendererBuildOptions(tmp).define ?? {},
    });
    const code = result.outputFiles[0]!.text;
    expect(code).not.toContain('__FETCH_HELP_MARKDOWN__');
    const module = { exports: {} as Record<string, unknown> };
    new Function('module', 'exports', code)(module, module.exports);
    expect(module.exports['FETCH_HELP_MARKDOWN']).toBe(expected);
    expect(module.exports['FETCH_HELP_TITLE']).toBe(FETCH_HELP_HEADING);
  });

  it('gives the same section to tests through the Vitest define', () => {
    expect(FETCH_HELP_MARKDOWN).toBe(expected);
    expect(FETCH_HELP_TITLE).toBe(FETCH_HELP_HEADING);
  });
});
