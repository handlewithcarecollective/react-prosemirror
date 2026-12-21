import { Node } from "prosemirror-model";
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

import { ReactWidgetType, widget } from "../decorations/ReactWidgetType.js";

export function createNodeKey() {
  const key = Math.floor(Math.random() * 0xffffffffffff).toString(16);
  return key;
}

export interface KeyNode {
  key: string;
  children: readonly KeyNode[];
  frozen: boolean;
}

export interface ReactKeysPluginState {
  posToKey: Map<number, string>;
  keyToPos: Map<string, number>;
}

export interface ReactKeysInternalState extends ReactKeysPluginState {
  keyTree: KeyNode;
  cursorWrapper: Decoration | null;
  freezeFrom: number | null;
}

export const reactKeysPluginKey = new PluginKey<ReactKeysInternalState>(
  "@handlewithcare/react-prosemirror/reactKeys"
);

export type ReactKeysPluginMeta = { overrides?: Record<number, number> };

export type ReactKeysPluginMetaInternal = ReactKeysPluginMeta & {
  cursorWrapper?: Decoration | null;
  freezeFrom?: number | null;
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
          keyTree: { key: "", children: [], frozen: false },
          cursorWrapper: null,
          freezeFrom: null,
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
          next.freezeFrom,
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

        const freezeFrom =
          meta && "freezeFrom" in meta ? meta.freezeFrom : undefined;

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
          freezeFrom:
            freezeFrom === undefined
              ? value.freezeFrom !== null
                ? tr.mapping.map(value.freezeFrom, -1)
                : null
              : freezeFrom,
        };

        if (
          value.freezeFrom !== null &&
          next.freezeFrom !== null &&
          tr.getMeta("composition") == null
        ) {
          const oldBlock = oldState.doc.nodeAt(value.freezeFrom);
          const newBlock = newState.doc.nodeAt(next.freezeFrom);
          if (newBlock && !oldBlock?.eq(newBlock)) {
            next.freezeFrom = null;
            next.cursorWrapper = null;
          }
        }

        if (!tr.docChanged) {
          return {
            ...value,
            keyTree:
              value.freezeFrom === next.freezeFrom
                ? value.keyTree
                : buildKeyTree(
                    newState.doc,
                    value.posToKey,
                    next.freezeFrom,
                    next.keyTree
                  ),
            cursorWrapper: next.cursorWrapper,
            freezeFrom: next.freezeFrom,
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
          next.freezeFrom,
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

function buildKeyTree(
  doc: Node,
  posToKey: Map<number, string>,
  freezeFrom: number | null,
  oldTree: KeyNode
): KeyNode {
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
    const frozen = pos === freezeFrom;
    const old = oldByKey.get(key);

    if (
      old &&
      old.children.length === children.length &&
      old.children.every((c, i) => c === children[i]) &&
      frozen === old.frozen
    ) {
      return old;
    }

    return { key, children, frozen };
  }

  return { key: "", children: buildChildren(doc, 0), frozen: false };
}
