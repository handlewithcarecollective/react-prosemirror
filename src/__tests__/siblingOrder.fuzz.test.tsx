/* eslint-disable @typescript-eslint/no-non-null-assertion */
/**
 * Randomized tests ensuring that the view desc tree stays in sync
 * with the DOM and ProseMirror document across various changes.
 *
 * An individual run is deterministic, so you can reproduce runs by
 * passing the same FUZZ_SEED env var when running the test. Failing
 * tests print their seed value, so they can be repeated:
 *
 *   FUZZ_SEED=<seed> yarn jest siblingOrder.fuzz
 */
import { act, render } from "@testing-library/react";
import { Node } from "prosemirror-model";
import { EditorState, Plugin, PluginKey, Transaction } from "prosemirror-state";
import { schema } from "prosemirror-test-builder";
import { Decoration, DecorationSet } from "prosemirror-view";
import React, {
  StrictMode,
  Suspense,
  forwardRef,
  useEffect,
  useState,
} from "react";

import { ReactEditorView } from "../ReactEditorView.js";
import { reorderSiblingsOnTransaction } from "../commands/reorderSiblings.js";
import { ProseMirror } from "../components/ProseMirror.js";
import { ProseMirrorDoc } from "../components/ProseMirrorDoc.js";
import { MarkViewComponentProps } from "../components/marks/MarkViewComponentProps.js";
import { NodeViewComponentProps } from "../components/nodes/NodeViewComponentProps.js";
import { widget } from "../decorations/ReactWidgetType.js";
import { useEditorEffect } from "../hooks/useEditorEffect.js";
import { reactKeys, reactKeysPluginKey } from "../plugins/reactKeys.js";
import { MarkViewDesc, ViewDesc, sortViewDescs } from "../viewdesc.js";

const STEPS = 40;
const SEEDS = Number(process.env["FUZZ_SEEDS"] ?? 60);
const ONE_SEED =
  process.env["FUZZ_SEED"] === undefined
    ? null
    : Number(process.env["FUZZ_SEED"]);

// mulberry32
function createRandom(seed: number) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (p: number) => next() < p,
    int: (n: number) => Math.floor(next() * n),
    pick: <T,>(items: readonly T[]) =>
      items[Math.floor(next() * items.length)]!,
  };
}
type Random = ReturnType<typeof createRandom>;

const decoKey = new PluginKey<DecorationSet>("fuzzDecorations");

type DecoMeta = { add: Decoration[] } | { clear: true };

function decorationsPlugin() {
  return new Plugin<DecorationSet>({
    key: decoKey,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, set) {
        set = set.map(tr.mapping, tr.doc);
        const meta = tr.getMeta(decoKey) as DecoMeta | undefined;
        if (!meta) return set;
        if ("clear" in meta) return DecorationSet.empty;
        return set.add(tr.doc, meta.add.slice());
      },
    },
    props: {
      decorations: (state) => decoKey.getState(state),
    },
  });
}

const Widget = forwardRef<HTMLSpanElement>(function Widget(_props, ref) {
  return <span ref={ref}>W</span>;
});

type RerenderKind = "paragraph" | "blockquote" | "image" | "em";
const rerenderers = new Map<RerenderKind, Set<() => void>>();

function useLoneRerender(kind: RerenderKind) {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const rerender = () => setVersion((v) => v + 1);
    let set = rerenderers.get(kind);
    if (!set) rerenderers.set(kind, (set = new Set()));
    set.add(rerender);
    return () => {
      set!.delete(rerender);
    };
  }, [kind]);
  return version;
}

const Paragraph = forwardRef<HTMLParagraphElement, NodeViewComponentProps>(
  function Paragraph({ nodeProps: _nodeProps, children, ...props }, ref) {
    const version = useLoneRerender("paragraph");
    return (
      <p key={version} ref={ref} {...props}>
        {children}
      </p>
    );
  }
);

const Blockquote = forwardRef<HTMLQuoteElement, NodeViewComponentProps>(
  function Blockquote({ nodeProps: _nodeProps, children, ...props }, ref) {
    const version = useLoneRerender("blockquote");
    return (
      <blockquote key={version} ref={ref} {...props}>
        {children}
      </blockquote>
    );
  }
);

const Image = forwardRef<HTMLImageElement, NodeViewComponentProps>(
  function Image({ nodeProps, children: _children, ...props }, ref) {
    const version = useLoneRerender("image");
    return (
      <img
        key={version}
        ref={ref}
        src={nodeProps.node.attrs["src"]}
        {...props}
      />
    );
  }
);

const Em = forwardRef<HTMLElement, MarkViewComponentProps>(function Em(
  { markProps: _markProps, children, ...props },
  ref
) {
  useLoneRerender("em");
  return (
    <em ref={ref} {...props}>
      {children}
    </em>
  );
});

function constructorNodeViewsPlugin() {
  return new Plugin({
    props: {
      nodeViews: {
        blockquote() {
          const dom = document.createElement("blockquote");
          const contentDOM = document.createElement("div");
          dom.appendChild(contentDOM);
          return { dom, contentDOM };
        },
      },
    },
  });
}

let setSuspended: (promise: Promise<void> | null) => void = () => undefined;
function Suspender() {
  const [promise, setPromise] = useState<Promise<void> | null>(null);
  setSuspended = setPromise;
  if (promise) throw promise;
  return null;
}

function randomDoc(random: Random) {
  const markTypes = [
    schema.marks.strong!,
    schema.marks.em!,
    schema.marks.code!,
  ];

  function inlineContent() {
    const content: Node[] = [];
    const count = random.int(6);
    for (let i = 0; i < count; i++) {
      const marks = markTypes
        .filter(() => random.chance(0.3))
        .map((type) => type.create());
      if (random.chance(0.3)) {
        content.push(
          schema.nodes.image!.create(
            { src: `${random.int(1000)}.png` },
            null,
            marks.filter((mark) => mark.type !== schema.marks.code)
          )
        );
      } else if (random.chance(0.1)) {
        content.push(schema.nodes.hard_break!.create());
      } else {
        content.push(schema.text(`t${random.int(100)} `, marks));
      }
    }
    return content;
  }

  // A run of images that all share one mark. Text inside a mark is
  // keyed by its offset, so it remounts when its siblings are reordered,
  // which sorts the mark's children as a side effect. Images keep their
  // keys and don't rerender, so only the mark itself can put them back in
  // order.
  function markedImages() {
    const mark = random.pick([schema.marks.strong!, schema.marks.em!]).create();
    const count = 2 + random.int(3);
    const content: Node[] = [];
    for (let i = 0; i < count; i++) {
      content.push(
        schema.nodes.image!.create({ src: `${random.int(1000)}.png` }, null, [
          mark,
        ])
      );
    }
    return content;
  }

  function block(depth: number): Node {
    if (random.chance(0.15)) {
      return schema.nodes.paragraph!.create(null, markedImages());
    }
    if (depth < 2 && random.chance(0.2)) {
      const children: Node[] = [];
      const count = 1 + random.int(4);
      for (let i = 0; i < count; i++) children.push(block(depth + 1));
      return schema.nodes.blockquote!.create(null, children);
    }
    return schema.nodes.paragraph!.create(null, inlineContent());
  }

  const blocks: Node[] = [];
  const count = 2 + random.int(6);
  for (let i = 0; i < count; i++) blocks.push(block(0));
  return schema.nodes.doc!.create(null, blocks);
}

/**
 * Returns a description of the first place where the view desc tree
 * disagrees with the DOM or the document, or null if it doesn't.
 */
function findMismatch(view: ReactEditorView): string | null {
  function nodeDescs(desc: ViewDesc, out: ViewDesc[] = []) {
    for (const child of desc.children) {
      if (child.node) out.push(child);
      else if (child instanceof MarkViewDesc) nodeDescs(child, out);
    }
    return out;
  }

  function check(desc: ViewDesc, path: string): string | null {
    const children = desc.children;
    if (new Set(children).size !== children.length) {
      return `${path}: a child appears twice`;
    }
    for (let i = 0; i < children.length; i++) {
      const child = children[i]!;
      if (child.parent !== desc) return `${path}[${i}]: wrong parent`;
      if (!child.dom.isConnected) return `${path}[${i}]: DOM is detached`;
      const next = children[i + 1];
      if (!next) continue;
      if (sortViewDescs(child, next) > 0) {
        return `${path}[${i}]: out of position order with the next child`;
      }
      if (!(child.dom.compareDocumentPosition(next.dom) & 4)) {
        return `${path}[${i}]: out of DOM order with the next child`;
      }
    }

    const node = desc.node;
    if (node && !node.isText && !node.isLeaf) {
      const start = desc.posAtStart;
      let pos = start;
      const descs = nodeDescs(desc);
      for (let i = 0; i < descs.length; i++) {
        const child = descs[i]!;
        if (child.posBefore !== pos) {
          return `${path}: node child ${i} is at ${child.posBefore}, expected ${pos}`;
        }
        const actual = view.state.doc.nodeAt(pos);
        if (!actual) return `${path}: no node at ${pos} for node child ${i}`;
        if (child.node!.isText ? !actual.isText : !child.node!.eq(actual)) {
          return `${path}: node child ${i} doesn't match the node at ${pos}`;
        }
        pos += child.node!.nodeSize;
      }
      if (pos !== start + node.content.size) {
        return `${path}: node children cover ${pos - start} of ${
          node.content.size
        }`;
      }
    }

    for (let i = 0; i < children.length; i++) {
      const mismatch = check(children[i]!, `${path}/${i}`);
      if (mismatch) return mismatch;
    }
    return null;
  }

  return check(view.docView, "doc");
}

function runSeed(seed: number, strict: boolean): string | null {
  const random = createRandom(seed);
  const useConstructorViews = seed % 2 === 1;
  rerenderers.clear();

  let view: ReactEditorView | null = null;
  function Capture() {
    useEditorEffect((v) => {
      view = v as ReactEditorView;
    });
    return null;
  }

  const editor = (
    <Suspense fallback={<i>suspended</i>}>
      <ProseMirror
        defaultState={EditorState.create({
          doc: randomDoc(random),
          plugins: [
            reactKeys(),
            decorationsPlugin(),
            ...(useConstructorViews ? [constructorNodeViewsPlugin()] : []),
          ],
        })}
        nodeViewComponents={{
          paragraph: Paragraph,
          image: Image,
          ...(useConstructorViews ? {} : { blockquote: Blockquote }),
        }}
        markViewComponents={{ em: Em }}
      >
        <ProseMirrorDoc />
        <Capture />
        <Suspender />
      </ProseMirror>
    </Suspense>
  );
  const { unmount } = render(
    strict ? <StrictMode>{editor}</StrictMode> : editor
  );
  const getView = () => view!;

  function reorder(tr: Transaction) {
    const parents: Array<{ start: number; count: number }> = [];
    const doc = getView().state.doc;
    if (doc.childCount >= 2) parents.push({ start: 0, count: doc.childCount });
    doc.descendants((node, pos) => {
      if (!node.isLeaf && node.childCount >= 2) {
        parents.push({ start: pos + 1, count: node.childCount });
      }
    });
    if (!parents.length) return false;
    const { start, count } = random.pick(parents);
    const order = Array.from({ length: count }, (_, i) => i);
    for (let i = count - 1; i > 0; i--) {
      const j = random.int(i + 1);
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
    return reorderSiblingsOnTransaction(
      start,
      order,
      tr,
      getView().state,
      () => undefined
    );
  }

  let widgetId = 0;
  function changeDecorations(tr: Transaction) {
    if (random.chance(0.15)) {
      tr.setMeta(decoKey, { clear: true } satisfies DecoMeta);
      return;
    }
    const size = tr.doc.content.size;
    const add: Decoration[] = [];
    if (random.chance(0.6)) {
      add.push(
        widget(random.int(size + 1), Widget, {
          key: `widget-${widgetId++}`,
          side: random.chance(0.5) ? -1 : 1,
        })
      );
    }
    tr.doc.descendants((node, pos) => {
      if (!node.isText && random.chance(0.15)) {
        add.push(
          Decoration.node(pos, pos + node.nodeSize, {
            class: `deco-${random.int(5)}`,
          })
        );
      }
    });
    if (random.chance(0.3)) {
      const a = random.int(size);
      const b = random.int(size);
      if (a !== b) {
        add.push(
          Decoration.inline(Math.min(a, b), Math.max(a, b), { class: "deco" })
        );
      }
    }
    tr.setMeta(decoKey, { add } satisfies DecoMeta);
  }

  function rerenderOneAlone() {
    const kind = random.pick<RerenderKind>([
      "paragraph",
      "blockquote",
      "image",
      "em",
    ]);
    const candidates = Array.from(rerenderers.get(kind) ?? []);
    if (candidates.length) random.pick(candidates)();
  }

  function textblockPos(tr: Transaction) {
    const $pos = tr.doc.resolve(random.int(tr.doc.content.size + 1));
    return $pos.parent.isTextblock ? $pos.pos : null;
  }

  function dispatch(build: (tr: Transaction) => boolean) {
    act(() => {
      const tr = getView().state.tr;
      if (build(tr)) getView().dispatch(tr);
    });
  }

  const operations: Record<string, () => void> = {
    insertText: () =>
      dispatch((tr) => {
        const pos = textblockPos(tr);
        if (pos === null) return false;
        tr.insertText(`x${random.int(9)}`, pos);
        return true;
      }),
    delete: () =>
      dispatch((tr) => {
        const from = random.int(tr.doc.content.size + 1);
        const to = Math.min(tr.doc.content.size, from + random.int(6));
        try {
          tr.delete(from, to);
          return true;
        } catch {
          return false;
        }
      }),
    split: () =>
      dispatch((tr) => {
        const pos = textblockPos(tr);
        if (pos === null) return false;
        try {
          tr.split(pos);
          return true;
        } catch {
          return false;
        }
      }),
    toggleMark: () =>
      dispatch((tr) => {
        const from = random.int(tr.doc.content.size + 1);
        const to = Math.min(tr.doc.content.size, from + random.int(10));
        const type = random.pick([schema.marks.strong!, schema.marks.em!]);
        if (random.chance(0.5)) tr.addMark(from, to, type.create());
        else tr.removeMark(from, to, type);
        return true;
      }),
    insertImage: () =>
      dispatch((tr) => {
        const pos = textblockPos(tr);
        if (pos === null) return false;
        tr.insert(
          pos,
          schema.nodes.image!.create({ src: `${random.int(1000)}.png` })
        );
        return true;
      }),
    reorder: () => dispatch((tr) => reorder(tr)),
    reorderAndDecorate: () =>
      dispatch((tr) => {
        const reordered = reorder(tr);
        changeDecorations(tr);
        return reordered || tr.getMeta(decoKey) !== undefined;
      }),
    decorate: () =>
      dispatch((tr) => {
        changeDecorations(tr);
        return true;
      }),
    rerenderAlone: () =>
      act(() => {
        rerenderOneAlone();
        if (random.chance(0.5)) rerenderOneAlone();
      }),
    reorderWhileRerenderingAlone: () =>
      act(() => {
        const tr = getView().state.tr;
        const reordered = reorder(tr);
        if (random.chance(0.5)) changeDecorations(tr);
        if (reordered || tr.getMeta(decoKey)) getView().dispatch(tr);
        rerenderOneAlone();
        rerenderOneAlone();
      }),
    suspend: () => {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => (resolve = r));
      act(() => setSuspended(promise));
      if (random.chance(0.5)) dispatch((tr) => reorder(tr));
      act(() => {
        resolve();
        setSuspended(null);
      });
    },
    freeze: () => {
      const textblocks: number[] = [];
      getView().state.doc.descendants((node, pos) => {
        if (node.isTextblock) textblocks.push(pos);
      });
      if (!textblocks.length) return;
      dispatch((tr) => {
        tr.setMeta(reactKeysPluginKey, { freezeFrom: random.pick(textblocks) });
        return true;
      });
      if (random.chance(0.5)) dispatch((tr) => reorder(tr));
      else act(() => rerenderOneAlone());
      dispatch((tr) => {
        tr.setMeta(reactKeysPluginKey, { freezeFrom: null });
        return true;
      });
    },
  };
  // Reorders are where view descs are most likely to fall out of order,
  // so weight them more heavily (i.e. run twice as many of them).
  const weighted = Object.keys(operations).flatMap((name) =>
    name.startsWith("reorder") ? [name, name] : [name]
  );

  try {
    const mismatch = findMismatch(getView());
    if (mismatch) return `after mounting: ${mismatch}`;

    for (let step = 0; step < STEPS; step++) {
      const name = random.pick(weighted);
      const docBefore = getView().state.doc.toString();
      try {
        operations[name]!();
      } catch (e) {
        return `step ${step} (${name}) threw: ${
          (e as Error).stack
        }\n  doc before: ${docBefore}`;
      }
      const mismatch = findMismatch(getView());
      if (mismatch) {
        return `step ${step} (${name}): ${mismatch}\n  doc before: ${docBefore}\n  doc after:  ${
          getView().state.doc
        }`;
      }
    }
    return null;
  } finally {
    unmount();
  }
}

describe("view desc order fuzzing", () => {
  beforeEach(() => {
    // Widgets without keys warn, and node views that rerender alone can
    // trip React's development warnings; neither matters here.
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const seeds =
    ONE_SEED === null ? Array.from({ length: SEEDS }, (_, i) => i) : [ONE_SEED];

  for (const strict of [false, true]) {
    it(`keeps view descs in DOM order${
      strict ? " in Strict Mode" : ""
    }`, () => {
      const failures: string[] = [];
      for (const seed of seeds) {
        const failure = runSeed(seed, strict);
        if (failure) failures.push(`seed ${seed}: ${failure}`);
      }
      expect(failures).toEqual([]);
    }, 60_000);
  }
});
