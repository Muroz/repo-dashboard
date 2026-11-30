// jsdom does no layout, so it has no `getClientRects`. ProseMirror calls it to
// scroll the selection into view after a focus, so tests that focus an editor
// import this first.

const emptyRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;

for (const proto of [Element.prototype, Range.prototype] as { getClientRects?: () => DOMRectList }[]) {
  if (typeof proto.getClientRects !== 'function') proto.getClientRects = emptyRects;
}
if (typeof Range.prototype.getBoundingClientRect !== 'function') {
  Range.prototype.getBoundingClientRect = () => new DOMRect();
}
if (typeof document.elementFromPoint !== 'function') {
  document.elementFromPoint = () => null;
}
