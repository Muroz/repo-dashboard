// CardSlotButtons.tsx must load without PluginCardSlot.tsx or
// PluginActionButton.tsx, since PluginActionButton.tsx imports it. Each mock
// below throws when anything loads that module at runtime.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../plugins/PluginCardSlot', () => {
  throw new Error('PluginCardSlot.tsx loaded');
});
vi.mock('../../plugins/PluginActionButton', () => {
  throw new Error('PluginActionButton.tsx loaded');
});

describe('CardSlotButtons.tsx', () => {
  it('loads and exports the slot buttons while PluginCardSlot.tsx and PluginActionButton.tsx throw on load', async () => {
    // Vitest wraps a factory's error in its own message, so this checks only that the load fails.
    await expect(import('../../plugins/PluginCardSlot')).rejects.toThrow();
    await expect(import('../../plugins/PluginActionButton')).rejects.toThrow();
    const buttons = await import('./CardSlotButtons');
    expect(typeof buttons.SlotRow).toBe('function');
    expect(typeof buttons.JobRow).toBe('function');
    expect(typeof buttons.MoreItems).toBe('function');
    // A forwardRef component is an object holding its render function.
    expect(buttons.SlotActionButton).toBeDefined();
  });

  it('holds no native <button> element inside SlotRow', () => {
    const file = path.join(import.meta.dirname, 'CardSlotButtons.tsx');
    const source = ts.createSourceFile('CardSlotButtons.tsx', readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const slotRow = source.statements.find(
      (statement): statement is ts.FunctionDeclaration => ts.isFunctionDeclaration(statement) && statement.name?.text === 'SlotRow',
    );
    expect(slotRow).toBeDefined();
    const tags: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) tags.push(node.tagName.getText(source));
      ts.forEachChild(node, visit);
    };
    visit(slotRow!);
    expect(tags).toContain('SlotActionButton');
    expect(tags).not.toContain('button');
  });
});
