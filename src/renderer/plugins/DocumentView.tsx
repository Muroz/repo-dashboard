// A plugin's document: restricted Markdown that `documentBlocks.ts` parses and
// this component draws with the app's own elements (ADR-0049 clauses 3 and 4).
// Every plugin string reaches React as a text child, except that a link's href
// also fills the anchor's `href` attribute. A link click goes to main through
// `openLink`, which checks the URL and asks the user first (clause 6); the
// renderer never navigates itself. `MermaidBlock` draws each mermaid fence.

import * as stylex from '@stylexjs/stylex';
import { useMemo, type MouseEvent, type ReactNode } from 'react';
import type { PluginsApi } from '../../shared/types';
import { CodeBlock } from './CodeBlock';
import { parseDocumentBlocks, type DocumentBlock, type DocumentInline } from './documentBlocks';
import { MermaidBlock } from './MermaidBlock';

type OpenLink = PluginsApi['openLink'];

const styles = stylex.create({
  root: {
    color: 'var(--color-text)',
    display: 'flex',
    flexDirection: 'column',
    fontSize: 'var(--font-size-md)',
    gap: 'var(--space-5)',
    lineHeight: 'var(--line-height-normal)',
    minWidth: 0,
    overflowWrap: 'anywhere',
  },
  stack: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-4)',
    minWidth: 0,
  },
  heading: {
    fontWeight: 'var(--font-weight-semibold)',
    lineHeight: 'var(--line-height-tight)',
    margin: 0,
  },
  h1: { fontSize: 'var(--font-size-2xl)' },
  h2: { fontSize: 'var(--font-size-xl)' },
  h3: { fontSize: 'var(--font-size-lg)' },
  h4: { fontSize: 'var(--font-size-md)' },
  paragraph: { margin: 0 },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-3)',
    margin: 0,
    paddingInlineStart: 'var(--space-7)',
  },
  quote: {
    borderInlineStartColor: 'var(--color-border-strong)',
    borderInlineStartStyle: 'solid',
    borderInlineStartWidth: 3,
    color: 'var(--color-text-muted)',
    margin: 0,
    paddingInlineStart: 'var(--space-5)',
  },
  inlineCode: {
    backgroundColor: 'var(--color-surface)',
    borderRadius: 'var(--radius-sm)',
    fontFamily: 'var(--font-family-mono)',
    fontSize: 'var(--font-size-sm)',
    paddingInline: 'var(--space-1)',
  },
  bold: { fontWeight: 'var(--font-weight-semibold)' },
  link: {
    color: {
      default: 'var(--color-link)',
      ':hover': 'var(--color-link-hover)',
    },
    textDecoration: 'underline',
  },
  tableWrap: {
    maxWidth: '100%',
    overflowX: 'auto',
  },
  table: {
    borderCollapse: 'collapse',
    fontSize: 'var(--font-size-sm)',
    width: '100%',
  },
  cell: {
    borderBottomColor: 'var(--color-border)',
    borderBottomStyle: 'solid',
    borderBottomWidth: 1,
    paddingBlock: 'var(--space-2)',
    paddingInline: 'var(--space-4)',
    textAlign: 'start',
    verticalAlign: 'top',
  },
  headCell: {
    color: 'var(--color-text-muted)',
    fontWeight: 'var(--font-weight-medium)',
  },
});

const HEADING_STYLES = [styles.h1, styles.h2, styles.h3, styles.h4, styles.h4, styles.h4] as const;
const HEADING_TAGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;

function Inlines({ content, openLink }: { content: readonly DocumentInline[]; openLink: OpenLink }): ReactNode {
  return content.map((part, index) => {
    switch (part.type) {
      case 'text':
        return part.text;
      case 'code':
        return (
          <code key={index} {...stylex.props(styles.inlineCode)}>
            {part.text}
          </code>
        );
      case 'bold':
        return (
          <strong key={index} {...stylex.props(styles.bold)}>
            <Inlines content={part.content} openLink={openLink} />
          </strong>
        );
      case 'italic':
        return (
          <em key={index}>
            <Inlines content={part.content} openLink={openLink} />
          </em>
        );
      case 'link': {
        const open = (event: MouseEvent<HTMLAnchorElement>) => {
          event.preventDefault();
          // The document shows nothing for a refused, cancelled or failed open,
          // and drops a rejected call rather than leave it unhandled.
          openLink(part.href).catch(() => {});
        };
        return (
          <a key={index} href={part.href} onClick={open} {...stylex.props(styles.link)}>
            <Inlines content={part.content} openLink={openLink} />
          </a>
        );
      }
    }
  });
}

function Blocks({ blocks, openLink }: { blocks: readonly DocumentBlock[]; openLink: OpenLink }): ReactNode {
  return blocks.map((block, index) => <Block key={index} block={block} openLink={openLink} />);
}

function Block({ block, openLink }: { block: DocumentBlock; openLink: OpenLink }) {
  switch (block.type) {
    case 'heading': {
      const Tag = HEADING_TAGS[block.level - 1]!;
      return (
        <Tag {...stylex.props(styles.heading, HEADING_STYLES[block.level - 1])}>
          <Inlines content={block.content} openLink={openLink} />
        </Tag>
      );
    }
    case 'paragraph':
      return (
        <p {...stylex.props(styles.paragraph)}>
          <Inlines content={block.content} openLink={openLink} />
        </p>
      );
    case 'list': {
      const Tag = block.ordered ? 'ol' : 'ul';
      return (
        <Tag {...stylex.props(styles.list)}>
          {block.items.map((item, index) => (
            <li key={index}>
              <div {...stylex.props(styles.stack)}>
                <Blocks blocks={item} openLink={openLink} />
              </div>
            </li>
          ))}
        </Tag>
      );
    }
    case 'code':
      return <CodeBlock code={block.text} language={block.language} />;
    case 'mermaid':
      return <MermaidBlock source={block.source} />;
    case 'table':
      return (
        <div {...stylex.props(styles.tableWrap)}>
          <table {...stylex.props(styles.table)}>
            <thead>
              <tr>
                {block.header.map((cell, index) => (
                  <th key={index} scope="col" {...stylex.props(styles.cell, styles.headCell)}>
                    <Inlines content={cell} openLink={openLink} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, index) => (
                    <td key={index} {...stylex.props(styles.cell)}>
                      <Inlines content={cell} openLink={openLink} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'quote':
      return (
        <blockquote {...stylex.props(styles.quote, styles.stack)}>
          <Blocks blocks={block.blocks} openLink={openLink} />
        </blockquote>
      );
  }
}

export interface DocumentViewProps {
  /** The plugin's Markdown, as the plugin returned it. */
  markdown: string;
  /** `window.repoDashboard.plugins.openLink`; takes the link's href as the document wrote it. */
  openLink: OpenLink;
}

export function DocumentView({ markdown, openLink }: DocumentViewProps) {
  const blocks = useMemo(() => parseDocumentBlocks(markdown), [markdown]);
  return (
    <div {...stylex.props(styles.root)}>
      <Blocks blocks={blocks} openLink={openLink} />
    </div>
  );
}
