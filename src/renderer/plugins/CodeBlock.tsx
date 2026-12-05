// A plugin's code: monospace text with a copy button. The code, title and
// language are hostile plugin output (ADR-0049 clause 16), so each renders only
// as a text child. The language is shown as a label; the app does no syntax
// highlighting.

import * as stylex from '@stylexjs/stylex';
import { useEffect, useRef, useState } from 'react';
import { IconButton } from '../components/IconButton';
import { CheckIcon, CopyIcon } from '../components/icons';
import { codeFrameStyles } from './codeFrame';

export const COPY_LABEL = 'Copy code';
export const COPIED_LABEL = 'Copied';
/** How long the button shows the check mark after a copy. */
export const COPIED_MS = 2000;

const styles = stylex.create({
  labels: {
    alignItems: 'baseline',
    display: 'flex',
    flexGrow: 1,
    gap: 'var(--space-4)',
    minWidth: 0,
  },
  language: {
    color: 'var(--color-text-muted)',
    fontFamily: 'var(--font-family-mono)',
    fontSize: 'var(--font-size-xs)',
    lineHeight: 'var(--line-height-tight)',
    overflowWrap: 'anywhere',
  },
});

export interface CodeBlockProps {
  code: string;
  title?: string | undefined;
  language?: string | undefined;
}

export function CodeBlock({ code, title, language }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      // A repeated copy restarts the check mark's full time.
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), COPIED_MS);
      setCopied(true);
    } catch {
      // The clipboard refused, so the button keeps offering to copy.
      setCopied(false);
    }
  };

  return (
    <div {...stylex.props(codeFrameStyles.root)}>
      <div {...stylex.props(codeFrameStyles.header)}>
        <div {...stylex.props(styles.labels)}>
          {title !== undefined && <p {...stylex.props(codeFrameStyles.title)}>{title}</p>}
          {language !== undefined && <span {...stylex.props(styles.language)}>{language}</span>}
        </div>
        {/* The icon button's size comes from a token, so swapping the icon and label never resizes it. */}
        <IconButton
          label={copied ? COPIED_LABEL : COPY_LABEL}
          icon={copied ? CheckIcon : CopyIcon}
          size="sm"
          onClick={() => void copy()}
        />
      </div>
      <pre {...stylex.props(codeFrameStyles.box)}>
        <code>{code}</code>
      </pre>
    </div>
  );
}
