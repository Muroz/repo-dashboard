// A job's thread primitive: a timeline of plugin and user messages, oldest
// first, each with its sender, its time and a body drawn through PluginView
// (ADR-0058 clause 10). A decision in a body draws in place, and the user's
// answer is the message after it. The sender label is the app's own text.
// The time and every body value came from the plugin and render only as text
// or through the primitive components (ADR-0058 clauses 2 and 16). The time
// also goes in a `dateTime` attribute, which React sets as plain text.
//
// When `acceptsText` is exactly `true`, a reply box sits at the bottom and
// sends the user's text to main as a plain string (clause 11).

import * as stylex from '@stylexjs/stylex';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { ThreadPrimitive } from '../../shared/pluginViews';
import type { JobCallReply } from '../../shared/types';
import { controlStyles } from '../components/controlStyles';
import { Button } from '../components/patterns/Button';
import { useJobsStore } from '../store/jobsStore';
import { answerFailureCard } from './DecisionBlock';
import type { ListTargetHandlers } from './List';
import { PluginErrorCard } from './PluginErrorCard';
import { PluginView, type PluginViewJob } from './PluginView';

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-group)',
    minWidth: 0,
  },
  messages: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-group)',
    listStyle: 'none',
    margin: 0,
    maxHeight: 'var(--thread-messages-max-height)',
    minWidth: 0,
    overflowY: 'auto',
    // ThreadBlock keeps the reading position itself.
    overflowAnchor: 'none',
    padding: 0,
  },
  message: {
    borderLeftColor: 'var(--color-border)',
    borderLeftStyle: 'solid',
    borderLeftWidth: 2,
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-item)',
    minWidth: 0,
    paddingLeft: 'var(--space-group)',
  },
  userMessage: {
    borderLeftColor: 'var(--color-accent)',
  },
  header: {
    alignItems: 'baseline',
    display: 'flex',
    gap: 'var(--space-item)',
    minWidth: 0,
  },
  sender: {
    color: 'var(--color-text)',
    fontSize: 'var(--font-size-sm)',
    fontWeight: 'var(--font-weight-semibold)',
  },
  time: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-sm)',
    overflowWrap: 'anywhere',
  },
  reply: {
    backgroundColor: 'var(--color-surface-raised)',
    borderTopColor: 'var(--color-border)',
    borderTopStyle: 'solid',
    borderTopWidth: 1,
    bottom: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-item)',
    paddingTop: 'var(--space-item)',
    position: 'sticky',
  },
  replyLabel: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-sm)',
  },
  replyRow: {
    alignItems: 'flex-end',
    display: 'flex',
    gap: 'var(--space-item)',
  },
  replyText: {
    flexGrow: 1,
    lineHeight: 'var(--line-height-normal)',
    minHeight: 'var(--row-height-lg)',
    minWidth: 0,
    resize: 'vertical',
  },
});

type Failure = Extract<JobCallReply, { ok: false }>;

// How close to the bottom, in pixels, still counts as at the bottom. Browsers
// round scroll positions, so an exact match can miss by one.
const AT_BOTTOM_SLACK = 1;

// Fixed text: it doesn't repeat the rejection, which may hold anything.
export const REPLY_UNREACHABLE_MESSAGE = 'The app could not send the reply to the job.';

export const SENDER_LABELS = { plugin: 'Plugin', user: 'You' } as const;

/** The body without any nested thread, which a message body never holds (ADR-0058 clause 10). */
function bodyWithoutThreads(body: readonly unknown[]): unknown[] {
  return body.filter(
    (entry) => typeof entry !== 'object' || entry === null || (entry as { type?: unknown }).type !== 'thread',
  );
}

/** The time in the user's locale, or the plugin's string as it came when it is not a date. */
function shownTime(time: string): string {
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? time : date.toLocaleString();
}

/** Which message is at the top of the list's visible area, and how far it sits from the top edge. */
interface Anchor {
  index: number;
  offset: number;
}

// Measured on screen rather than with offsetTop, which counts from the
// offsetParent and so would include whatever sits above the list.
function offsetInList(list: HTMLElement, item: Element): number {
  return item.getBoundingClientRect().top - list.getBoundingClientRect().top;
}

function findAnchor(list: HTMLElement): Anchor | null {
  const top = list.getBoundingClientRect().top;
  for (const item of list.children) {
    const rect = item.getBoundingClientRect();
    if (rect.bottom > top) {
      return { index: Number((item as HTMLElement).dataset.index), offset: rect.top - top };
    }
  }
  return null;
}

export interface ThreadBlockProps {
  thread: ThreadPrimitive;
  /** The job the thread belongs to. Its bodies' decisions and progress draw for this job. */
  job: PluginViewJob;
  /** The handlers the view holding the thread gives its lists, which its bodies' lists get too. */
  targets?: ListTargetHandlers | undefined;
}

export function ThreadBlock({ thread, job, targets }: ThreadBlockProps) {
  const { pluginPath, jobId } = job;
  const store = useJobsStore();
  const replyId = useId();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);

  const listRef = useRef<HTMLOListElement>(null);
  const atBottom = useRef(true);
  const anchor = useRef<Anchor | null>(null);

  const onScroll = (): void => {
    const list = listRef.current;
    if (list === null) return;
    atBottom.current = list.scrollHeight - list.scrollTop - list.clientHeight <= AT_BOTTOM_SLACK;
    anchor.current = findAnchor(list);
  };

  // Runs before paint. At the bottom, the list follows the newest message.
  // Above it, the message that was at the top goes back to the same offset,
  // so new messages never move what the user is reading.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list === null) return;
    if (atBottom.current) {
      list.scrollTop = list.scrollHeight;
    } else if (anchor.current !== null) {
      const item = list.querySelector<HTMLElement>(`[data-index="${anchor.current.index}"]`);
      if (item !== null) list.scrollTop += offsetInList(list, item) - anchor.current.offset;
    }
    anchor.current = findAnchor(list);
  }, [thread.messages]);

  // A STALE reply re-enables nothing (ADR-0058 clause 15).
  const stale = failure?.kind === 'STALE';
  const trimmedEmpty = text.trim() === '';

  const send = (): void => {
    if (trimmedEmpty || sending || stale) return;
    setSending(true);
    setFailure(null);
    job.jobs.message({ pluginPath, jobId, text }).then(
      (reply) => {
        store?.callReplied(pluginPath, jobId, reply);
        setSending(false);
        if (reply.ok) setText('');
        else setFailure(reply);
      },
      () => {
        setSending(false);
        setFailure({ ok: false, kind: 'REFUSED', message: REPLY_UNREACHABLE_MESSAGE });
      },
    );
  };

  return (
    <section aria-label="Thread" {...stylex.props(styles.root)}>
      <ol ref={listRef} aria-label="Messages" onScroll={onScroll} {...stylex.props(styles.messages)}>
        {thread.messages.map((message, index) => {
          const from = message.from === 'user' ? 'user' : 'plugin';
          return (
            // Messages only ever arrive below the old ones, so the position is a stable key.
            <li
              key={index}
              data-index={index}
              data-from={from}
              {...stylex.props(styles.message, from === 'user' && styles.userMessage)}
            >
              <div {...stylex.props(styles.header)}>
                <span {...stylex.props(styles.sender)}>{SENDER_LABELS[from]}</span>
                <time dateTime={message.time} {...stylex.props(styles.time)}>
                  {shownTime(message.time)}
                </time>
              </div>
              <PluginView
                primitives={bodyWithoutThreads(message.body)}
                job={job}
                onOpenPage={targets?.onOpenPage}
                runTargets={targets?.runTargets}
              />
            </li>
          );
        })}
      </ol>
      {thread.acceptsText === true && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
          {...stylex.props(styles.reply)}
        >
          <label htmlFor={replyId} {...stylex.props(styles.replyLabel)}>
            Reply
          </label>
          <div {...stylex.props(styles.replyRow)}>
            <textarea
              id={replyId}
              value={text}
              disabled={sending || stale}
              onChange={(event) => setText(event.target.value)}
              {...stylex.props(controlStyles.field, controlStyles.focusRing, styles.replyText)}
            />
            {/* Secondary, because a decision in the thread may show the view's one primary (ADR-0076 clause 13). */}
            <Button variant="secondary" type="submit" disabled={trimmedEmpty || sending || stale}>
              Send
            </Button>
          </div>
          {failure !== null && <PluginErrorCard result={answerFailureCard(failure)} />}
        </form>
      )}
    </section>
  );
}
