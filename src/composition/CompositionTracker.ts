import { Transaction } from "prosemirror-state";

import type { ReactEditorView } from "../ReactEditorView.js";
import { DOMNode } from "../dom.js";
import {
  ReactKeysPluginMetaInternal,
  reactKeysInternalKey,
  reactKeysPluginKey,
} from "../plugins/reactKeys.js";
import {
  CompositionViewDesc,
  TextViewDesc,
  sortViewDescs,
} from "../viewdesc.js";

import { BrowserNodes, orderAround } from "./BrowserNodes.js";
import { findCompositionNode, locateComposition } from "./locate.js";
import { CompositionRange } from "./range.js";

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

/**
 * - `idle`: nothing is being composed, and React owns all of the DOM.
 * - `composing`: the browser is composing. Its changes to the DOM are
 *   observed, and read into the editor state.
 * - `ending`: the browser is done, but the DOM that it composed in is
 *   still protected, in case another composition follows right away.
 */
type Phase = "idle" | "composing" | "ending";

/**
 * Lets the browser compose text in a DOM that React renders.
 *
 * Browsers cancel a composition if the text node being composed in is
 * written to, moved or removed. So, like prosemirror-view, we leave
 * that one text node alone for the duration of the composition, and
 * keep rendering everything else, including the rest of the text
 * block that it's in.
 *
 * The document range that the text node represents is tracked in the
 * react keys plugin state. What's rendered for it depends on whose
 * text node it is:
 *
 * - Usually it's one that we rendered. The component that rendered
 *   it then stays mounted, and keeps rendering what it rendered when
 *   the composition started, so that React has nothing to change.
 * - Browsers also create text nodes of their own to compose in.
 *   Nothing is rendered for the range then. A `CompositionViewDesc`
 *   stands in for the browser's node, which is put in the right
 *   place among its siblings after each commit, and removed when the
 *   composition is over.
 *
 * Each change that the browser makes is read from the DOM as it
 * happens, and dispatched as a transaction, annotated with the range
 * that the text node covers afterwards.
 */
export class CompositionTracker {
  private phase: Phase = "idle";

  /** The text node that the browser is composing in. */
  private node: Text | null = null;

  /** Set when `node` is a text node that the browser created. */
  private standIn: CompositionViewDesc | null = null;
  private isBrowserNode = false;

  private observer: MutationObserver | null = null;
  private browserNodes: BrowserNodes;

  /** The range that we last determined the text node to cover. */
  private located: CompositionRange | null = null;

  /**
   * How much text the text node holds on either side of the composed
   * text, as of the last commit.
   */
  private rendered: { prefix: number; suffix: number } | null = null;
  private flushing = false;
  private endTimeout: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly view: ReactEditorView) {
    this.browserNodes = new BrowserNodes(view);
  }

  /**
   * Whether there's a composition whose DOM hasn't been handed back
   * to React yet.
   */
  get active() {
    return this.phase != "idle";
  }

  /**
   * prosemirror-view considers a composition to be over when the
   * state that it's updated with has stored marks, because it would
   * redraw the composition's DOM to show them. We don't, and the
   * browser is still composing, so that mustn't stick.
   */
  afterUpdate() {
    if (this.phase == "composing") this.view.input.composing = true;
  }

  /**
   * The browser is about to compose in the content of `root`. Start
   * observing what it does.
   */
  start(root: DOMNode) {
    this.finish();
    this.observer = new MutationObserver((records) => {
      this.ingest(records);
      this.flush();
    });
    this.observer.observe(root, observeOptions);
    this.phase = "composing";
  }

  /**
   * The browser is done composing. Read whatever it still has for us,
   * and hand its DOM back to React shortly after.
   */
  end() {
    if (this.phase == "idle") return;
    this.phase = "ending";
    this.takeRecords();
    this.flush();
    if (this.endTimeout != null) clearTimeout(this.endTimeout);
    this.endTimeout = setTimeout(() => this.finish(), END_DELAY);
  }

  /** Immediately hand the composition's DOM back to React. */
  finish() {
    if (this.phase == "idle") return;

    const { view } = this;
    if (!view.isDestroyed) {
      this.takeRecords();
      this.flush();
    }
    this.stop();

    if (!view.isDestroyed) {
      const state = reactKeysInternalKey.getState(view.state);
      if (state?.composition || state?.cursorWrapper) {
        // Rendering without a composition range has React write the
        // final text, or mount its own text in place of the
        // browser's, which `afterCommit` then removes.
        view.dispatch(
          view.state.tr.setMeta(reactKeysPluginKey, {
            composition: null,
            cursorWrapper: null,
          } satisfies ReactKeysPluginMetaInternal)
        );
      }
    }
    // If that didn't render (or there was nothing to render), clean up
    // anyway.
    this.release();
  }

  destroy() {
    this.stop();
    this.release();
  }

  /**
   * Called right before a transaction is dispatched. Transactions that
   * come from reading the composition's DOM changes get annotated with
   * the range that the composition's text node now covers.
   */
  beforeDispatch(tr: Transaction) {
    if (this.phase == "idle") return;
    if (!this.flushing && tr.getMeta("composition") === undefined) return;

    const meta: ReactKeysPluginMetaInternal = {
      ...(tr.getMeta(reactKeysPluginKey) as ReactKeysPluginMetaInternal),
      composition: null,
    };
    const node = findCompositionNode(this.view, this.node);
    const range =
      node && locateComposition(this.view, tr, node, this.node, this.standIn);
    if (range) {
      this.node = node;
      this.located = range;
      meta.composition = range;
    }
    // When the browser composes in a text node of its own, that may
    // well sit inside of the cursor wrapper's marks. Those have to
    // stay where they are, then.
    if (!range || range.key != null) meta.cursorWrapper = null;
    tr.setMeta(reactKeysPluginKey, meta);
  }

  /**
   * Called before React mutates the DOM. Records anything that the
   * browser did that we haven't seen yet, and puts back nodes that it
   * removed, so that React finds the DOM that it expects.
   */
  beforeCommit() {
    if (this.phase == "idle") return;
    this.takeRecords();
    this.browserNodes.restore(this.node);
  }

  /**
   * Called after React has mutated the DOM (and after all view
   * descriptions have been updated), to bring the DOM that the
   * composition is in back in line with the editor state.
   */
  afterCommit() {
    if (this.phase == "idle" && !this.node) return;

    // Everything that happened since `beforeCommit` was React.
    this.observer?.takeRecords();
    try {
      this.reconcile();
    } finally {
      // And everything since then was us.
      this.observer?.takeRecords();
    }
  }

  private reconcile() {
    const { view } = this;
    const range = reactKeysInternalKey.getState(view.state)?.composition;
    const node = this.node;

    if (!range || !node || !node.isConnected) {
      this.abandon();
      this.scheduleFlush();
      return;
    }

    this.dropStandIn();
    this.isBrowserNode = range.key == null;

    if (!this.trim(node, range) || !this.represent(node, range)) {
      this.abandon();
      if (!reactKeysInternalKey.getState(view.state)?.composition) return;
      // This runs in a layout effect, so React renders the result
      // before the browser gets to paint.
      view.dispatch(
        view.state.tr.setMeta(reactKeysPluginKey, {
          composition: null,
        } satisfies ReactKeysPluginMetaInternal)
      );
      return;
    }

    this.sweep();
    this.scheduleFlush();
  }

  /**
   * Make sure that the view descriptions have the text node stand
   * for the composition's range. Returns false when they can't.
   */
  private represent(node: Text, range: CompositionRange) {
    const { view } = this;

    if (range.key != null) {
      // It's the text node of the rendered text that's being held in
      // place, which has a view description of its own.
      const desc = view.docView.nearestDesc(node);
      return (
        desc instanceof TextViewDesc &&
        desc.nodeDOM == node &&
        desc.reactKey == range.key
      );
    }

    const container = node.parentNode;
    const parentDesc = container && view.docView.nearestDesc(container);
    // (When the node isn't directly inside of a node's or mark's
    // content, there's no place for a view description. That happens
    // inside of a cursor wrapper, and is left alone.)
    if (!container || !parentDesc || parentDesc.contentDOM != container) {
      return true;
    }

    const desc = (this.standIn = new CompositionViewDesc(
      parentDesc,
      () => reactKeysInternalKey.getState(view.state)?.composition?.from ?? 0,
      node,
      node,
      view.state.doc.textBetween(range.from, range.to)
    ));
    parentDesc.children.push(desc);
    parentDesc.children.sort(sortViewDescs);

    // The text node may not be where the document says the composed
    // text is, for example because its text block was split, and the
    // part with the composition in it is now drawn elsewhere.
    if (desc.posAtStart != range.from) return false;

    orderAround(parentDesc, node);
    return true;
  }

  /**
   * Make the text node hold the text in `range`, and return whether
   * that worked out.
   *
   * When a change from elsewhere touches the text that shares a text
   * node with the composed text, the protected range shrinks to just
   * the composed text. The text on either side of it is then rendered
   * separately, so it's dropped from the text node. Browsers tolerate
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
   * document, or is gone. Whatever is rendered next will have the
   * browser abandon the composition, so make sure that we agree that
   * it's over.
   */
  private abandon() {
    if (this.phase != "idle" && this.node?.isConnected) {
      const { input } = this.view;
      input.composing = false;
      input.compositionEndedAt = Date.now();
      input.compositionID++;
      this.takeRecords();
      this.stop();
      this.release();
    } else {
      // The browser may still be composing, somewhere that we
      // haven't found yet.
      this.release(this.phase != "idle");
    }
  }

  /** Stop observing. */
  private stop() {
    if (this.endTimeout != null) clearTimeout(this.endTimeout);
    this.endTimeout = null;
    this.observer?.disconnect();
    this.observer = null;
    this.phase = "idle";
  }

  /**
   * Forget about the composition's text node, and remove what the
   * browser left behind. When `composing`, the nodes that it created
   * and that haven't been read yet are kept: one of them may turn out
   * to be the text node that it's composing in.
   */
  private release(composing = false) {
    this.dropStandIn();
    const node = this.node;
    this.node = null;
    this.located = null;
    this.rendered = null;
    if (this.isBrowserNode) node?.parentNode?.removeChild(node);
    this.isBrowserNode = false;
    if (composing) this.sweep();
    else this.browserNodes.clear();
  }

  private sweep() {
    // There may be a node in here that's about to become the
    // composition's text node. Wait until we've read it.
    if (this.view.domObserver.queue.length) return;
    this.browserNodes.sweep(this.node);
  }

  private dropStandIn() {
    const desc = this.standIn;
    if (!desc) return;
    this.standIn = null;
    const siblings = desc.parent?.children;
    const index = siblings ? siblings.indexOf(desc) : -1;
    if (siblings && index > -1) siblings.splice(index, 1);
    desc.parent = undefined;
    if (desc.dom.pmViewDesc == desc) desc.dom.pmViewDesc = undefined;
  }

  /**
   * Records that were taken in `beforeCommit` won't be delivered to
   * the observer's callback anymore, so they need to be read
   * explicitly.
   */
  private scheduleFlush() {
    if (this.flushing || !this.view.domObserver.queue.length) return;
    Promise.resolve().then(() => {
      if (this.phase != "idle" && !this.flushing) this.flush();
    });
  }

  /** Have the changes that the browser made read into the state. */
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
    if (this.observer) this.ingest(this.observer.takeRecords());
  }

  private ingest(records: MutationRecord[]) {
    if (!records.length) return;
    this.browserNodes.record(records, this.node);
    this.view.domObserver.queue.push(...records);
  }
}
