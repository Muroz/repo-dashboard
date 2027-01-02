// A job's History: the audit entries of its record in `jobs.json`, in append
// order, each with a time, who acted and what happened (ADR-0063).
//
// Every string in an entry may come from the plugin and is hostile. It renders
// only as a React text child, except a question's summary and detail, which go
// through `DocumentView`'s restricted Markdown (ADR-0063 clause 11, ADR-0049
// clauses 3 and 16). A plugin entry's time is the plugin's own text. The app
// shows it as given and never parses it or compares it with its own clock
// (ADR-0063 clause 7).

import * as stylex from '@stylexjs/stylex';
import { useMemo } from 'react';
import type { JobHistory as JobHistoryData, JobHistoryEntry, PluginDescribe, PluginsApi } from '../../shared/types';
import { Disclosure } from '../components/Disclosure';
import { DocumentView } from './DocumentView';

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-item)',
    listStyle: 'none',
    margin: 0,
    minWidth: 0,
    padding: 0,
  },
  row: {
    borderLeftColor: 'var(--color-border)',
    borderLeftStyle: 'solid',
    borderLeftWidth: 2,
    color: 'var(--color-text)',
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-item)',
    minWidth: 0,
    overflowWrap: 'anywhere',
    paddingLeft: 'var(--space-group)',
  },
  youRow: {
    borderLeftColor: 'var(--color-accent)',
  },
  header: {
    alignItems: 'baseline',
    display: 'flex',
    gap: 'var(--space-item)',
    minWidth: 0,
  },
  actor: {
    fontSize: 'var(--font-size-sm)',
    fontWeight: 'var(--font-weight-semibold)',
  },
  muted: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-sm)',
  },
  text: {
    margin: 0,
    whiteSpace: 'pre-wrap',
  },
  pairs: {
    columnGap: 'var(--space-item)',
    display: 'grid',
    gridTemplateColumns: 'auto 1fr',
    margin: 0,
    rowGap: 'var(--space-item)',
  },
  pair: {
    display: 'contents',
  },
  term: {
    color: 'var(--color-text-muted)',
    fontWeight: 'var(--font-weight-medium)',
  },
  value: {
    margin: 0,
    whiteSpace: 'pre-wrap',
  },
  options: {
    margin: 0,
    paddingInlineStart: 'var(--space-section)',
  },
  trigger: {
    alignSelf: 'flex-start',
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-sm)',
  },
  documents: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-item)',
    paddingTop: 'var(--space-item)',
  },
});

export const ACTOR_LABELS = { you: 'You', app: 'App' } as const;

/** Shown for `plugin` entries when the describe has no name to give. */
export const FALLBACK_PLUGIN_LABEL = 'Plugin';

export const CANCEL_TEXT = 'Asked to cancel the job';

export const droppedText = (count: number): string => `${count} older log entries were dropped`;

function pluginLabel(describe: PluginDescribe | null): string {
  const name = describe?.name;
  return typeof name === 'string' && name !== '' ? name : FALLBACK_PLUGIN_LABEL;
}

function Pairs({ pairs }: { pairs: readonly { label: string; value: string }[] }) {
  return (
    <dl {...stylex.props(styles.pairs)}>
      {pairs.map((pair, index) => (
        <div key={index} {...stylex.props(styles.pair)}>
          <dt {...stylex.props(styles.term)}>{pair.label}</dt>
          <dd {...stylex.props(styles.value)}>{pair.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The label of the option the answer chose, from the latest question before it with the same decision id. */
function choiceLabel(entries: readonly JobHistoryEntry[], index: number, decisionId: string, choice: string): string {
  for (let i = index - 1; i >= 0; i -= 1) {
    const entry = entries[i]!;
    if (entry.kind === 'question' && entry.data.decisionId === decisionId) {
      return entry.data.options.find((option) => option.id === choice)?.label ?? choice;
    }
  }
  return choice;
}

interface WhatProps {
  entries: readonly JobHistoryEntry[];
  index: number;
  openLink: PluginsApi['openLink'];
}

function What({ entries, index, openLink }: WhatProps) {
  const entry = entries[index]!;
  switch (entry.kind) {
    case 'start':
      return (
        <>
          <p {...stylex.props(styles.text)}>Started the job</p>
          {entry.data.input.length > 0 && <Pairs pairs={entry.data.input} />}
        </>
      );
    case 'log':
    case 'message':
      return <p {...stylex.props(styles.text)}>{entry.data.text}</p>;
    case 'question': {
      const { title, options, summary, detail } = entry.data;
      return (
        <>
          <p {...stylex.props(styles.text)}>Asked: {title}</p>
          <ul aria-label="Options" {...stylex.props(styles.options)}>
            {options.map((option, i) => (
              <li key={i}>{option.label}</li>
            ))}
          </ul>
          <Disclosure label="Summary and detail" triggerStyle={styles.trigger}>
            <div {...stylex.props(styles.documents)}>
              <DocumentView markdown={summary} openLink={openLink} />
              {detail !== '' && <DocumentView markdown={detail} openLink={openLink} />}
            </div>
          </Disclosure>
        </>
      );
    }
    case 'answer': {
      const { decisionId, title, choice, notes } = entry.data;
      const pairs = [{ label: 'Choice', value: choiceLabel(entries, index, decisionId, choice) }];
      if (notes !== '') pairs.push({ label: 'Notes', value: notes });
      return (
        <>
          <p {...stylex.props(styles.text)}>Answered: {title}</p>
          <Pairs pairs={pairs} />
        </>
      );
    }
    case 'cancel':
      return <p {...stylex.props(styles.text)}>{CANCEL_TEXT}</p>;
    case 'end':
      return <p {...stylex.props(styles.text)}>Ended: {entry.data.outcome}</p>;
  }
}

export interface JobHistoryProps {
  history: JobHistoryData;
  /** The plugin's validated describe, or `null` when main knows none. Only its `name` is read. */
  describe: PluginDescribe | null;
  /** `window.repoDashboard.plugins.openLink`, for links in a question's summary and detail. */
  openLink: PluginsApi['openLink'];
}

export function JobHistory({ history, describe, openLink }: JobHistoryProps) {
  const { entries, dropped } = history;
  const plugin = pluginLabel(describe);
  // The cap drops only log and message entries, so the notice goes where
  // they now start. With none kept, it goes after the last row.
  const droppedAt = useMemo(() => {
    if (dropped <= 0) return -1;
    const first = entries.findIndex((entry) => entry.kind === 'log' || entry.kind === 'message');
    return first === -1 ? entries.length : first;
  }, [entries, dropped]);

  // The cap in `jobStore.ts` drops log and message entries oldest first, so a
  // trim shifts every later entry to a lower index. Each key counts within a
  // group whose start never moves: other kinds are never dropped, and a log or
  // message counts on from the number already dropped. A row keeps its key,
  // its element and its state, such as an expanded Disclosure, across a trim.
  const keys = useMemo(() => {
    let kept = 0;
    let droppable = dropped;
    return entries.map((entry) =>
      entry.kind === 'log' || entry.kind === 'message' ? `d-${droppable++}` : `k-${kept++}`,
    );
  }, [entries, dropped]);

  const notice = (
    <li key="dropped" data-dropped="" {...stylex.props(styles.muted)}>
      {droppedText(dropped)}
    </li>
  );

  return (
    <ol aria-label="History" {...stylex.props(styles.root)}>
      {entries.flatMap((entry, index) => {
        const actor = entry.actor === 'plugin' ? plugin : ACTOR_LABELS[entry.actor];
        const time = entry.actor === 'plugin' ? entry.pluginTime : new Date(entry.at).toLocaleTimeString();
        return [
          ...(index === droppedAt ? [notice] : []),
          <li
            key={keys[index]}
            data-kind={entry.kind}
            data-actor={entry.actor}
            {...stylex.props(styles.row, entry.actor === 'you' && styles.youRow)}
          >
            <div {...stylex.props(styles.header)}>
              <span {...stylex.props(styles.actor)}>{actor}</span>
              <span data-time="" {...stylex.props(styles.muted)}>
                {time}
              </span>
            </div>
            <What entries={entries} index={index} openLink={openLink} />
          </li>,
        ];
      })}
      {droppedAt === entries.length && notice}
    </ol>
  );
}
