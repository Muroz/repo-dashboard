// Draws a plugin's list of view primitives, each with the app's own component
// for its `type` (ADR-0049 clause 1). Plugin output is hostile (clause 16), so
// one bad entry must not blank the rest: an entry whose `type` this view
// doesn't draw, or that isn't an object, shows an error card in its place,
// and each entry renders inside its own error boundary so a malformed field
// that throws while rendering does the same.
//
// The decision, progress and thread primitives belong to one job (ADR-0058
// clause 1), so the view draws them only when the caller passes that job.
// Without one, each shows an error card.
//
// A document primitive draws through `DocumentView`, which parses its
// restricted Markdown (ADR-0049 clause 4) and sends link clicks to `openLink`.
// The titles of a list, a table and a document render through
// `SectionHeading` (ADR-0071 clause 4), and a page status's action row sits
// above the first primitive.
//
// The view hands `onOpenPage` and `runTargets` to every list it draws, for
// rows that carry a target (ADR-0068 clause 7), and to every thread, whose
// message bodies' lists get the same. Job content with no `runTargets` of its
// own takes the job's. Lists keep their group folds under the caller's
// `foldScope`, or for a job's content under `jobFoldScope`.

import * as stylex from '@stylexjs/stylex';
import { Component, type ReactNode } from 'react';
import type { JobPrimitive, PageTarget, PluginPrimitive } from '../../shared/pluginViews';
import type { PluginJobState, PluginJobsApi, PluginsApi } from '../../shared/types';
import { SectionHeading } from '../components/patterns/SectionHeading';
import { Badge } from './Badge';
import { CodeBlock } from './CodeBlock';
import { DecisionBlock } from './DecisionBlock';
import { DiffView } from './DiffView';
import { DocumentView } from './DocumentView';
import { List, type ListFoldScope, type ListRunTargets, type ListTargetHandlers } from './List';
import { PluginErrorCard, type FailedPluginRunResult } from './PluginErrorCard';
import { ProgressBlock } from './ProgressBlock';
import { Stats } from './Stats';
import { Table } from './Table';
import { ThreadBlock } from './ThreadBlock';

const KNOWN_TYPES: ReadonlySet<string> = new Set<PluginPrimitive['type']>([
  'badge',
  'stats',
  'list',
  'table',
  'code',
  'diff',
]);

const JOB_TYPES: ReadonlySet<string> = new Set<JobPrimitive['type']>(['decision', 'progress', 'thread']);

type OpenLink = PluginsApi['openLink'];

// Used when the caller passes no `openLink` and no job: a link in the document
// still draws, and pressing it opens nothing.
const noLink: OpenLink = async () => ({ ok: false, reason: 'REFUSED' });

// Fixed messages: none repeats the entry's `type` or any other plugin text.
export const UNKNOWN_PRIMITIVE_MESSAGE = 'This part of the plugin view has a type the app cannot draw.';
export const BROKEN_PRIMITIVE_MESSAGE = 'This part of the plugin view is malformed, so the app cannot draw it.';
export const NO_JOB_PRIMITIVE_MESSAGE = 'This part of the plugin view belongs to a job, so the app cannot draw it here.';

const failure = (message: string): FailedPluginRunResult => ({ ok: false, kind: 'SCHEMA', message, stderr: '' });

/** The job whose decision, progress and thread primitives the view draws. */
export interface PluginViewJob {
  pluginPath: string;
  jobId: string;
  /** The job's repo realpath, or `null` for a no-repo job. */
  repo: string | null;
  /** The job's state as the app last saw it. */
  state: PluginJobState;
  /** Whether the job's `done` event has arrived. */
  done: boolean;
  /** Whether the job's action is declared `cancellable`. */
  cancellable: boolean;
  /** `window.repoDashboard.jobs`. */
  jobs: Pick<PluginJobsApi, 'answer' | 'cancel' | 'message'>;
  /** `window.repoDashboard.plugins.openLink`, for links in a decision's summary and detail. */
  openLink: PluginsApi['openLink'];
  /**
   * What list rows with a run target in the job's content need: the job's
   * plugin path and repo, and the action handlers. The view's own
   * `runTargets` prop wins over it.
   */
  runTargets?: ListRunTargets | undefined;
}

function typeOf(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const { type } = value as { type?: unknown };
  return typeof type === 'string' ? type : null;
}

function JobPrimitiveView({
  primitive,
  job,
  targets,
}: {
  primitive: JobPrimitive;
  job: PluginViewJob;
  targets: ListTargetHandlers;
}) {
  const { pluginPath, jobId } = job;
  switch (primitive.type) {
    case 'decision':
      return (
        <DecisionBlock
          pluginPath={pluginPath}
          jobId={jobId}
          decision={primitive}
          answer={job.jobs.answer}
          cancellable={job.cancellable}
          jobState={job.state}
          done={job.done}
          cancel={job.jobs.cancel}
          openLink={job.openLink}
        />
      );
    case 'progress':
      return (
        <ProgressBlock
          pluginPath={pluginPath}
          jobId={jobId}
          phase={primitive.phase}
          fraction={typeof primitive.fraction === 'number' ? primitive.fraction : undefined}
          lines={primitive.lines ?? []}
          cancellable={job.cancellable}
          state={job.state}
          done={job.done}
          cancel={job.jobs.cancel}
        />
      );
    case 'thread':
      return <ThreadBlock thread={primitive} job={job} targets={targets} />;
  }
}

/**
 * A document primitive: its title as the text child of a `SectionHeading` and
 * its Markdown through `DocumentView`. The entry is hostile, so a non-string
 * `markdown` throws and the entry's boundary shows the error card, and a
 * non-string `title` is left out.
 */
function DocumentEntry({ entry, openLink, omitLeadingHeading }: { entry: object; openLink: OpenLink; omitLeadingHeading: boolean }) {
  const { title, markdown } = entry as { title?: unknown; markdown?: unknown };
  if (typeof markdown !== 'string') throw new TypeError('document markdown is not a string');
  return (
    <div {...stylex.props(styles.document)}>
      {typeof title === 'string' && <SectionHeading>{title}</SectionHeading>}
      <DocumentView markdown={markdown} openLink={openLink} omitLeadingHeading={omitLeadingHeading} />
    </div>
  );
}

interface PrimitiveProps {
  primitive: PluginPrimitive;
  targets: ListTargetHandlers;
  foldScope: ListFoldScope;
}

function Primitive({ primitive, targets, foldScope }: PrimitiveProps) {
  switch (primitive.type) {
    case 'badge':
      return <Badge primitive={primitive} />;
    case 'stats':
      return <Stats primitive={primitive} />;
    case 'list':
      return (
        <List
          primitive={primitive}
          onOpenPage={targets.onOpenPage}
          runTargets={targets.runTargets}
          foldScope={foldScope}
        />
      );
    case 'table':
      return <Table primitive={primitive} />;
    case 'code':
      return <CodeBlock code={primitive.text} title={primitive.title} language={primitive.language} />;
    case 'diff':
      return <DiffView diff={primitive.text} title={primitive.title} />;
  }
}

interface BoundaryProps {
  entry: unknown;
  children: ReactNode;
}

interface BoundaryState {
  entry: unknown;
  failed: boolean;
}

/** Shows an error card when its entry throws while rendering, and tries again when it gets a new entry. */
class PrimitiveBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { entry: this.props.entry, failed: false };

  static getDerivedStateFromProps(props: BoundaryProps, state: BoundaryState): Partial<BoundaryState> | null {
    return props.entry === state.entry ? null : { entry: props.entry, failed: false };
  }

  static getDerivedStateFromError(): Partial<BoundaryState> {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? <PluginErrorCard result={failure(BROKEN_PRIMITIVE_MESSAGE)} /> : this.props.children;
  }
}

// The view's gaps come only from the layout tokens (ADR-0070 clause 4). The
// action row and each entry are flex items with no margin, so the space
// between two of them is `--space-section`.
const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-section)',
    minWidth: 0,
  },
  document: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-group)',
    minWidth: 0,
  },
});

/**
 * A job's content keeps its folds under the view id `job:<jobId>`, with the
 * job's repo (ADR-0072 clause 4).
 */
export function jobFoldScope(job: Pick<PluginViewJob, 'pluginPath' | 'jobId' | 'repo'>): ListFoldScope {
  return { pluginPath: job.pluginPath, viewId: `job:${job.jobId}`, repoRealpath: job.repo };
}

/**
 * A job's view takes its list fold scope from the job. Any other view must
 * name its own, so a caller that gives neither fails the type check.
 */
type FoldScopeProps =
  | {
      /** The job the primitives belong to. */
      job: PluginViewJob;
      foldScope?: undefined;
    }
  | {
      job?: undefined;
      /** Where the lists' folds belong: the page's plugin path, page id and repo. */
      foldScope: ListFoldScope;
    };

export type PluginViewProps = PluginViewBaseProps & FoldScopeProps;

interface PluginViewBaseProps {
  /** A plugin's `primitives` array, as the plugin returned it. */
  primitives: readonly unknown[];
  /**
   * Called with a list row's page target, as the plugin gave it. Without it,
   * a row with a page target draws as a row without one.
   */
  onOpenPage?: ((target: PageTarget) => void) | undefined;
  /**
   * What list rows with a run target need. Without it, the view uses the
   * job's `runTargets`, and without both, such a row draws as a row without a
   * target.
   */
  runTargets?: ListRunTargets | undefined;
  /**
   * `window.repoDashboard.plugins.openLink`, for links in document
   * primitives. Without it, the view uses the job's, and without both, a
   * document link opens nothing.
   */
  openLink?: OpenLink | undefined;
  /**
   * A page status's action row, drawn above the first primitive with the same
   * gap as between two primitives (ADR-0062 clause 7).
   */
  actions?: ReactNode;
  /**
   * When the first primitive is a document whose first block is a heading,
   * leaves that heading out. A page sets it when its `PageHeader` already
   * shows the heading's text. Other primitives and headings draw as usual.
   */
  omitLeadingDocumentHeading?: boolean | undefined;
}

interface EntryProps {
  entry: unknown;
  job: PluginViewJob | undefined;
  targets: ListTargetHandlers;
  foldScope: ListFoldScope;
  openLink: OpenLink;
  omitLeadingHeading: boolean;
}

function Entry({ entry, job, targets, foldScope, openLink, omitLeadingHeading }: EntryProps) {
  const type = typeOf(entry);
  if (type === 'document') return <DocumentEntry entry={entry as object} openLink={openLink} omitLeadingHeading={omitLeadingHeading} />;
  if (type !== null && KNOWN_TYPES.has(type)) {
    return <Primitive primitive={entry as PluginPrimitive} targets={targets} foldScope={foldScope} />;
  }
  if (type !== null && JOB_TYPES.has(type)) {
    if (job === undefined) return <PluginErrorCard result={failure(NO_JOB_PRIMITIVE_MESSAGE)} />;
    return <JobPrimitiveView primitive={entry as JobPrimitive} job={job} targets={targets} />;
  }
  return <PluginErrorCard result={failure(UNKNOWN_PRIMITIVE_MESSAGE)} />;
}

export function PluginView({
  primitives,
  job,
  foldScope,
  onOpenPage,
  runTargets,
  openLink,
  actions,
  omitLeadingDocumentHeading = false,
}: PluginViewProps) {
  const targets: ListTargetHandlers = { onOpenPage, runTargets: runTargets ?? job?.runTargets };
  const link = openLink ?? job?.openLink ?? noLink;
  const folds = job === undefined ? foldScope : jobFoldScope(job);
  return (
    <div {...stylex.props(styles.root)}>
      {actions}
      {primitives.map((entry, index) => (
        // Entries have no id of their own, so the key is the position.
        <PrimitiveBoundary key={index} entry={entry}>
          <Entry
            entry={entry}
            job={job}
            targets={targets}
            foldScope={folds}
            openLink={link}
            omitLeadingHeading={index === 0 && omitLeadingDocumentHeading}
          />
        </PrimitiveBoundary>
      ))}
    </div>
  );
}
