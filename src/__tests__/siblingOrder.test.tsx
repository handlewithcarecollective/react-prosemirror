import { act, render } from "@testing-library/react";
import { EditorState } from "prosemirror-state";
import { doc, img, p, strong } from "prosemirror-test-builder";
import React, {
  ComponentType,
  StrictMode,
  forwardRef,
  useEffect,
  useState,
} from "react";

import { ReactEditorView } from "../ReactEditorView.js";
import { reorderSiblings } from "../commands/reorderSiblings.js";
import { ProseMirror } from "../components/ProseMirror.js";
import { ProseMirrorDoc } from "../components/ProseMirrorDoc.js";
import { NodeViewComponentProps } from "../components/nodes/NodeViewComponentProps.js";
import { useEditorEffect } from "../hooks/useEditorEffect.js";
import { reactKeys } from "../plugins/reactKeys.js";
import { MarkViewDesc } from "../viewdesc.js";

function renderEditor(
  state: EditorState,
  {
    strict = false,
    nodeViewComponents,
  }: {
    strict?: boolean;
    nodeViewComponents?: Record<string, ComponentType<NodeViewComponentProps>>;
  } = {}
) {
  let view: ReactEditorView | null = null;

  function Capture() {
    useEditorEffect((v) => {
      view = v as ReactEditorView;
    });
    return null;
  }

  const editor = (
    <ProseMirror
      defaultState={state}
      nodeViewComponents={nodeViewComponents ?? {}}
    >
      <ProseMirrorDoc />
      <Capture />
    </ProseMirror>
  );
  render(strict ? <StrictMode>{editor}</StrictMode> : editor);

  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  return view!;
}

function childTexts(view: ReactEditorView) {
  return view.docView.children.map((child) => child.node?.textContent);
}

describe("sibling view descs", () => {
  it("are in document order after mounting many siblings", () => {
    const texts = Array.from({ length: 500 }, (_, i) => `paragraph ${i}`);
    const view = renderEditor(
      EditorState.create({
        doc: doc(...texts.map((text) => p(text))),
        plugins: [reactKeys()],
      })
    );

    expect(childTexts(view)).toEqual(texts);
  });

  it("are in document order after siblings are reordered without rerendering", () => {
    const view = renderEditor(
      EditorState.create({
        doc: doc(p("one"), p("two"), p("three"), p("four"), p("five")),
        plugins: [reactKeys()],
      })
    );

    act(() => {
      reorderSiblings(0, [4, 2, 0, 3, 1])(view.state, view.dispatch);
    });

    expect(view.state.doc.textContent).toBe("fivethreeonefourtwo");
    expect(childTexts(view)).toEqual(["five", "three", "one", "four", "two"]);
  });

  it("are in document order after a mark's children are reordered without rerendering", () => {
    const view = renderEditor(
      EditorState.create({
        doc: doc(
          p(
            strong(
              img({ src: "a.png" }),
              img({ src: "b.png" }),
              img({ src: "c.png" })
            )
          )
        ),
        plugins: [reactKeys()],
      })
    );

    act(() => {
      reorderSiblings(1, [2, 0, 1])(view.state, view.dispatch);
    });

    const docOrder: string[] = [];
    view.state.doc.firstChild?.forEach((child) =>
      docOrder.push(child.attrs["src"])
    );
    expect(docOrder).toEqual(["c.png", "a.png", "b.png"]);

    const markDesc = view.docView.children[0]?.children[0];
    expect(markDesc).toBeInstanceOf(MarkViewDesc);
    expect((markDesc as MarkViewDesc).mark.type.name).toBe("strong");
    expect(markDesc?.children.map((child) => child.node?.attrs["src"])).toEqual(
      docOrder
    );
  });

  it("are in document order in strict mode, after mounting and an edit", () => {
    const texts = Array.from({ length: 200 }, (_, i) => `paragraph ${i}`);
    const view = renderEditor(
      EditorState.create({
        doc: doc(...texts.map((text) => p(text))),
        plugins: [reactKeys()],
      }),
      { strict: true }
    );

    expect(childTexts(view)).toEqual(texts);

    // Type into a paragraph in the middle.
    const pos = view.state.doc.resolve(1).posAtIndex(100, 0) + 1;
    act(() => {
      view.dispatch(view.state.tr.insertText("!", pos));
    });

    texts[100] = `!${texts[100]}`;
    expect(childTexts(view)).toEqual(texts);
  });

  it("are in document order after one node rerenders on its own", () => {
    // Each paragraph can rerender alone, without the doc rerendering,
    // and draws a new <p> when it does, so its view desc is destroyed
    // and created again.
    const rerenders = new Map<string, () => void>();
    const Paragraph = forwardRef<HTMLParagraphElement, NodeViewComponentProps>(
      function Paragraph({ nodeProps, children, ...props }, ref) {
        const [version, setVersion] = useState(0);
        const text = nodeProps.node.textContent;
        useEffect(() => {
          rerenders.set(text, () => setVersion((v) => v + 1));
        }, [text]);
        return (
          <p key={version} ref={ref} {...props}>
            {children}
          </p>
        );
      }
    );

    const texts = ["one", "two", "three", "four", "five"];
    const view = renderEditor(
      EditorState.create({
        doc: doc(...texts.map((text) => p(text))),
        plugins: [reactKeys()],
      }),
      { strict: true, nodeViewComponents: { paragraph: Paragraph } }
    );
    const before = view.docView.children[2];

    act(() => {
      rerenders.get("three")?.();
    });

    // The desc was replaced, and the new one is back in its place.
    expect(view.docView.children[2]).not.toBe(before);
    expect(childTexts(view)).toEqual(texts);
  });
});
