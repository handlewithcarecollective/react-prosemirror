import { Transaction } from "prosemirror-state";

import type { ReactEditorView } from "../ReactEditorView.js";
import { DOMNode, domIndex, isElt, isText } from "../dom.js";
import { reactKeysInternalKey } from "../plugins/reactKeys.js";
import { CompositionViewDesc, TextViewDesc, ViewDesc } from "../viewdesc.js";

import { CompositionRange, LEAF } from "./range.js";

function hasBlockDesc(dom: DOMNode) {
  let desc: ViewDesc | undefined;
  for (let cur: DOMNode | null = dom; cur; cur = cur.parentNode)
    if ((desc = cur.pmViewDesc)) break;
  return (
    desc &&
    desc.node &&
    desc.node.isBlock &&
    (desc.dom == dom || desc.contentDOM == dom)
  );
}

function textNodeBefore(node: DOMNode | null, offset: number) {
  for (;;) {
    if (!node) return null;
    if (isText(node) && offset) return node;
    if (isElt(node) && offset) {
      if (node.contentEditable == "false") return null;
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      node = node.childNodes[offset - 1]!;
      offset = isText(node)
        ? node.nodeValue?.length ?? 0
        : node.childNodes.length;
    } else if (node.parentNode && !hasBlockDesc(node)) {
      offset = domIndex(node);
      node = node.parentNode;
    } else {
      return null;
    }
  }
}

function textNodeAfter(node: DOMNode | null, offset: number) {
  for (;;) {
    if (!node) return null;
    const size = isText(node)
      ? node.nodeValue?.length ?? 0
      : node.childNodes.length;
    if (isText(node) && offset < size) return node;
    if (isElt(node) && offset < size) {
      if (node.contentEditable == "false") return null;
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      node = node.childNodes[offset]!;
      offset = 0;
    } else if (node.parentNode && !hasBlockDesc(node)) {
      offset = domIndex(node) + 1;
      node = node.parentNode;
    } else {
      return null;
    }
  }
}

/**
 * Find the DOM text node that the browser is composing in. `current`
 * is the one that it was last known to be composing in, if any.
 */
export function findCompositionNode(
  view: ReactEditorView,
  current: Text | null
): Text | null {
  const inView = (node: Text | null) =>
    node && node.isConnected && view.dom.contains(node) ? node : null;

  const lastChanged = inView(view.domObserver.lastChangedTextNode);
  const sel = view.domSel.readRange();
  if (!sel.focusNode || !view.dom.contains(sel.focusNode)) {
    return lastChanged;
  }
  const before = textNodeBefore(sel.focusNode, sel.focusOffset);
  const after = textNodeAfter(sel.focusNode, sel.focusOffset);
  // The text node that the browser just changed, when the cursor is
  // next to it, is the best evidence there is.
  if (lastChanged && (before == lastChanged || after == lastChanged)) {
    return lastChanged;
  }
  // Otherwise, assume that the composition is still where it was.
  // The DOM selection can't be trusted to point at it: it gets
  // displaced when the nodes around the composition are redrawn.
  if (inView(current)) return current;
  if (before && after && before != after) {
    const descAfter = after.pmViewDesc;
    if (!descAfter || !descAfter.isText(after.nodeValue ?? "")) return after;
  }
  return before || after || lastChanged;
}

/**
 * Figure out what range the composition's text node will cover in
 * the document that `tr` produces, and which part of that the
 * composition itself has produced.
 *
 * `previous` is the text node that the composition was in when its
 * range was last determined, and `standIn` the view description that
 * was put in place for it, if it's a node that the browser created.
 */
export function locateComposition(
  view: ReactEditorView,
  tr: Transaction,
  node: Text,
  previous: Text | null,
  standIn: CompositionViewDesc | null
): CompositionRange | null {
  if (!node.nodeValue || !node.parentNode) return null;

  // The node (with content) that the composition is in
  const blockDesc = view.docView.nearestDesc(node.parentNode, true);
  const contentDOM = blockDesc?.contentDOM;
  if (!blockDesc || !contentDOM || !contentDOM.contains(node)) return null;

  // Where this text node starts in the current document, and how
  // much text it stood for when the document was last drawn
  let start: number;
  let size: number;
  let key: string | null = null;
  // (A text node that's wrapped in decorations isn't the node that
  // its view description is attached to.)
  const desc = view.docView.nearestDesc(node);
  if (desc instanceof TextViewDesc && desc.nodeDOM == node) {
    start = desc.posAtStart;
    size = desc.size;
    key = desc.reactKey;
  } else if (desc instanceof CompositionViewDesc && desc.textDOM == node) {
    start = desc.posAtStart;
    size = desc.size;
  } else if (standIn && standIn.textDOM == node && standIn.parent) {
    start = standIn.posAtStart;
    size = standIn.size;
  } else {
    start = view.docView.posFromDOM(node.parentNode, domIndex(node), -1);
    size = 0;
  }
  if (start < 0) return null;

  const from = tr.mapping.map(start, -1);
  const to = from + node.nodeValue.length;
  if (to > tr.doc.content.size) return null;
  if (tr.doc.textBetween(from, to, LEAF, LEAF) != node.nodeValue) return null;

  // Next, figure out which part of the text node's text the
  // composition itself has produced. (The transaction's steps
  // aren't a good measure of that. When another change has put
  // marks on the text that's being composed in, for example, the
  // DOM won't have them, and the transaction ends up replacing all
  // of that text.)
  const oldText = view.state.doc.textBetween(
    start,
    Math.min(start + size, view.state.doc.content.size),
    LEAF,
    LEAF
  );
  const newText = node.nodeValue;
  const delta = newText.length - oldText.length;

  // The composed text starts where the cursor was when the
  // composition started, and stays there. Updates to the
  // composition only change where it ends.
  const prev = reactKeysInternalKey.getState(view.state)?.composition;
  const continued = !!prev && node == previous && prev.from == start;
  const oldFrom =
    (continued ? prev.activeFrom : view.state.selection.from) - start;
  const oldTo = continued ? prev.activeTo - start : oldFrom;

  let activeFrom: number;
  let activeTo: number;
  if (
    oldFrom >= 0 &&
    oldTo <= oldText.length &&
    oldTo + delta >= oldFrom &&
    oldText.slice(0, oldFrom) == newText.slice(0, oldFrom) &&
    oldText.slice(oldTo) == newText.slice(oldTo + delta)
  ) {
    activeFrom = from + oldFrom;
    activeTo = from + oldTo + delta;
  } else {
    // That doesn't describe what happened. Fall back to treating
    // whatever changed in the text node as composed, along with
    // whatever was before.
    const max = Math.min(oldText.length, newText.length);
    let prefix = 0;
    while (prefix < max && oldText[prefix] == newText[prefix]) prefix++;
    let suffix = 0;
    while (
      suffix < max - prefix &&
      oldText[oldText.length - 1 - suffix] ==
        newText[newText.length - 1 - suffix]
    ) {
      suffix++;
    }
    activeFrom = from + prefix;
    activeTo = to - suffix;
    if (continued) {
      const oldChangeEnd = start + oldText.length - suffix;
      const move = (pos: number) =>
        pos <= from + prefix
          ? pos
          : pos >= oldChangeEnd
          ? pos + delta
          : to - suffix;
      activeFrom = Math.min(activeFrom, move(prev.activeFrom));
      activeTo = Math.max(activeTo, move(prev.activeTo));
    }
  }
  activeFrom = Math.min(Math.max(activeFrom, from), to);
  activeTo = Math.min(Math.max(activeTo, activeFrom), to);

  return { from, to, activeFrom, activeTo, key };
}
