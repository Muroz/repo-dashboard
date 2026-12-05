// Draws a plugin's list of view primitives, each with the app's own component
// for its `type` (ADR-0049 clause 1). Plugin output is hostile (clause 16), so
// one bad entry must not blank the rest: an entry whose `type` this view
// doesn't draw, or that isn't an object, shows an error card in its place,
// and each entry renders inside its own error boundary so a malformed field
// that throws while rendering does the same.

import * as stylex from '@stylexjs/stylex';
import { Component, type ReactNode } from 'react';
import type { PluginPrimitive } from '../../shared/pluginViews';
import { Badge } from './Badge';
import { CodeBlock } from './CodeBlock';
import { DiffView } from './DiffView';
import { List } from './List';
import { PluginErrorCard, type FailedPluginRunResult } from './PluginErrorCard';
import { Stats } from './Stats';
import { Table } from './Table';

const KNOWN_TYPES: ReadonlySet<string> = new Set<PluginPrimitive['type']>([
  'badge',
  'stats',
  'list',
  'table',
  'code',
  'diff',
]);

// Fixed messages: neither repeats the entry's `type` or any other plugin text.
export const UNKNOWN_PRIMITIVE_MESSAGE = 'This part of the plugin view has a type the app cannot draw.';
export const BROKEN_PRIMITIVE_MESSAGE = 'This part of the plugin view is malformed, so the app cannot draw it.';

const failure = (message: string): FailedPluginRunResult => ({ ok: false, kind: 'SCHEMA', message, stderr: '' });

function isKnownPrimitive(value: unknown): value is PluginPrimitive {
  if (typeof value !== 'object' || value === null) return false;
  const { type } = value as { type?: unknown };
  return typeof type === 'string' && KNOWN_TYPES.has(type);
}

function Primitive({ primitive }: { primitive: PluginPrimitive }) {
  switch (primitive.type) {
    case 'badge':
      return <Badge primitive={primitive} />;
    case 'stats':
      return <Stats primitive={primitive} />;
    case 'list':
      return <List primitive={primitive} />;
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

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-6)',
    minWidth: 0,
  },
});

export interface PluginViewProps {
  /** A plugin's `primitives` array, as the plugin returned it. */
  primitives: readonly unknown[];
}

export function PluginView({ primitives }: PluginViewProps) {
  return (
    <div {...stylex.props(styles.root)}>
      {primitives.map((entry, index) => (
        // Entries have no id of their own, so the key is the position.
        <PrimitiveBoundary key={index} entry={entry}>
          {isKnownPrimitive(entry) ? (
            <Primitive primitive={entry} />
          ) : (
            <PluginErrorCard result={failure(UNKNOWN_PRIMITIVE_MESSAGE)} />
          )}
        </PrimitiveBoundary>
      ))}
    </div>
  );
}
