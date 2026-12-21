/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { Node, Schema } from "prosemirror-model";
import { EditorState, Transaction } from "prosemirror-state";

import {
  reactKeys,
  reactKeysInternalKey,
  reactKeysPluginKey,
} from "../../plugins/reactKeys.js";
import {
  CompositionRange,
  mapComposition,
  nextComposition,
  validComposition,
} from "../range.js";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*" },
    image: { group: "inline", inline: true },
    text: { group: "inline" },
  },
  marks: { em: {} },
});

const p = (...content: (string | Node)[]) =>
  schema.nodes.paragraph!.create(
    null,
    content.map((child) =>
      typeof child == "string" ? schema.text(child) : child
    )
  );
const doc = (...content: Node[]) => schema.topNodeType.create(null, content);

// "hello world", with "lo w" (4-8) composed in a text node that
// holds all of it (1-12)
const start = doc(p("hello world"), p("after"));
const range: CompositionRange = {
  from: 1,
  to: 12,
  activeFrom: 4,
  activeTo: 8,
  key: "k",
};

function apply(change: (tr: Transaction) => void) {
  const state = EditorState.create({ doc: start });
  const tr = state.tr;
  change(tr);
  return { tr, mapped: mapComposition(range, tr, start, tr.doc) };
}

describe("validComposition", () => {
  it("accepts a range of text in a single parent", () => {
    expect(validComposition(start, range)).toBe(range);
  });

  it("rejects empty ranges", () => {
    expect(validComposition(start, { ...range, from: 4, to: 4 })).toBeNull();
  });

  it("rejects ranges outside of the document", () => {
    expect(validComposition(start, { ...range, to: 100 })).toBeNull();
  });

  it("rejects ranges that span multiple parents", () => {
    expect(validComposition(start, { ...range, to: 15 })).toBeNull();
  });

  it("rejects ranges that hold something other than text", () => {
    const withImage = doc(p("ab", schema.nodes.image!.create(), "cd"));
    expect(
      validComposition(withImage, {
        from: 1,
        to: 6,
        activeFrom: 1,
        activeTo: 2,
        key: null,
      })
    ).toBeNull();
  });

  it("rejects composed text that sticks out of the range", () => {
    expect(validComposition(start, { ...range, activeTo: 13 })).toBeNull();
    expect(validComposition(start, { ...range, activeFrom: 0 })).toBeNull();
  });
});

describe("mapComposition", () => {
  it("returns the same range when the document didn't change", () => {
    expect(apply(() => undefined).mapped).toBe(range);
  });

  it("moves the whole range along with changes elsewhere", () => {
    const { mapped } = apply((tr) => tr.insertText("XX", 15));
    expect(mapped).toEqual(range);
    const before = apply((tr) => tr.insert(0, p("before"))).mapped;
    expect(before).toEqual({
      from: 9,
      to: 20,
      activeFrom: 12,
      activeTo: 16,
      key: "k",
    });
  });

  it("leaves text that's inserted right next to the range out of it", () => {
    expect(apply((tr) => tr.insertText("X", 1)).mapped).toEqual({
      from: 2,
      to: 13,
      activeFrom: 5,
      activeTo: 9,
      key: "k",
    });
    expect(apply((tr) => tr.insertText("X", 12)).mapped).toEqual(range);
  });

  it("keeps the whole range when only marks change", () => {
    const { mapped } = apply((tr) =>
      tr.addMark(1, 3, schema.marks.em!.create())
    );
    expect(mapped).toEqual(range);
  });

  it("shrinks to the composed text when the text around it changes", () => {
    expect(apply((tr) => tr.insertText("X", 2)).mapped).toEqual({
      from: 5,
      to: 9,
      activeFrom: 5,
      activeTo: 9,
      key: "k",
    });
    expect(apply((tr) => tr.delete(9, 11)).mapped).toEqual({
      from: 4,
      to: 8,
      activeFrom: 4,
      activeTo: 8,
      key: "k",
    });
  });

  it("puts text that's inserted at the edges of the composed text outside of it", () => {
    expect(apply((tr) => tr.insertText("X", 4)).mapped).toEqual({
      from: 5,
      to: 9,
      activeFrom: 5,
      activeTo: 9,
      key: "k",
    });
    expect(apply((tr) => tr.insertText("X", 8)).mapped).toEqual({
      from: 4,
      to: 8,
      activeFrom: 4,
      activeTo: 8,
      key: "k",
    });
  });

  it("follows the composed text into the other half of a split block", () => {
    // (Shrunk, because the text before it was split off)
    expect(apply((tr) => tr.split(3)).mapped).toEqual({
      from: 6,
      to: 10,
      activeFrom: 6,
      activeTo: 10,
      key: "k",
    });
  });

  it("gives up when the composed text is changed", () => {
    expect(apply((tr) => tr.insertText("X", 6)).mapped).toBeNull();
    expect(apply((tr) => tr.delete(5, 6)).mapped).toBeNull();
    expect(apply((tr) => tr.delete(2, 10)).mapped).toBeNull();
  });

  it("gives up when the composed text is split", () => {
    expect(apply((tr) => tr.split(6)).mapped).toBeNull();
  });

  it("gives up when the block is deleted", () => {
    expect(apply((tr) => tr.delete(0, 13)).mapped).toBeNull();
  });
});

describe("nextComposition", () => {
  const state = EditorState.create({ doc: start });

  it("uses the range that the composition was located at", () => {
    const tr = state.tr.insertText("x", 8);
    const located = { ...range, to: 13, activeTo: 9 };
    expect(nextComposition(range, located, tr, start, tr.doc)).toBe(located);
    expect(nextComposition(range, null, tr, start, tr.doc)).toBeNull();
  });

  it("drops a located range that isn't valid", () => {
    const tr = state.tr;
    expect(
      nextComposition(null, { ...range, to: 100 }, tr, start, tr.doc)
    ).toBeNull();
  });

  it("maps the range through other transactions", () => {
    const tr = state.tr.insertText("X", 1);
    expect(nextComposition(range, undefined, tr, start, tr.doc)).toEqual({
      from: 2,
      to: 13,
      activeFrom: 5,
      activeTo: 9,
      key: "k",
    });
    expect(nextComposition(null, undefined, tr, start, tr.doc)).toBeNull();
  });

  it("drops the range when a composition's change wasn't located", () => {
    const tr = state.tr.insertText("x", 8).setMeta("composition", 1);
    expect(nextComposition(range, undefined, tr, start, tr.doc)).toBeNull();
  });
});

describe("the react keys plugin, during a composition", () => {
  function composing() {
    const initial = EditorState.create({ doc: start, plugins: [reactKeys()] });
    return initial.apply(
      initial.tr.setMeta(reactKeysPluginKey, { composition: range })
    );
  }
  const keys = (state: EditorState) => reactKeysInternalKey.getState(state)!;

  it("tracks the range, relative to the node that it's in", () => {
    const state = composing();
    expect(keys(state).composition).toBe(range);
    expect(keys(state).keyTree.children[0]!.composition).toEqual({
      from: 0,
      to: 11,
      key: "k",
    });
    expect(keys(state).keyTree.children[1]!.composition).toBeNull();
  });

  it("keeps the key of a split block with the half that's composed in", () => {
    const state = composing();
    const key = keys(state).posToKey.get(0)!;

    const splitBefore = state.apply(state.tr.split(3));
    expect(keys(splitBefore).keyToPos.get(key)).toBe(4);
    expect(keys(splitBefore).posToKey.get(0)).not.toBe(key);

    const splitAfter = state.apply(state.tr.split(10));
    expect(keys(splitAfter).keyToPos.get(key)).toBe(0);
  });

  it("clears the range when a composition's change wasn't located", () => {
    const state = composing();
    const next = state.apply(
      state.tr.insertText("x", 8).setMeta("composition", 1)
    );
    expect(keys(next).composition).toBeNull();
    expect(keys(next).keyTree.children[0]!.composition).toBeNull();
  });
});
