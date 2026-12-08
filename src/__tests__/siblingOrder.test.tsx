import { act, render } from "@testing-library/react";
import { EditorState } from "prosemirror-state";
import { doc, img, p, strong } from "prosemirror-test-builder";
import React from "react";

import { ReactEditorView } from "../ReactEditorView.js";
import { reorderSiblings } from "../commands/reorderSiblings.js";
import { ProseMirror } from "../components/ProseMirror.js";
import { ProseMirrorDoc } from "../components/ProseMirrorDoc.js";
import { useEditorEffect } from "../hooks/useEditorEffect.js";
import { reactKeys } from "../plugins/reactKeys.js";
import { MarkViewDesc } from "../viewdesc.js";

function renderEditor(state: EditorState) {
  let view: ReactEditorView | null = null;

  function Capture() {
    useEditorEffect((v) => {
      view = v as ReactEditorView;
    });
    return null;
  }

  render(
    <ProseMirror defaultState={state}>
      <ProseMirrorDoc />
      <Capture />
    </ProseMirror>
  );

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
});
