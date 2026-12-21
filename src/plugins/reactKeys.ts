import { Node } from "prosemirror-model";
import { Plugin, PluginKey, Transaction } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

import { ReactWidgetType, widget } from "../decorations/ReactWidgetType.js";

export function createNodeKey() {
  const key = Math.floor(Math.random() * 0xffffffffffff).toString(16);
  return key;
}

/**
 * The range of text, relative to the start of a node's content,
 * that is currently owned by an in-progress IME composition. While
 * it's set, React renders nothing for this range: the DOM that
 * represents it belongs to the browser.
 */
export interface CompositionOffsets {
  from: number;
  to: number;
  key: string | null;
}

export interface KeyNode {
  key: string;
  children: readonly KeyNode[];
  composition: CompositionOffsets | null;
}

export interface CompositionRange {
  /**
   * The range of text that the composition's DOM text node
   * represents. This can be more than just the text that's being
   * composed: browsers usually compose inside of an existing text
   * node.
   */
  from: number;
  to: number;
  /**
   * The part of that range that the composition itself has produced.
   * As long as this is left alone, the composition can continue.
   */
  activeFrom: number;
  activeTo: number;
  /**
   * The React key of the rendered text that the composition is
   * happening in. That text stays mounted, and keeps rendering what
   * it rendered when the composition started. Null when the browser
   * is composing in a text node of its own, in which case nothing is
   * rendered for the range.
   */
  key: string | null;
}

export interface ReactKeysPluginState {
  posToKey: Map<number, string>;
  keyToPos: Map<string, number>;
}

export interface ReactKeysInternalState extends ReactKeysPluginState {
  keyTree: KeyNode;
  cursorWrapper: Decoration | null;
  /**
   * The document range of the text that an in-progress IME
   * composition is protecting, if any.
   */
  composition: CompositionRange | null;
}

export const reactKeysPluginKey = new PluginKey<ReactKeysInternalState>(
  "@handlewithcare/react-prosemirror/reactKeys"
);

export type ReactKeysPluginMeta = { overrides?: Record<number, number> };

export type ReactKeysPluginMetaInternal = ReactKeysPluginMeta & {
  cursorWrapper?: Decoration | null;
  composition?: CompositionRange | null;
};

const LEAF = "\ufffc";

function compositionText(doc: Node, range: CompositionRange) {
  return doc.textBetween(range.from, range.to, LEAF, LEAF);
}

function validComposition(doc: Node, range: CompositionRange | null) {
  if (!range || range.from >= range.to) return null;
  if (range.from < 0 || range.to > doc.content.size) return null;
  if (range.activeFrom < range.from || range.activeTo > range.to) return null;
  if (range.activeFrom > range.activeTo) return null;
  const $from = doc.resolve(range.from);
  const $to = doc.resolve(range.to);
  if (!$from.sameParent($to) || !$from.parent.inlineContent) return null;
  if (compositionText(doc, range).includes(LEAF)) return null;
  return range;
}

/**
 * Maps the protected composition range through a transaction that
 * didn't come from the composition itself.
 *
 * The composition survives as long as the text that it produced is
 * untouched. If the rest of the text in its DOM text node is also
 * untouched (changes directly next to it are fine), nothing changes.
 * Otherwise the range shrinks to just the composed text, so that
 * everything around it can be rendered normally.
 */
function mapComposition(
  range: CompositionRange,
  tr: Transaction,
  oldDoc: Node,
  newDoc: Node
) {
  if (!tr.docChanged) return range;

  const activeFrom = tr.mapping.map(range.activeFrom, 1);
  const activeTo =
    range.activeFrom == range.activeTo
      ? activeFrom
      : tr.mapping.map(range.activeTo, -1);
  if (activeFrom > activeTo) return null;

  const text = (doc: Node, from: number, to: number) =>
    doc.textBetween(from, to, LEAF, LEAF);
  if (
    text(newDoc, activeFrom, activeTo) !==
    text(oldDoc, range.activeFrom, range.activeTo)
  ) {
    return null;
  }

  const from = Math.min(tr.mapping.map(range.from, 1), activeFrom);
  const to = Math.max(tr.mapping.map(range.to, -1), activeTo);
  const key = range.key;
  const whole = validComposition(newDoc, {
    from,
    to,
    activeFrom,
    activeTo,
    key,
  });
  if (whole && text(newDoc, from, to) === text(oldDoc, range.from, range.to)) {
    return whole;
  }

  return validComposition(newDoc, {
    from: activeFrom,
    to: activeTo,
    activeFrom,
    activeTo,
    key,
  });
}

/**
 * Tracks a unique key for each (non-text) node in the
 * document, identified by its current position. Keys are
 * (mostly) stable across transaction applications. The
 * key for a given node can be accessed by that node's
 * current position in the document, and vice versa.
 */
export function reactKeys() {
  return new Plugin({
    key: reactKeysPluginKey,
    state: {
      init(_, state) {
        const next: ReactKeysInternalState = {
          posToKey: new Map<number, string>(),
          keyToPos: new Map<string, number>(),
          keyTree: { key: "", children: [], composition: null },
          cursorWrapper: null,
          composition: null,
        };
        state.doc.descendants((_, pos) => {
          const key = createNodeKey();

          next.posToKey.set(pos, key);
          next.keyToPos.set(key, pos);
          return true;
        });

        next.keyTree = buildKeyTree(
          state.doc,
          next.posToKey,
          next.composition,
          next.keyTree
        );

        return next;
      },
      /**
       * Keeps node keys stable across transactions.
       *
       * To accomplish this, we map each node position forwards
       * through the transaction to identify its current position,
       * and assign its key to that new position, dropping it if the
       * node was deleted.
       */
      apply(tr, value, oldState, newState) {
        const meta = tr.getMeta(reactKeysPluginKey) as
          | ReactKeysPluginMetaInternal
          | undefined;

        const overrides = meta && "overrides" in meta ? meta.overrides : {};

        const cursorWrapper =
          meta && "cursorWrapper" in meta ? meta.cursorWrapper : undefined;

        const composition =
          meta && "composition" in meta ? meta.composition : undefined;

        const next: ReactKeysInternalState = {
          posToKey: new Map<number, string>(),
          keyToPos: new Map<string, number>(),
          keyTree: value.keyTree,
          cursorWrapper:
            cursorWrapper === undefined
              ? value.cursorWrapper
                ? widget(
                    tr.mapping.map(value.cursorWrapper.from, -1),
                    (
                      value.cursorWrapper as Decoration & {
                        type: ReactWidgetType;
                      }
                    ).type.Component,
                    value.cursorWrapper.spec
                  )
                : null
              : cursorWrapper,
          composition:
            composition === undefined
              ? value.composition &&
                mapComposition(
                  value.composition,
                  tr,
                  oldState.doc,
                  newState.doc
                )
              : validComposition(newState.doc, composition ?? null),
        };

        if (!tr.docChanged && next.composition === value.composition) {
          if (next.cursorWrapper === value.cursorWrapper) return value;
          return { ...value, cursorWrapper: next.cursorWrapper };
        }

        if (!tr.docChanged) {
          return {
            ...value,
            cursorWrapper: next.cursorWrapper,
            composition: next.composition,
            keyTree: buildKeyTree(
              newState.doc,
              value.posToKey,
              next.composition,
              value.keyTree
            ),
          };
        }

        const posToKeyEntries = Array.from(value.posToKey.entries()).sort(
          ([a], [b]) => a - b
        );
        for (const [pos, key] of posToKeyEntries) {
          const override = overrides?.[pos];

          const { pos: newPos, deleted } =
            override === undefined
              ? tr.mapping.mapResult(pos)
              : { pos: override, deleted: false };

          if (deleted) continue;

          next.posToKey.set(newPos, key);
          next.keyToPos.set(key, newPos);
        }

        if (value.composition && next.composition) {
          followComposition(
            oldState.doc,
            newState.doc,
            value.composition,
            next.composition,
            value,
            next
          );
        }

        newState.doc.descendants((_, pos) => {
          if (next.posToKey.has(pos)) return true;

          const key = createNodeKey();
          next.posToKey.set(pos, key);
          next.keyToPos.set(key, pos);
          return true;
        });

        next.keyTree = buildKeyTree(
          newState.doc,
          next.posToKey,
          next.composition,
          next.keyTree
        );

        return next;
      },
    },
    props: {
      decorations(state) {
        const deco = reactKeysPluginKey.getState(state)?.cursorWrapper;

        if (!deco) return DecorationSet.empty;

        return DecorationSet.create(state.doc, [deco]);
      },
    },
  });
}

/**
 * Keys normally stay with the first part of a node that gets split.
 * The DOM that the browser is composing in can't be moved, though, so
 * while there's a composition, the nodes around it keep their keys
 * (and with that, their DOM) no matter which part it ends up in.
 */
function followComposition(
  oldDoc: Node,
  newDoc: Node,
  oldRange: CompositionRange,
  newRange: CompositionRange,
  value: ReactKeysPluginState,
  next: ReactKeysPluginState
) {
  const $old = oldDoc.resolve(oldRange.from);
  const $new = newDoc.resolve(newRange.from);
  if ($old.depth != $new.depth) return;

  for (let depth = $old.depth; depth > 0; depth--) {
    if ($old.node(depth).type != $new.node(depth).type) return;
    const key = value.posToKey.get($old.before(depth));
    const pos = $new.before(depth);
    if (key == null || next.posToKey.get(pos) == key) continue;

    // Whichever node the key was mapped to gets a new one
    const displaced = next.keyToPos.get(key);
    if (displaced != null) next.posToKey.delete(displaced);
    const replaced = next.posToKey.get(pos);
    if (replaced != null) next.keyToPos.delete(replaced);

    next.posToKey.set(pos, key);
    next.keyToPos.set(key, pos);
  }
}

function buildKeyTree(
  doc: Node,
  posToKey: Map<number, string>,
  composition: CompositionRange | null,
  oldTree: KeyNode
): KeyNode {
  // The position of the node whose content holds the composition
  // (-1 for the doc itself), and where its content starts.
  let compositionPos: number | null = null;
  let compositionStart = 0;
  if (composition) {
    const $from = doc.resolve(composition.from);
    compositionPos = $from.depth ? $from.before() : -1;
    compositionStart = $from.start();
  }

  function offsetsFor(pos: number): CompositionOffsets | null {
    if (!composition || pos !== compositionPos) return null;
    return {
      from: composition.from - compositionStart,
      to: composition.to - compositionStart,
      key: composition.key,
    };
  }

  function sameOffsets(
    a: CompositionOffsets | null,
    b: CompositionOffsets | null
  ) {
    return (
      a === b ||
      (!!a && !!b && a.from === b.from && a.to === b.to && a.key === b.key)
    );
  }

  const oldByKey = new Map<string, KeyNode>();
  const queue = [oldTree];
  let head: KeyNode | undefined;
  while ((head = queue.pop())) {
    oldByKey.set(head.key, head);
    queue.push(...head.children);
  }

  function buildChildren(parent: Node, firstChildPos: number) {
    const children: KeyNode[] = [];
    parent.forEach((child, offset) =>
      children.push(build(child, firstChildPos + offset))
    );
    return children;
  }

  function build(node: Node, pos: number) {
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const key = posToKey.get(pos)!;
    const children = buildChildren(node, pos + 1);
    const composition = offsetsFor(pos);
    const old = oldByKey.get(key);

    if (
      old &&
      old.children.length === children.length &&
      old.children.every((c, i) => c === children[i]) &&
      sameOffsets(composition, old.composition)
    ) {
      return old;
    }

    return { key, children, composition };
  }

  return {
    key: "",
    children: buildChildren(doc, 0),
    composition: offsetsFor(-1),
  };
}
