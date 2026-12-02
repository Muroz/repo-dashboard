// The Tiptap setup that both the note editor and the read-only note view use,
// so a note looks the same in both and round-trips through one Markdown
// dialect.

import { Extension, type AnyExtension, type Editor } from '@tiptap/core';
import { HardBreak } from '@tiptap/extension-hard-break';
import { Link } from '@tiptap/extension-link';
import type { Node as PmNode } from '@tiptap/pm/model';
import { TaskItem } from '@tiptap/extension-task-item';
import { TaskList } from '@tiptap/extension-task-list';
import { Text } from '@tiptap/extension-text';
import { StarterKit } from '@tiptap/starter-kit';
import { Markdown, type MarkdownStorage } from 'tiptap-markdown';

/**
 * Turns off Markdown image syntax, so `![alt](url)` parses as `!` and a link.
 * The app loads no remote content (ADR-0002 clause 1), and with no image node
 * an image would otherwise vanish from the note.
 */
const ImagesAsLinks = Extension.create({
  name: 'imagesAsLinks',
  addStorage() {
    return {
      markdown: {
        parse: {
          setup(markdownit: { disable(rule: string): unknown }) {
            markdownit.disable('image');
          },
        },
      },
    };
  },
});

/**
 * Notes written before Markdown support are plain text, one thought per line.
 * With `breaks: true` each newline parses as a hard break. This writes a break
 * that follows text as a bare newline, so an edited plain-text note keeps its
 * lines as they were. A break with no text before it is written as `\` plus
 * newline, a break inside a heading as a space, and a break at the end of a
 * block as nothing.
 */
const LineBreak = HardBreak.extend({
  addStorage() {
    return {
      markdown: {
        serialize(state: SerializerState, node: PmNode, parent: PmNode, index: number) {
          // A break at the end of a block has nothing after it to break from.
          let last = true;
          for (let next = index + 1; next < parent.childCount; next++) {
            if (parent.child(next).type !== node.type) last = false;
          }
          if (last) return;
          // A `#` heading is one line in Markdown, so it cannot hold a break.
          if (parent.type.name !== 'paragraph') {
            state.write(' ');
            return;
          }
          // A bare newline is a break only after text: a blank line ends the
          // paragraph, and Markdown trims a newline at its start.
          const afterText = index > 0 && parent.child(index - 1).type !== node.type;
          state.write(afterText ? '\n' : '\\\n');
        },
      },
    };
  },
});

interface SerializerState {
  out: string;
  inAutolink?: boolean;
  write(text?: string): void;
  text(text: string, escape?: boolean): void;
}

/**
 * Escapes what would start a block at the start of a line: a heading, list,
 * quote or setext underline. prosemirror-markdown escapes these only at the
 * start of a block, not after a line break.
 */
export function escapeLineStart(line: string): string {
  return line
    .replace(/^(\s*)(#{1,6})(?=\s|$)/, '$1\\$2')
    .replace(/^(\s*)([-+>=])/, '$1\\$2')
    .replace(/^(\s*\d+)([.)])/, '$1\\$2');
}

/** Writes text the way tiptap-markdown does, but also escapes a line that follows a line break. */
const MarkdownText = Text.extend({
  addStorage() {
    return {
      markdown: {
        serialize(state: SerializerState, node: PmNode, parent: PmNode, index: number) {
          // Escape `<` and `>` so raw HTML stays text, and `&` first so typed
          // `&lt;` stays text too. Markdown reads an autolink's URL as written,
          // with no escapes.
          const raw = node.text ?? '';
          const escape = !state.inAutolink;
          const text = escape ? raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : raw;
          const afterBreak = index > 0 && parent.child(index - 1).type.name === LineBreak.name;
          if (!afterBreak) {
            state.text(text, escape);
            return;
          }
          // Flush list and quote prefixes first, so `start` is where this text begins.
          state.write();
          const start = state.out.length;
          state.text(text, escape);
          if (/\n[\s>]*$/.test(state.out.slice(0, start))) {
            state.out = state.out.slice(0, start) + escapeLineStart(state.out.slice(start));
          }
        },
      },
    };
  },
});

/** Gives task lists the `tight` attribute tiptap-markdown gives the other lists, so items keep no blank line between them. */
const TightTaskLists = Extension.create({
  name: 'tightTaskLists',
  addGlobalAttributes() {
    return [
      {
        types: ['taskList'],
        attributes: {
          tight: {
            default: true,
            parseHTML: (element: HTMLElement) =>
              element.getAttribute('data-tight') === 'true' || element.querySelector('p') === null,
            renderHTML: (attributes: Record<string, unknown>) => ({ 'data-tight': attributes.tight ? 'true' : null }),
          },
        },
      },
    ];
  },
});

export function noteExtensions(): AnyExtension[] {
  return [
    StarterKit.configure({
      // Markdown has no underline, and tiptap-markdown would write it as HTML.
      underline: false,
      // It adds a paragraph after a final heading or code block on the first
      // transaction, which would count as an edit and rewrite an untouched note.
      trailingNode: false,
      link: false,
      hardBreak: false,
      text: false,
    }),
    LineBreak,
    MarkdownText,
    TightTaskLists,
    Link.configure({
      // The note components open links themselves, through main.
      openOnClick: false,
      autolink: false,
      linkOnPaste: false,
      HTMLAttributes: { target: null, rel: 'noopener noreferrer nofollow' },
    }),
    TaskList,
    TaskItem.configure({ nested: true }),
    Markdown.configure({
      // Raw HTML in a note stays text (ADR-0002 clause 1).
      html: false,
      linkify: false,
      breaks: true,
      transformPastedText: true,
      transformCopiedText: false,
    }),
    ImagesAsLinks,
  ];
}

/** The editor's document as Markdown. */
export function getMarkdown(editor: Editor): string {
  return (editor.storage as unknown as { markdown: MarkdownStorage }).markdown.getMarkdown();
}
