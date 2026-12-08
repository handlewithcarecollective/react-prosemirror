/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { Fragment, Mark, Node, TagParseRule } from "prosemirror-model";
import {
  Decoration,
  DecorationSource,
  EditorView,
  NodeView,
} from "prosemirror-view";

import { ReactEditorView } from "./ReactEditorView.js";
import { InternalDecorationSource } from "./decorations/internalTypes.js";
import { DOMNode, contains, domIndex, isElt } from "./dom.js";

declare global {
  interface Node {
    pmViewDesc?: ViewDesc;
  }
}

/// A ViewMutationRecord represents a DOM
/// [mutation](https://developer.mozilla.org/en-US/docs/Web/API/MutationObserver)
/// or a selection change happens within the view. When the change is
/// a selection change, the record will have a `type` property of
/// `"selection"` (which doesn't occur for native mutation records).
export type ViewMutationRecord =
  | MutationRecord
  | { type: "selection"; target: DOMNode };

// View descriptions are data structures that describe the DOM that is
// used to represent the editor's content. They are used for:
//
// - Incremental redrawing when the document changes
//
// - Figuring out what part of the document a given DOM position
//   corresponds to
//
// - Wiring in custom implementations of the editing interface for a
//   given node
//
// They form a doubly-linked mutable tree, starting at `view.docView`.

export function sortViewDescs(a: ViewDesc, b: ViewDesc) {
  if (a instanceof BufferHackViewDesc) return 1;
  if (b instanceof BufferHackViewDesc) return -1;
  const posDiff = a.getPos() - b.getPos();
  if (posDiff !== 0) return posDiff;
  // When two descs share the same PM position (e.g. a zero-width widget
  // and a text node that starts at the same position), fall back to DOM
  // order so that the viewdesc children match the actual DOM layout.
  // Without this, position computations like `posBeforeChild` can return
  // the wrong PM position for the widget's container.
  const cmp = a.dom.compareDocumentPosition(b.dom);
  if (cmp & 4 /* DOCUMENT_POSITION_FOLLOWING */) return -1;
  if (cmp & 2 /* DOCUMENT_POSITION_PRECEDING */) return 1;
  return 0;
}

// The index each desc was last placed at in its siblings list, so that
// finding it again is usually a lookup rather than an indexOf.
const placedIndexHints = new WeakMap<ViewDesc, number>();

function indexOfViewDesc(list: ViewDesc[], desc: ViewDesc) {
  const hint = placedIndexHints.get(desc);
  // Node and mark view descs are only ever added to a siblings list by
  // placeViewDesc, which gives them a hint. A desc without one is new,
  // and isn't in the list, so there's no need to scan for it.
  if (hint === undefined) return -1;
  // Siblings before it may have been added or removed since, so look
  // a little either side of where it was.
  for (let d = 0; d <= 2; d++) {
    if (list[hint - d] === desc) return hint - d;
    if (list[hint + d] === desc) return hint + d;
  }
  return list.indexOf(desc);
}

function inOrderAt(list: ViewDesc[], i: number) {
  return (
    (i === 0 || sortViewDescs(list[i - 1]!, list[i]!) <= 0) &&
    (i === list.length - 1 || sortViewDescs(list[i]!, list[i + 1]!) <= 0)
  );
}

/**
 * Add `desc` to `list` if it isn't there yet, and move it to its sorted
 * place among the others.
 *
 * Every node view places itself among its siblings when it mounts and
 * after each render. Sorting the whole list each time made mounting N
 * siblings cost O(N²) comparisons. Since the rest of the list is
 * normally already sorted, checking `desc` against its two neighbors is
 * enough, and when it's out of place a binary search finds where it
 * goes.
 *
 * A desc this has never placed is taken to be new and is pushed without
 * scanning the list for it. So a desc must only ever be added to a
 * siblings list through placeViewDesc, or it can end up there twice.
 *
 * This only guarantees that `desc` is in order with its neighbors. When
 * several siblings move without rerendering, the parent's own sort of
 * its children (in useNodeViewDescription and useMarkViewDescription)
 * puts the rest in order.
 */
export function placeViewDesc(list: ViewDesc[], desc: ViewDesc) {
  let i = indexOfViewDesc(list, desc);
  if (i < 0) {
    list.push(desc);
    i = list.length - 1;
  }
  if (!inOrderAt(list, i)) {
    list.splice(i, 1);
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sortViewDescs(list[mid]!, desc) <= 0) lo = mid + 1;
      else hi = mid;
    }
    list.splice(lo, 0, desc);
    i = lo;
  }
  placedIndexHints.set(desc, i);
}

// Bit field used to track DOM damage to a view structure or its
// content.
export const enum Damage {
  None = 0,
  Child = 1, // At least one child has some kind of damage
  ChildList = 2, // Nodes have been added or removed in the child list, or a mark was damaged
  Structure = 4, // The node's own structure or that of a wrapping decoration has been damaged
  Text = 8, // The text content of a text node was changed
}

// Superclass for the various kinds of descriptions. Defines their
// basic structure and shared methods.
export class ViewDesc {
  damage = Damage.None;
  node!: Node | null;

  constructor(
    public parent: ViewDesc | undefined,
    public children: ViewDesc[],
    public getPos: () => number,
    public dom: DOMNode,
    // This is the node that holds the child views. It may be null for
    // descs that don't have children.
    public contentDOM: HTMLElement | null
  ) {
    // An expando property on the DOM node provides a link back to its
    // description.
    dom.pmViewDesc = this;
  }

  // Used to check whether a given description corresponds to a
  // widget/mark/node.
  matchesWidget(_widget: Decoration) {
    return false;
  }
  matchesMark(_mark: Mark) {
    return false;
  }
  matchesNode(
    _node: Node,
    _outerDeco: readonly Decoration[],
    _innerDeco: DecorationSource
  ) {
    return false;
  }
  // @ts-expect-error ...
  matchesHack(nodeName: string) {
    return false;
  }

  // When parsing in-editor content (in domchange.js), we allow
  // descriptions to determine the parse rules that should be used to
  // parse them.
  parseRule(): Omit<TagParseRule, "tag"> | null {
    return null;
  }

  // Used by the editor's event handler to ignore events that come
  // from certain descs.
  // @ts-expect-error ...
  stopEvent(event: Event) {
    return false;
  }

  // The size of the content represented by this desc.
  get size() {
    let size = 0;
    for (let i = 0; i < this.children.length; i++)
      // @ts-expect-error ...
      size += this.children[i].size;
    return size;
  }

  // For block nodes, this represents the space taken up by their
  // start/end tokens.
  get border() {
    return 0;
  }

  destroy() {
    this.parent = undefined;
    if (this.dom.pmViewDesc == this) this.dom.pmViewDesc = undefined;
    for (let i = 0; i < this.children.length; i++) this.children[i]!.destroy();
  }

  posBeforeChild(child: ViewDesc): number {
    for (let i = 0, pos = this.posAtStart; ; i++) {
      const cur = this.children[i];
      if (cur == child) return pos;
      // @ts-expect-error ...
      pos += cur.size;
    }
  }

  get posBefore() {
    return this.parent!.posBeforeChild(this);
  }

  get posAtStart() {
    return this.parent ? this.parent.posBeforeChild(this) + this.border : 0;
  }

  get posAfter() {
    return this.posBefore + this.size;
  }

  get posAtEnd() {
    return this.posAtStart + this.size - 2 * this.border;
  }

  localPosFromDOM(dom: DOMNode, offset: number, bias: number): number {
    // If the DOM position is in the content, use the child desc after
    // it to figure out a position.
    if (this.contentDOM && contains(this.contentDOM, dom)) {
      if (bias < 0) {
        let domBefore, desc: ViewDesc | undefined;
        if (dom == this.contentDOM) {
          domBefore = dom.childNodes[offset - 1];
        } else {
          while (dom.parentNode != this.contentDOM) dom = dom.parentNode!;
          domBefore = dom.previousSibling;
        }
        while (
          domBefore &&
          !(
            (desc = domBefore.pmViewDesc as ViewDesc | undefined) &&
            desc.parent == this
          )
        )
          domBefore = domBefore.previousSibling;
        return domBefore
          ? this.posBeforeChild(desc!) + desc!.size
          : this.posAtStart;
      } else {
        let domAfter, desc: ViewDesc | undefined;
        if (dom == this.contentDOM) {
          domAfter = dom.childNodes[offset];
        } else {
          while (dom.parentNode != this.contentDOM) dom = dom.parentNode!;
          domAfter = dom.nextSibling;
        }
        while (
          domAfter &&
          !(
            (desc = domAfter.pmViewDesc as ViewDesc | undefined) &&
            desc.parent == this
          )
        )
          domAfter = domAfter.nextSibling;

        return domAfter ? this.posBeforeChild(desc!) : this.posAtEnd;
      }
    }
    // Otherwise, use various heuristics, falling back on the bias
    // parameter, to determine whether to return the position at the
    // start or at the end of this view desc.
    let atEnd;
    if (dom == this.dom && this.contentDOM) {
      atEnd = offset > domIndex(this.contentDOM);
    } else if (
      this.contentDOM &&
      this.contentDOM != this.dom &&
      this.dom.contains(this.contentDOM)
    ) {
      const rel = dom.compareDocumentPosition(this.contentDOM);
      if (rel & 16) {
        // this.contentDOM is inside dom
        atEnd =
          offset >
          Array.from(dom.childNodes).findIndex((n) =>
            n.contains(this.contentDOM)
          );
      } else {
        // Check if after or before
        atEnd = !(rel & 4);
      }
    } else if (this.dom.firstChild) {
      if (offset == 0)
        for (let search = dom; ; search = search.parentNode!) {
          if (search == this.dom) {
            atEnd = false;
            break;
          }
          if (search.previousSibling) break;
        }
      if (atEnd == null && offset == dom.childNodes.length)
        for (let search = dom; ; search = search.parentNode!) {
          if (search == this.dom) {
            atEnd = true;
            break;
          }
          if (search.nextSibling) break;
        }
    }
    return (atEnd == null ? bias > 0 : atEnd) ? this.posAtEnd : this.posAtStart;
  }

  // Scan up the dom finding the first desc that is a descendant of
  // this one.
  nearestDesc(dom: DOMNode): ViewDesc | undefined;
  nearestDesc(dom: DOMNode, onlyNodes: true): NodeViewDesc | undefined;
  nearestDesc(
    dom: DOMNode,
    onlyNodes = false
  ): ViewDesc | NodeViewDesc | undefined {
    for (
      let first = true, cur: DOMNode | null = dom;
      cur;
      cur = cur.parentNode
    ) {
      const desc = this.getDesc(cur);
      let nodeDOM;
      if (desc && (!onlyNodes || desc.node)) {
        // If dom is outside of this desc's nodeDOM, don't count it.
        if (
          first &&
          (nodeDOM = (desc as NodeViewDesc).nodeDOM) &&
          !(isElt(nodeDOM) ? contains(nodeDOM, dom) : nodeDOM == dom)
        )
          first = false;
        else return desc as ViewDesc | NodeViewDesc | undefined;
      }
    }
    return;
  }

  getDesc(dom: DOMNode) {
    const desc = dom.pmViewDesc as ViewDesc | undefined;
    for (let cur: ViewDesc | undefined = desc; cur; cur = cur.parent)
      if (cur == this) return desc;
    return;
  }

  posFromDOM(dom: DOMNode, offset: number, bias: number) {
    for (let scan: DOMNode | null = dom; scan; scan = scan.parentNode) {
      const desc = this.getDesc(scan);
      if (desc) return desc.localPosFromDOM(dom, offset, bias);
    }
    return -1;
  }

  // Find the desc for the node after the given pos, if any. (When a
  // parent node overrode rendering, there might not be one.)
  descAt(pos: number): NodeViewDesc | undefined {
    for (let i = 0, offset = 0; i < this.children.length; i++) {
      let child = this.children[i]!;
      const end = offset + child.size;
      if (offset == pos && end != offset) {
        while (!child.border && child.children.length) {
          for (let i = 0; i < child.children.length; i++) {
            const inner = child.children[i]!;
            if (inner.size) {
              child = inner;
              break;
            }
          }
        }
        return child as NodeViewDesc;
      }
      if (pos < end) return child.descAt(pos - offset - child.border);
      offset = end;
    }
    return;
  }

  domFromPos(
    pos: number,
    side: number
  ): { node: DOMNode; offset: number; atom?: number } {
    if (!this.contentDOM) return { node: this.dom, offset: 0, atom: pos + 1 };
    // First find the position in the child array
    let i = 0,
      offset = 0;
    for (let curPos = 0; i < this.children.length; i++) {
      const child = this.children[i]!,
        end = curPos + child.size;
      if (end > pos) {
        offset = pos - curPos;
        break;
      }
      curPos = end;
    }
    // If this points into the middle of a child, call through
    if (offset)
      return this.children[i]!.domFromPos(
        offset - this.children[i]!.border,
        side
      );
    // Go back if there were any zero-length widgets with side >= 0 before this point
    for (; i > 0; i--) {
      const prev = this.children[i - 1];
      if (
        prev?.size ||
        !(
          prev instanceof BufferHackViewDesc ||
          (prev instanceof WidgetViewDesc && prev.side >= 0)
        )
      )
        break;
    }
    // Scan towards the first useable node
    if (side <= 0) {
      let prev,
        enter = true;
      for (; ; i--, enter = false) {
        prev = i ? this.children[i - 1] : null;
        if (!prev || prev.dom.parentNode == this.contentDOM) break;
      }
      if (prev && side && enter && !prev.border && !prev.domAtom) {
        return prev.domFromPos(prev.size, side);
      }
      return {
        node: this.contentDOM,
        offset: prev ? domIndex(prev.dom) + 1 : 0,
      };
    } else {
      let next,
        enter = true;
      for (; ; i++, enter = false) {
        next = i < this.children.length ? this.children[i] : null;
        if (!next || next.dom.parentNode == this.contentDOM) break;
      }
      if (next && enter && !next.border && !next.domAtom)
        return next.domFromPos(0, side);
      return {
        node: this.contentDOM,
        offset: next ? domIndex(next.dom) : this.contentDOM.childNodes.length,
      };
    }
  }

  // Used to find a DOM range in a single parent for a given changed
  // range.
  parseRange(
    from: number,
    to: number,
    base = 0
  ): {
    node: DOMNode;
    from: number;
    to: number;
    fromOffset: number;
    toOffset: number;
  } {
    if (this.children.length == 0)
      return {
        node: this.contentDOM!,
        from,
        to,
        fromOffset: 0,

        toOffset: this.contentDOM!.childNodes.length,
      };

    let fromOffset = -1,
      toOffset = -1;
    for (let offset = base, i = 0; ; i++) {
      const child = this.children[i]!,
        end = offset + child.size;
      if (fromOffset == -1 && from <= end) {
        const childBase = offset + child.border;
        // FIXME maybe descend mark views to parse a narrower range?
        if (
          from >= childBase &&
          to <= end - child.border &&
          child.node &&
          child.contentDOM &&
          this.contentDOM!.contains(child.contentDOM)
        )
          return child.parseRange(from, to, childBase);

        from = offset;
        for (let j = i; j > 0; j--) {
          const prev = this.children[j - 1]!;
          if (
            prev.size &&
            prev.dom.parentNode == this.contentDOM &&
            !prev.emptyChildAt(1)
          ) {
            fromOffset = domIndex(prev.dom) + 1;
            break;
          }
          from -= prev.size;
        }
        if (fromOffset == -1) fromOffset = 0;
      }
      if (fromOffset > -1 && (end > to || i == this.children.length - 1)) {
        to = end;
        for (let j = i + 1; j < this.children.length; j++) {
          const next = this.children[j]!;
          if (
            next.size &&
            next.dom.parentNode == this.contentDOM &&
            !next.emptyChildAt(-1)
          ) {
            toOffset = domIndex(next.dom);
            break;
          }
          to += next.size;
        }

        if (toOffset == -1) toOffset = this.contentDOM!.childNodes.length;
        break;
      }
      offset = end;
    }

    return { node: this.contentDOM!, from, to, fromOffset, toOffset };
  }

  emptyChildAt(side: number): boolean {
    if (this.border || !this.contentDOM || !this.children.length) return false;
    const child = this.children[side < 0 ? 0 : this.children.length - 1];
    // @ts-expect-error ...
    return child.size == 0 || child.emptyChildAt(side);
  }

  domAfterPos(pos: number): DOMNode {
    const { node, offset } = this.domFromPos(pos, 0);
    if (!isElt(node) || offset == node.childNodes.length)
      throw new RangeError("No node after pos " + pos);
    // @ts-expect-error ...
    return node.childNodes[offset];
  }

  ignoreMutation(mutation: ViewMutationRecord): boolean {
    return !this.contentDOM && mutation.type != "selection";
  }

  get contentLost() {
    return (
      this.contentDOM &&
      this.contentDOM != this.dom &&
      !this.dom.contains(this.contentDOM)
    );
  }

  markDamage(damage: Damage) {
    if (damage) {
      this.damage |= damage;
      this.markParentDamage();
    }
  }

  markParentDamage() {
    /* eslint-disable-next-line @typescript-eslint/no-this-alias */
    for (let cur: ViewDesc = this; ; ) {
      const { parent } = cur;

      if (!parent || parent.damage & Damage.Child) break;
      parent.damage |= Damage.Child;
      cur = parent;
    }
  }

  get domAtom() {
    return false;
  }

  get ignoreForCoords() {
    return false;
  }

  get ignoreForSelection() {
    return false;
  }

  isText(_text: string) {
    return false;
  }
}

// A widget desc represents a widget decoration, which is a DOM node
// drawn between the document nodes.
export class WidgetViewDesc extends ViewDesc {
  constructor(
    parent: ViewDesc | undefined,
    getPos: () => number,
    public widget: Decoration,
    dom: DOMNode
  ) {
    super(parent, [], getPos, dom, null);
    this.widget = widget;
  }

  matchesWidget(widget: Decoration) {
    return !this.damage && (widget as any).type.eq((this.widget as any).type);
  }

  parseRule() {
    return { ignore: true };
  }

  stopEvent(event: Event) {
    const stop = this.widget.spec.stopEvent;
    return stop ? stop(event) : false;
  }

  ignoreMutation(mutation: ViewMutationRecord) {
    return mutation.type != "selection" || this.widget.spec.ignoreSelection;
  }

  get domAtom() {
    return true;
  }

  get ignoreForSelection() {
    return !!(this.widget as any).type.spec.relaxedSide;
  }

  get side() {
    return (this.widget as any).type.side as number;
  }
}

export class CompositionViewDesc extends ViewDesc {
  constructor(
    parent: ViewDesc | undefined,
    getPos: () => number,
    dom: DOMNode,
    public textDOM: Text,
    public text: string
  ) {
    super(parent, [], getPos, dom, null);
  }

  get size() {
    return this.text.length;
  }

  localPosFromDOM(dom: DOMNode, offset: number) {
    if (dom != this.textDOM) return this.posAtStart + (offset ? this.size : 0);
    return this.posAtStart + offset;
  }

  domFromPos(pos: number) {
    return { node: this.textDOM, offset: pos };
  }

  ignoreMutation(mut: ViewMutationRecord) {
    return mut.type === "characterData" && mut.target.nodeValue == mut.oldValue;
  }
}

/// By default, document marks are rendered using the result of the
/// [`toDOM`](#model.MarkSpec.toDOM) method of their spec, and managed entirely
/// by the editor. For some use cases, you want more control over the behavior
/// of a mark's in-editor representation, and need to
/// [define](#view.EditorProps.markViews) a custom mark view.
///
/// Objects returned as mark views must conform to this interface.
export interface MarkView {
  /// The outer DOM node that represents the document node.
  dom: HTMLElement;

  /// The DOM node that should hold the mark's content. When this is not
  /// present, the `dom` property is used as the content DOM.
  contentDOM?: HTMLElement | null;

  /// When given, this is called when the view is updating itself. It
  /// will be given a mark (of the same type as the current one). When it
  /// returns true, the existing DOM is kept and reused (its content is
  /// still managed by ProseMirror); when it returns false, the mark view
  /// is rebuilt.
  update?: (mark: Mark) => boolean;

  /// Called when a [mutation](#view.ViewMutationRecord) happens within the
  /// view. Return false if the editor should re-read the selection or re-parse
  /// the range around the mutation, true if it can safely be ignored.
  ignoreMutation?: (mutation: ViewMutationRecord) => boolean;

  /// Called when the mark view is removed from the editor or the whole
  /// editor is destroyed.
  destroy?: () => void;
}

// A mark desc represents a mark. May have multiple children,
// depending on how the mark is split. Note that marks are drawn using
// a fixed nesting order, for simplicity and predictability, so in
// some cases they will be split more often than would appear
// necessary.
export class MarkViewDesc extends ViewDesc {
  constructor(
    parent: ViewDesc | undefined,
    children: ViewDesc[],
    getPos: () => number,
    public mark: Mark,
    dom: HTMLElement,
    contentDOM: HTMLElement,
    public spec: MarkView
  ) {
    super(parent, children, getPos, dom, contentDOM);
  }

  parseRule() {
    if (this.damage & Damage.Structure || this.mark.type.spec.reparseInView)
      return null;
    return {
      mark: this.mark.type.name,
      attrs: this.mark.attrs,
      contentElement: this.contentDOM!,
    };
  }

  matchesMark(mark: Mark) {
    return !(this.damage & Damage.Structure) && this.mark.eq(mark);
  }

  markDamage(damage: Damage) {
    this.damage |= damage;
    this.parent?.markDamage(Damage.ChildList);
  }

  ignoreMutation(mutation: ViewMutationRecord) {
    return this.spec.ignoreMutation
      ? this.spec.ignoreMutation(mutation)
      : super.ignoreMutation(mutation);
  }

  destroy() {
    if (this.spec.destroy) this.spec.destroy();
    super.destroy();
  }
}

// Node view descs are the main, most common type of view desc, and
// correspond to an actual node in the document. Unlike mark descs,
// they populate their child array themselves.
export class NodeViewDesc extends ViewDesc {
  constructor(
    parent: ViewDesc | undefined,
    children: ViewDesc[],
    getPos: () => number,
    public node: Node,
    public outerDeco: readonly Decoration[],
    public innerDeco: DecorationSource,
    dom: DOMNode,
    contentDOM: HTMLElement | null,
    public nodeDOM: DOMNode
  ) {
    super(parent, children, getPos, dom, contentDOM);
  }

  parseRule(addedNodes?: readonly DOMNode[]) {
    // Experimental kludge to allow opt-in re-parsing of nodes
    if (this.node.type.spec.reparseInView) return null;
    // FIXME the assumption that this can always return the current
    // attrs means that if the user somehow manages to change the
    // attrs in the dom, that won't be picked up. Not entirely sure
    // whether this is a problem
    const rule: Omit<TagParseRule, "tag"> = {
      node: this.node.type.name,
      attrs: this.node.attrs,
    };
    if (this.node.type.whitespace == "pre") rule.preserveWhitespace = "full";
    if (!this.contentDOM) {
      rule.getContent = () => this.node.content;
    } else if (!this.contentLost) {
      rule.contentElement = this.contentDOM;
    } else {
      // Chrome likes to randomly recreate parent nodes when
      // backspacing things. When that happens, this tries to find the
      // new parent.
      for (let i = this.children.length - 1; i >= 0; i--) {
        const child = this.children[i];
        // @ts-expect-error ...
        if (this.dom.contains(child.dom.parentNode)) {
          // @ts-expect-error ...
          rule.contentElement = child.dom.parentNode as HTMLElement;
          break;
        }
      }
      if (!rule.contentElement) {
        const found =
          addedNodes &&
          addedNodes.find(
            (n) =>
              isElt(n) &&
              addedNodes.indexOf(n.parentNode!) < 0 &&
              this.dom.contains(n)
          );
        if (found) rule.contentElement = found as HTMLElement;
        else rule.getContent = () => Fragment.empty;
      }
    }
    return rule;
  }

  matchesNode(
    node: Node,
    outerDeco: readonly Decoration[],
    innerDeco: DecorationSource
  ) {
    return (
      !this.damage &&
      node.eq(this.node) &&
      sameOuterDeco(outerDeco, this.outerDeco) &&
      (innerDeco as InternalDecorationSource).eq(this.innerDeco)
    );
  }

  get size() {
    return this.node.nodeSize;
  }

  get border() {
    return this.node.isLeaf ? 0 : 1;
  }

  updateChildren(_view: EditorView, _pos: number) {
    // Omitted to avoid reproducing lots of unused code.
    // Overidden elsewhere in case this is ever vendored.
  }

  // If this desc must be updated to match the given node decoration,
  // do so and return true.
  update(
    node: Node,
    outerDeco: readonly Decoration[],
    innerDeco: DecorationSource,
    view: EditorView,
    pos: number
  ) {
    if (this.damage & Damage.Structure || !node.sameMarkup(this.node))
      return false;
    this.updateInner(node, outerDeco, innerDeco, view, pos);
    return true;
  }

  updateInner(
    node: Node,
    outerDeco: readonly Decoration[],
    innerDeco: DecorationSource,
    view: EditorView,
    pos: number
  ) {
    this.updateOuterDeco(outerDeco);
    this.node = node;
    this.innerDeco = innerDeco;
    if (this.contentDOM) this.updateChildren(view, pos + 1);
    this.damage = Damage.None;
  }

  updateOuterDeco(outerDeco: readonly Decoration[]) {
    this.outerDeco = outerDeco;
  }

  // Mark this node as being the selected node.
  selectNode() {
    if (isElt(this.nodeDOM)) {
      this.nodeDOM.classList.add("ProseMirror-selectednode");

      if (this.contentDOM || !this.node.type.spec.draggable)
        this.nodeDOM.draggable = true;
    }
  }

  // Remove selected node marking from this node.
  deselectNode() {
    if (isElt(this.nodeDOM)) {
      this.nodeDOM.classList.remove("ProseMirror-selectednode");
      if (this.contentDOM || !this.node.type.spec.draggable)
        this.nodeDOM.removeAttribute("draggable");
    }
  }

  get domAtom() {
    return this.node.isAtom;
  }
}

export class TextViewDesc extends NodeViewDesc {
  constructor(
    parent: ViewDesc | undefined,
    children: ViewDesc[],
    getPos: () => number,
    node: Node,
    outerDeco: readonly Decoration[],
    innerDeco: DecorationSource,
    dom: DOMNode,
    nodeDOM: DOMNode
  ) {
    super(
      parent,
      children,
      getPos,
      node,
      outerDeco,
      innerDeco,
      dom,
      null,
      nodeDOM
    );
  }

  parseRule() {
    let skip = this.nodeDOM.parentNode;
    while (skip && skip != this.dom && !(skip as any).pmIsDeco)
      skip = skip.parentNode;
    return { skip: (skip || true) as any };
  }

  update(
    node: Node,
    outerDeco: readonly Decoration[],
    _innerDeco: DecorationSource,
    _view: ReactEditorView
  ) {
    if (
      this.damage & Damage.Structure ||
      (this.damage && !this.inParent()) ||
      !node.sameMarkup(this.node)
    )
      return false;
    this.updateOuterDeco(outerDeco);
    this.node = node;
    this.damage = Damage.None;
    return true;
  }

  inParent() {
    const parentDOM = this.parent!.contentDOM;
    for (let n: DOMNode | null = this.nodeDOM; n; n = n.parentNode)
      if (n == parentDOM) return true;
    return false;
  }

  domFromPos(pos: number) {
    return { node: this.nodeDOM, offset: pos };
  }

  localPosFromDOM(dom: DOMNode, offset: number, bias: number) {
    if (dom == this.nodeDOM)
      return this.posAtStart + Math.min(offset, this.node.text!.length);
    return super.localPosFromDOM(dom, offset, bias);
  }

  get domAtom() {
    return false;
  }

  isText(text: string) {
    return this.node.text == text;
  }

  ignoreMutation(_mutation: ViewMutationRecord): boolean {
    return false;
  }
}

// A dummy desc used to tag extra BR or IMG nodes created to work
// around contentEditable terribleness.
export class BufferHackViewDesc extends ViewDesc {
  parseRule() {
    return { ignore: true };
  }
  matchesHack(nodeName: string) {
    return !this.damage && this.dom.nodeName == nodeName;
  }
  get domAtom() {
    return true;
  }
  get ignoreForCoords() {
    return this.dom.nodeName == "IMG";
  }
}

// A separate subclass is used for customized node views, so that the
// extra checks only have to be made for nodes that are actually
// customized.
export class CustomNodeViewDesc extends NodeViewDesc {
  constructor(
    parent: ViewDesc | undefined,
    children: ViewDesc[],
    getPos: () => number,
    node: Node,
    outerDeco: readonly Decoration[],
    innerDeco: DecorationSource,
    dom: HTMLElement,
    contentDOM: HTMLElement | null,
    nodeDOM: HTMLElement,
    readonly spec: NodeView
  ) {
    super(
      parent,
      children,
      getPos,
      node,
      outerDeco,
      innerDeco,
      dom,
      contentDOM,
      nodeDOM
    );
  }

  // A custom `update` method gets to decide whether the update goes
  // through. If it does, and there's a `contentDOM` node, our logic
  // updates the children.
  update(
    node: Node,
    outerDeco: readonly Decoration[],
    innerDeco: DecorationSource,
    view: EditorView,
    pos: number
  ) {
    if (this.damage & Damage.Structure) return false;
    if (
      this.spec.update &&
      (this.node.type == node.type || this.spec.multiType)
    ) {
      const result = this.spec.update(node, outerDeco, innerDeco);
      if (result) this.updateInner(node, outerDeco, innerDeco, view, pos);
      return result;
    } else if (!this.contentDOM && !node.isLeaf) {
      return false;
    } else {
      return super.update(node, outerDeco, innerDeco, view, pos);
    }
  }

  selectNode() {
    this.spec.selectNode ? this.spec.selectNode.call(this) : super.selectNode();
  }

  deselectNode() {
    this.spec.deselectNode
      ? this.spec.deselectNode.call(this)
      : super.deselectNode();
  }

  destroy() {
    if (this.spec.destroy) this.spec.destroy();
    super.destroy();
  }

  stopEvent(event: Event) {
    return this.spec.stopEvent ? this.spec.stopEvent(event) : false;
  }

  ignoreMutation(mutation: ViewMutationRecord) {
    return this.spec.ignoreMutation
      ? this.spec.ignoreMutation(mutation)
      : super.ignoreMutation(mutation);
  }
}

export class ReactMarkViewDesc extends MarkViewDesc {
  destroy() {
    // React has already destroyed the children (if needed).
    this.children = [];
    super.destroy();
  }
}

export class ReactNodeViewDesc extends CustomNodeViewDesc {
  updateChildren(_view: EditorView, _pos: number) {
    // React has already updated the children.
  }

  updateOuterDeco(outerDeco: readonly Decoration[]) {
    // React has already updated the decorations.
    this.outerDeco = outerDeco;
  }

  destroy() {
    // React has already destroyed the children (if needed).
    this.children = [];
    super.destroy();
  }
}

export function sameOuterDeco(
  a: readonly Decoration[],
  b: readonly Decoration[]
) {
  if (a.length != b.length) return false;
  // @ts-expect-error ...
  for (let i = 0; i < a.length; i++) if (!a[i].type.eq(b[i].type)) return false;
  return true;
}

// Find a piece of text in an inline fragment, overlapping from-to.
// Ported from prosemirror-view's findTextInFragment.
export function findTextInFragment(
  frag: Fragment,
  text: string,
  from: number,
  to: number
): number {
  for (let i = 0, pos = 0; i < frag.childCount && pos <= to; ) {
    const child = frag.child(i++);
    const childStart = pos;
    pos += child.nodeSize;
    if (!child.isText) continue;
    let str = child.text!;
    while (i < frag.childCount) {
      const next = frag.child(i++);
      pos += next.nodeSize;
      if (!next.isText) break;
      str += next.text;
    }
    if (pos >= from) {
      if (
        pos >= to &&
        str.slice(to - text.length - childStart, to - childStart) === text
      ) {
        return to - text.length;
      }
      const found =
        childStart < to ? str.lastIndexOf(text, to - childStart - 1) : -1;
      if (found >= 0 && found + text.length + childStart >= from) {
        return childStart + found;
      }
      if (
        from === to &&
        str.length >= to + text.length - childStart &&
        str.slice(to - childStart, to - childStart + text.length) === text
      ) {
        return to;
      }
    }
  }
  return -1;
}
