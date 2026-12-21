import { Node } from "prosemirror-model";
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

import {
  CompositionRange,
  followComposition,
  nextComposition,
} from "../composition/range.js";
import { ReactWidgetType, widget } from "../decorations/ReactWidgetType.js";

export function createNodeKey() {
  const key = Math.floor(Math.random() * 0xffffffffffff).toString(16);
  return key;
}

/**
 * The range of text, relative to the start of a node's content,
 * that an in-progress IME composition is protecting, along with the
 * key of the rendered text that is being held in place for it (null
 * when the browser composes in a text node of its own, and nothing
 * is rendered for the range).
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

/**
 * The part of the plugin's state that is public: the mapping between
 * the positions of the nodes in the document and their React keys.
 */
export interface ReactKeysPluginState {
  posToKey: Map<number, string>;
  keyToPos: Map<string, number>;
}

/**
 * The plugin's full state. Everything beyond the key mapping is an
 * implementation detail of how the document is rendered, and can
 * change in any release.
 */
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

/** The same plugin key, with access to the plugin's full state. */
export const reactKeysInternalKey =
  reactKeysPluginKey as unknown as PluginKey<ReactKeysInternalState>;

export type ReactKeysPluginMeta = { overrides?: Record<number, number> };

export type ReactKeysPluginMetaInternal = ReactKeysPluginMeta & {
  cursorWrapper?: Decoration | null;
  composition?: CompositionRange | null;
};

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
          composition: nextComposition(
            value.composition,
            composition,
            tr,
            oldState.doc,
            newState.doc
          ),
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
        const deco = reactKeysInternalKey.getState(state)?.cursorWrapper;

        if (!deco) return DecorationSet.empty;

        return DecorationSet.create(state.doc, [deco]);
      },
    },
  });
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
