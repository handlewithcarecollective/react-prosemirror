import type { ReactEditorView } from "../ReactEditorView.js";
import { DOMNode } from "../dom.js";
import { ViewDesc } from "../viewdesc.js";

/**
 * Keeps track of what the browser does to the structure of the DOM
 * during a composition, so that it can be undone.
 *
 * Browsers don't only write to the text node that they're composing
 * in. They create text nodes of their own (in an empty text block,
 * for example), and remove nodes that we rendered (the `<br>` in
 * that same text block). React knows about neither.
 */
export class BrowserNodes {
  /** Nodes that the browser created. */
  private created = new Set<DOMNode>();

  /**
   * Nodes that we rendered and the browser removed, along with the
   * parent that they were removed from.
   */
  private removed = new Map<DOMNode, DOMNode>();

  constructor(private readonly view: ReactEditorView) {}

  /**
   * Take note of the nodes that the browser added and removed.
   * `composing` is the text node that it's composing in.
   */
  record(records: readonly MutationRecord[], composing: Text | null) {
    const { view } = this;
    for (const record of records) {
      if (record.type != "childList") continue;

      // Changes to DOM that isn't editable content, like the insides
      // of a node view that manages its own DOM, aren't the
      // composition's.
      let desc: ViewDesc | undefined;
      for (
        let scan: DOMNode | null = record.target;
        scan && !desc;
        scan = scan.parentNode
      ) {
        desc = view.docView?.getDesc(scan);
      }
      if (!desc || desc.ignoreMutation(record)) continue;

      record.removedNodes.forEach((node) => {
        if (this.created.delete(node)) return;
        if (node == composing) return;
        this.removed.set(node, record.target);
      });
      record.addedNodes.forEach((node) => {
        if (this.removed.delete(node)) return;
        if (node == composing) return;
        // Not all of React's commits happen between `beforeCommit`
        // and `afterCommit`: a component inside of the editor can
        // render on its own. Everything that we render into editable
        // content has a view description by the time that its
        // mutation records are delivered, though.
        if (node.pmViewDesc) return;
        this.created.add(node);
      });
    }
  }

  /**
   * Reattach the nodes that we rendered and the browser removed, so
   * that React finds the DOM that it expects.
   */
  restore(composing: Text | null) {
    for (const [node, parent] of this.removed) {
      if (node.parentNode || !parent.isConnected) continue;
      if (composing && node.contains(composing)) continue;
      parent.appendChild(node);
    }
    this.removed.clear();
  }

  /**
   * Remove the nodes that the browser created, other than the one
   * that it's composing in.
   */
  sweep(composing: Text | null) {
    for (const node of this.created) {
      if (composing && node.contains(composing)) continue;
      this.created.delete(node);
      node.parentNode?.removeChild(node);
    }
  }

  /** Remove everything that the browser created. */
  clear() {
    this.sweep(null);
    this.removed.clear();
  }
}

/**
 * Move the DOM nodes of `parentDesc`'s children into document order
 * around `node`, which is one that React doesn't know about. React
 * inserts new nodes relative to the siblings that it does know
 * about, so they can end up on the wrong side of it.
 */
export function orderAround(parentDesc: ViewDesc, node: DOMNode) {
  const container = node.parentNode;
  if (!container) return;
  const doms = parentDesc.children
    .map((child) => child.dom)
    .filter((dom) => dom.parentNode == container);
  const index = doms.indexOf(node);
  if (index < 0) return;

  let next: DOMNode = node;
  for (let i = index - 1; i >= 0; i--) {
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const dom = doms[i]!;
    if (next.previousSibling != dom) container.insertBefore(dom, next);
    next = dom;
  }

  let prev: DOMNode = node;
  for (let i = index + 1; i < doms.length; i++) {
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const dom = doms[i]!;
    if (prev.nextSibling != dom) container.insertBefore(dom, prev.nextSibling);
    prev = dom;
  }
}
