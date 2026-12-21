import { Transaction } from "prosemirror-state";

import type { ReactEditorView } from "./ReactEditorView.js";
import { DOMNode, domIndex, isElt, isText } from "./dom.js";
import {
  CompositionRange,
  ReactKeysPluginMetaInternal,
  reactKeysPluginKey,
} from "./plugins/reactKeys.js";
import {
  CompositionViewDesc,
  TextViewDesc,
  ViewDesc,
  sortViewDescs,
} from "./viewdesc.js";

const observeOptions = {
  childList: true,
  characterData: true,
  characterDataOldValue: true,
  subtree: true,
};

// How long to wait after `compositionend` before handing the composed
// DOM back to React. Mirrors prosemirror-view, which waits so that a
// composition that's immediately followed by another one (as happens
// for every syllable with some IMEs) isn't redrawn in between.
const END_DELAY = 20;

const nativeRemoveChild = Node.prototype.removeChild;
const nativeInsertBefore = Node.prototype.insertBefore;
const nativeAppendChild = Node.prototype.appendChild;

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
 * Whether a DOM node was created by React, or is otherwise part of
 * what we rendered.
 */
function isRendered(dom: DOMNode) {
  if (dom.pmViewDesc) return true;
  for (const key in dom) {
    if (
      key.startsWith("__reactFiber$") ||
      key.startsWith("__reactInternalInstance$")
    ) {
      return true;
    }
  }
  return false;
}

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

/**
 * Manages the DOM that the browser owns while an IME composition is
 * in progress.
 *
 * Browsers cancel a composition if the text node being composed in is
 * written to, moved or removed. They're also free to restructure the
 * DOM around it: they'll create text nodes of their own, and remove
 * ones that React rendered. Neither is compatible with React owning
 * that part of the DOM.
 *
 * So, like prosemirror-view, we take the text node that's being
 * composed in (and the inline wrappers around it) away from the
 * renderer for the duration of the composition:
 *
 * - The document range that the composition's text node represents is
 *   tracked in the react keys plugin state, and React renders nothing
 *   for it.
 * - `removeChild` is shadowed on the ancestors of the text node so
 *   that when React unmounts the components that used to render that
 *   range, the DOM stays exactly where it is.
 * - A `CompositionViewDesc` stands in for that DOM in the view
 *   description tree.
 *
 * Everything else, including the rest of the text block that's being
 * composed in, keeps rendering normally, with a fix-up pass after each
 * commit to order React's nodes correctly around the one it doesn't
 * know about.
 */
export class CompositionTracker {
  /** The text node that the browser is composing in. */
  node: Text | null = null;

  /**
   * The root of the DOM subtree that holds `node` and that React no
   * longer knows about.
   */
  orphan: DOMNode | null = null;

  private observer: MutationObserver | null = null;
  private desc: CompositionViewDesc | null = null;

  /** Nodes that the browser created during this composition. */
  private foreign = new Set<DOMNode>();

  /**
   * Nodes that we rendered and the browser removed, along with the
   * parent they were removed from.
   */
  private detached = new Map<DOMNode, DOMNode>();

  /** The range that we last determined the text node to cover. */
  private located: CompositionRange | null = null;

  /**
   * How much text the text node holds on either side of the composed
   * text, as of the last commit.
   */
  private rendered: { prefix: number; suffix: number } | null = null;
  private flushing = false;
  private endTimeout: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly view: ReactEditorView) {}

  /** Start observing the browser's changes to `root`. */
  start(root: DOMNode) {
    this.finish();
    this.observer = new MutationObserver((records) => {
      this.ingest(records);
      this.flush();
    });
    this.observer.observe(root, observeOptions);
  }

  /**
   * The browser is done composing. Read whatever it still has for us,
   * and hand its DOM back to React shortly after.
   */
  end() {
    if (!this.observer) return;
    this.takeRecords();
    this.flush();
    if (this.endTimeout != null) clearTimeout(this.endTimeout);
    this.endTimeout = setTimeout(() => this.finish(), END_DELAY);
  }

  /** Immediately hand the composition's DOM back to React. */
  finish() {
    if (this.endTimeout != null) clearTimeout(this.endTimeout);
    this.endTimeout = null;
    if (!this.observer) return;

    const { view } = this;
    if (!view.isDestroyed) {
      this.takeRecords();
      this.flush();
    }
    this.observer.disconnect();
    this.observer = null;

    if (view.isDestroyed) {
      this.release();
      return;
    }

    const state = reactKeysPluginKey.getState(view.state);
    if (state?.composition || state?.cursorWrapper) {
      // Rendering without a composition range mounts React's own text
      // for it; `afterCommit` then drops the browser's.
      view.dispatch(
        view.state.tr.setMeta(reactKeysPluginKey, {
          composition: null,
          cursorWrapper: null,
        } satisfies ReactKeysPluginMetaInternal)
      );
    }
    // If that didn't render (or there was nothing to render), clean up
    // anyway.
    this.release();
  }

  /**
   * Called right before a transaction is dispatched. Transactions that
   * come from reading the composition's DOM changes get annotated with
   * the range that the composition's text node now covers.
   */
  beforeDispatch(tr: Transaction) {
    if (!this.flushing) return;
    const meta: ReactKeysPluginMetaInternal = {
      ...(tr.getMeta(reactKeysPluginKey) as ReactKeysPluginMetaInternal),
      composition: null,
    };
    const located = this.locate(tr);
    if (located) meta.composition = located.range;
    // When the browser composes in a text node of its own, that may
    // well sit inside of the cursor wrapper's marks. Those have to
    // stay where they are, then.
    if (!located || located.range.key != null) meta.cursorWrapper = null;
    tr.setMeta(reactKeysPluginKey, meta);
  }

  /**
   * Called before React mutates the DOM. Records anything that the
   * browser did that we haven't seen yet, and puts back nodes that it
   * removed, so that React finds the DOM that it expects.
   */
  beforeCommit() {
    if (!this.observer) return;
    this.takeRecords();
    this.heal();
  }

  /**
   * Called after React has mutated the DOM (and after all view
   * descriptions have been updated), to fix up the parts that React
   * doesn't know about.
   */
  afterCommit() {
    if (!this.observer && !this.orphan && !this.desc) return;

    // Everything that happened since `beforeCommit` was React.
    this.observer?.takeRecords();
    try {
      this.fixUp();
    } finally {
      // And everything since then was us.
      this.observer?.takeRecords();
    }
  }

  private fixUp() {
    const { view } = this;
    const range = reactKeysPluginKey.getState(view.state)?.composition;
    const node = this.node;

    if (!range || !node || !node.isConnected) {
      this.release(!!this.observer);
      this.scheduleFlush();
      return;
    }

    if (range.key != null) {
      // The text node is one that we rendered, and still do. All
      // that's needed is for it to hold the right part of the text.
      this.orphan = null;
      this.dropDesc();
      const desc = view.docView.nearestDesc(node);
      if (
        !(desc instanceof TextViewDesc) ||
        desc.nodeDOM != node ||
        desc.reactKey != range.key ||
        !this.trim(node, range)
      ) {
        this.giveUp();
        return;
      }
      this.sweep();
      this.scheduleFlush();
      return;
    }

    const orphan = (this.orphan = node);

    if (!this.trim(node, range)) {
      this.giveUp();
      return;
    }

    // Only the composition's text node itself is represented by the
    // orphaned DOM. Whatever else was in there has been rendered
    // again, by React, next to it.
    for (let cur: DOMNode = node; cur != orphan; ) {
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      const parent: DOMNode = cur.parentNode!;
      while (cur.previousSibling)
        nativeRemoveChild.call(parent, cur.previousSibling);
      while (cur.nextSibling) nativeRemoveChild.call(parent, cur.nextSibling);
      if (parent.pmViewDesc) parent.pmViewDesc = undefined;
      cur = parent;
    }

    const container = orphan.parentNode;
    const parentDesc = container && view.docView.nearestDesc(container);
    if (!container || !parentDesc || parentDesc.contentDOM != container) {
      this.dropDesc();
      return;
    }

    this.dropDesc();
    const desc = (this.desc = new CompositionViewDesc(
      parentDesc,
      () => reactKeysPluginKey.getState(view.state)?.composition?.from ?? 0,
      orphan,
      node,
      view.state.doc.textBetween(range.from, range.to)
    ));
    parentDesc.children.push(desc);
    parentDesc.children.sort(sortViewDescs);

    if (desc.posAtStart != range.from) {
      // The text node isn't where the document says the composed
      // text is, for example because its text block was split, and
      // the part with the composition in it is now drawn elsewhere.
      this.giveUp();
      return;
    }

    this.order(parentDesc, container, orphan);
    this.sweep();
    this.scheduleFlush();
  }

  /**
   * Make the text node hold the text in `range`, and return whether
   * that worked out.
   *
   * When a change from elsewhere touches the text that shares a text
   * node with the composed text, the protected range shrinks to just
   * the composed text. The text on either side of it is then React's
   * to render, so it's dropped from the text node. Browsers tolerate
   * that, as long as the composed text itself isn't written to.
   */
  private trim(node: Text, range: CompositionRange) {
    const { view } = this;
    const prefix = range.activeFrom - range.from;
    const suffix = range.to - range.activeTo;
    const rendered = this.rendered;
    this.rendered = { prefix, suffix };

    if (range != this.located && rendered) {
      if (prefix > rendered.prefix || suffix > rendered.suffix) return false;
      if (suffix < rendered.suffix) {
        if (suffix) return false;
        node.deleteData(node.length - rendered.suffix, rendered.suffix);
      }
      if (prefix < rendered.prefix) {
        if (prefix) return false;
        node.deleteData(0, rendered.prefix);
      }
    }

    // If the browser has made changes that we haven't read yet, the
    // text can't be expected to match.
    if (view.domObserver.queue.length) return true;
    return node.nodeValue == view.state.doc.textBetween(range.from, range.to);
  }

  /**
   * The composition's text node can't be reconciled with the
   * document. Drop it, and render the document as it is.
   */
  private giveUp() {
    const { view } = this;
    this.release(!!this.observer);
    if (!reactKeysPluginKey.getState(view.state)?.composition) return;
    // This runs in a layout effect, so React renders the result
    // before the browser gets to paint.
    view.dispatch(
      view.state.tr.setMeta(reactKeysPluginKey, {
        composition: null,
      } satisfies ReactKeysPluginMetaInternal)
    );
  }

  /**
   * Records that were taken in `beforeCommit` won't be delivered to
   * the observer's callback anymore, so they need to be read
   * explicitly.
   */
  private scheduleFlush() {
    if (this.flushing || !this.view.domObserver.queue.length) return;
    Promise.resolve().then(() => {
      if (this.observer && !this.flushing) this.flush();
    });
  }

  destroy() {
    if (this.endTimeout != null) clearTimeout(this.endTimeout);
    this.endTimeout = null;
    this.observer?.disconnect();
    this.observer = null;
    this.release();
  }

  private flush() {
    const { view } = this;
    if (view.isDestroyed || !view.docView) return;
    this.flushing = true;
    try {
      view.domObserver.flush();
    } finally {
      this.flushing = false;
    }
  }

  private takeRecords() {
    if (!this.observer) return;
    this.ingest(this.observer.takeRecords());
  }

  private ingest(records: MutationRecord[]) {
    if (!records.length) return;
    const { view } = this;
    for (const record of records) {
      if (record.type != "childList") continue;

      // Changes inside of the DOM that React has let go of don't
      // need tracking, the whole thing gets removed in the end.
      const inOrphan = !!this.orphan && this.orphan.contains(record.target);

      // Neither do changes to DOM that isn't editable content, like
      // the insides of a node view that manages its own DOM.
      if (!inOrphan) {
        let desc: ViewDesc | undefined;
        for (
          let scan: DOMNode | null = record.target;
          scan && !desc;
          scan = scan.parentNode
        ) {
          desc = view.docView?.getDesc(scan);
        }
        if (!desc || desc.ignoreMutation(record)) continue;
      }

      record.removedNodes.forEach((removed) => {
        if (this.foreign.delete(removed)) return;
        if (inOrphan || removed == this.orphan || removed == this.node) return;
        this.detached.set(removed, record.target);
      });
      record.addedNodes.forEach((added) => {
        if (this.detached.delete(added)) return;
        if (added == this.orphan) return;
        // Not all of React's commits are bracketed by `beforeCommit`
        // and `afterCommit`: a component inside of the editor can
        // render on its own. Never mistake React's nodes, or nodes
        // that have a view description, for the browser's.
        if (isRendered(added)) return;
        this.foreign.add(added);
      });
    }
    view.domObserver.queue.push(...records);
  }

  /** Reattach the nodes that we rendered and the browser removed. */
  private heal() {
    for (const [node, parent] of this.detached) {
      if (node.parentNode || !parent.isConnected) continue;
      if (this.node && node.contains(this.node)) continue;
      nativeAppendChild.call(parent, node);
    }
    this.detached.clear();
  }

  /**
   * Remove the nodes that the browser created and that don't hold the
   * composition (anymore).
   */
  private sweep() {
    // There may be a node in here that's about to become the
    // composition's text node. Wait until we've read it.
    if (this.view.domObserver.queue.length) return;
    for (const node of this.foreign) {
      if (this.node && node.contains(this.node)) continue;
      if (this.orphan && this.orphan.contains(node)) continue;
      this.foreign.delete(node);
      if (node.parentNode) nativeRemoveChild.call(node.parentNode, node);
    }
  }

  /**
   * Move React's nodes into document order around the orphaned one.
   * React inserts new nodes relative to the siblings that it knows
   * about, so they can end up on the wrong side of it.
   */
  private order(parentDesc: ViewDesc, container: DOMNode, orphan: DOMNode) {
    const doms = parentDesc.children
      .map((child) => child.dom)
      .filter((dom) => dom.parentNode == container);
    const index = doms.indexOf(orphan);
    if (index < 0) return;

    let next: DOMNode = orphan;
    for (let i = index - 1; i >= 0; i--) {
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      const dom = doms[i]!;
      if (next.previousSibling != dom) {
        nativeInsertBefore.call(container, dom, next);
      }
      next = dom;
    }

    let prev: DOMNode = orphan;
    for (let i = index + 1; i < doms.length; i++) {
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      const dom = doms[i]!;
      if (prev.nextSibling != dom) {
        nativeInsertBefore.call(container, dom, prev.nextSibling);
      }
      prev = dom;
    }
  }

  /**
   * Figure out which text node the browser is composing in, and what
   * range it will cover in the document that `tr` produces.
   */
  private locate(tr: Transaction) {
    const { view } = this;
    const node = this.findNode();
    if (!node || !node.nodeValue || !node.parentNode) return null;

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
    if (
      (desc instanceof TextViewDesc && desc.nodeDOM == node) ||
      (desc instanceof CompositionViewDesc && desc.textDOM == node)
    ) {
      start = desc.posAtStart;
      size = desc.size;
      if (desc instanceof TextViewDesc) key = desc.reactKey;
    } else if (this.desc && this.desc.textDOM == node && this.desc.parent) {
      start = this.desc.posAtStart;
      size = this.desc.size;
    } else {
      start = view.docView.posFromDOM(node.parentNode, domIndex(node), -1);
      size = 0;
    }
    if (start < 0) return null;

    const from = tr.mapping.map(start, -1);
    const to = from + node.nodeValue.length;
    if (to > tr.doc.content.size) return null;
    if (tr.doc.textBetween(from, to, "￼", "￼") != node.nodeValue) {
      return null;
    }

    const previous = this.node;
    if (node != previous) {
      this.node = node;
      if (this.orphan && !this.orphan.contains(node)) this.orphan = null;
    }

    // Next, figure out which part of the text node's text the
    // composition itself has produced. (The transaction's steps
    // aren't a good measure of that. When another change has put
    // marks on the text that's being composed in, for example, the
    // DOM won't have them, and the transaction ends up replacing all
    // of that text.)
    const oldText = view.state.doc.textBetween(
      start,
      Math.min(start + size, view.state.doc.content.size),
      "\ufffc",
      "\ufffc"
    );
    const newText = node.nodeValue;
    const delta = newText.length - oldText.length;

    // The composed text starts where the cursor was when the
    // composition started, and stays there. Updates to the
    // composition only change where it ends.
    const prev = reactKeysPluginKey.getState(view.state)?.composition;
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

    const range: CompositionRange = { from, to, activeFrom, activeTo, key };
    this.located = range;

    return { range };
  }

  private findNode(): Text | null {
    const { view } = this;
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
    const current = inView(this.node);
    if (current) return current;
    if (before && after && before != after) {
      const descAfter = after.pmViewDesc;
      if (!descAfter || !descAfter.isText(after.nodeValue ?? "")) return after;
    }
    return before || after || lastChanged;
  }

  private dropDesc() {
    const desc = this.desc;
    if (!desc) return;
    this.desc = null;
    const siblings = desc.parent?.children;
    const index = siblings ? siblings.indexOf(desc) : -1;
    if (siblings && index > -1) siblings.splice(index, 1);
    desc.parent = undefined;
    if (desc.dom.pmViewDesc == desc) desc.dom.pmViewDesc = undefined;
  }

  /**
   * Remove everything that the browser left behind, leaving only the
   * DOM that React rendered.
   */
  private release(composing = false) {
    if (composing && this.node?.isConnected && this.observer) {
      // The text node that the browser is composing in is about to
      // be removed, which makes it abandon the composition. Make sure
      // that we agree that it's over, so that the selection gets put
      // back where it belongs.
      const { input } = this.view;
      input.composing = false;
      input.compositionEndedAt = Date.now();
      input.compositionID++;
      this.takeRecords();
      this.observer.disconnect();
      this.observer = null;
      if (this.endTimeout != null) clearTimeout(this.endTimeout);
      this.endTimeout = null;
      composing = false;
    }
    this.dropDesc();
    const orphan = this.orphan;
    this.orphan = null;
    this.node = null;
    this.located = null;
    this.rendered = null;
    if (orphan?.parentNode) nativeRemoveChild.call(orphan.parentNode, orphan);
    if (composing) {
      this.sweep();
    } else {
      for (const node of this.foreign) {
        if (node.parentNode) nativeRemoveChild.call(node.parentNode, node);
      }
      this.foreign.clear();
      this.detached.clear();
    }
  }
}
