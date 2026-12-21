/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { userEvent } from "@vitest/browser/context";
import { baseKeymap } from "prosemirror-commands";
import { keymap } from "prosemirror-keymap";
import { TextSelection } from "prosemirror-state";
import { br, doc, p, schema, strong } from "prosemirror-test-builder";
import { EditorView } from "prosemirror-view";
import React, { forwardRef, useState } from "react";
import { describe, expect, it } from "vitest";

import { beforeInputPlugin } from "../../plugins/beforeInputPlugin.js";
import { tempEditor } from "../../testing/editorViewTestHelpers.js";
import { NodeViewComponentProps } from "../nodes/NodeViewComponentProps.js";

describe("ProseMirror Mobile", () => {
  it("handles insertParagraph with mobile Enter key", async () => {
    const { view } = tempEditor({
      doc: doc(p("Hello")),
      plugins: createPlugins(),
    });

    setCursorAtEnd(view);
    view.focus();

    await userEvent.keyboard("{Enter}");
    expect(view.state.doc).toEqual(doc(p("Hello"), p()));
  });

  it("handles insertLineBreak with mobile Shift+Enter", async () => {
    const { view } = tempEditor({
      doc: doc(p("Hello")),
      plugins: createPlugins(),
    });

    setCursorAtEnd(view);
    view.focus();

    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(view.state.doc).toEqual(doc(p("Hello", br())));
  });

  // Chrome on Android ignores preventDefault() for some
  // deleteContentBackward events (https://issues.chromium.org/issues/528500162).
  // We can't trigger that with a real virtual keyboard here, so these
  // simulate it: dispatch the beforeinput event, mutate the DOM the way
  // the browser would, and then dispatch the input event.
  describe("uncancelable deleteContentBackward", () => {
    it("reverts text changes made by the browser", async () => {
      const { view } = tempEditor({ doc: doc(p("Hello world")) });
      view.focus();

      const paragraph = view.dom.querySelector("p")!;
      const text = paragraph.firstChild as Text;

      await dispatchDeleteContentBackward(view, text, 6, text, 9);
      expect(view.state.doc).toEqualNode(doc(p("Hello ld")));
      expect(paragraph.textContent).toBe("Hello ld");

      // The browser ignores preventDefault() and deletes anyway
      (paragraph.firstChild as Text).deleteData(3, 3);
      expect(paragraph.textContent).toBe("Helld");
      dispatchInput(view);

      expect(view.state.doc).toEqualNode(doc(p("Hello ld")));
      expect(paragraph.textContent).toBe("Hello ld");

      view.dispatch(view.state.tr.insertText("wor", 7));
      expect(paragraph.textContent).toBe("Hello world");
    });

    it("reverts structural changes made by the browser", async () => {
      const { view } = tempEditor({
        doc: doc(p("one ", strong("two"), " three"), p("four")),
      });
      view.focus();

      const [first, second] = view.dom.querySelectorAll("p");
      const html = () => view.dom.innerHTML;

      const twoText = first!.querySelector("strong")!.firstChild as Text;
      await dispatchDeleteContentBackward(view, twoText, 1, twoText, 3);
      expect(view.state.doc).toEqualNode(
        doc(p("one ", strong("t"), " three"), p("four"))
      );
      const expectedHtml = html();

      // The browser ignores preventDefault(), and makes a mess
      const strongEl = first!.querySelector("strong")!;
      strongEl.remove();
      first!.append(...second!.childNodes);
      second!.remove();
      first!.setAttribute("style", "color: red");
      expect(html()).not.toBe(expectedHtml);
      dispatchInput(view);

      expect(html()).toBe(expectedHtml);
      expect(first!.querySelector("strong")).toBe(strongEl);

      // React can still update the nodes that the browser removed
      view.dispatch(view.state.tr.insertText("!", 6).insertText("?", 1));
      expect(view.state.doc).toEqualNode(
        doc(p("?one ", strong("t!"), " three"), p("four"))
      );
      expect(view.dom.textContent).toBe("?one t! threefour");
    });

    it("restores the selection", async () => {
      const { view } = tempEditor({ doc: doc(p("Hello wor<a>ld")) });
      view.focus();

      const text = view.dom.querySelector("p")!.firstChild as Text;
      await dispatchDeleteContentBackward(view, text, 6, text, 9);
      expect(view.state.selection.head).toBe(7);

      text.deleteData(3, 3);
      document.getSelection()!.collapse(text, 0);
      dispatchInput(view);

      const domSelection = document.getSelection()!;
      expect(domSelection.focusNode).toBe(text);
      expect(domSelection.focusOffset).toBe(6);
    });

    it("reverts changes when another input listener runs first", async () => {
      const { view } = tempEditor({ doc: doc(p("Hello world")) });
      view.focus();

      const paragraph = view.dom.querySelector("p")!;
      const text = paragraph.firstChild as Text;
      await dispatchDeleteContentBackward(view, text, 6, text, 9);

      text.deleteData(3, 3);
      // Microtasks run after each listener, which delivers the
      // mutations to observers before the editor's own listener runs
      await Promise.resolve();
      dispatchInput(view);

      expect(paragraph.textContent).toBe("Hello ld");
    });

    it("reverts changes when an earlier input listener updates the editor", async () => {
      const { view } = tempEditor({ doc: doc(p("Hello world"), p("x")) });
      view.focus();

      const paragraph = view.dom.querySelector("p")!;
      const text = paragraph.firstChild as Text;
      await dispatchDeleteContentBackward(view, text, 6, text, 9);

      text.deleteData(3, 3);

      // Runs before the editor's input listener, and re-renders the editor
      // after the browser's mutation
      const onInput = () => {
        view.dispatch(
          view.state.tr.insertText("y", view.state.doc.content.size - 1)
        );
      };
      document.addEventListener("input", onInput, true);
      try {
        dispatchInput(view);
      } finally {
        document.removeEventListener("input", onInput, true);
      }

      expect(view.state.doc).toEqualNode(doc(p("Hello ld"), p("xy")));
      expect(paragraph.textContent).toBe("Hello ld");
      expect(view.dom.textContent).toBe("Hello ldxy");
    });

    it("reverts changes when beforeinput doesn't reach the window", async () => {
      const { view } = tempEditor({ doc: doc(p("Hello world")) });
      view.focus();

      const paragraph = view.dom.querySelector("p")!;
      const text = paragraph.firstChild as Text;

      const stop = (event: Event) => event.stopPropagation();
      document.addEventListener("beforeinput", stop);
      try {
        await dispatchDeleteContentBackward(view, text, 6, text, 9);
      } finally {
        document.removeEventListener("beforeinput", stop);
      }

      text.deleteData(3, 3);
      dispatchInput(view);

      expect(paragraph.textContent).toBe("Hello ld");
    });

    it("keeps React updates made while handling the event", async () => {
      let setCount: (count: number) => void = () => {
        throw new Error("Paragraph was not rendered");
      };

      const Paragraph = forwardRef<
        HTMLParagraphElement,
        NodeViewComponentProps
      >(function Paragraph({ children, nodeProps, ...props }, ref) {
        const [count, setCountState] = useState(0);
        setCount = setCountState;
        return (
          <p ref={ref} {...props} data-count={count}>
            {children}
          </p>
        );
      });

      const { view } = tempEditor({
        doc: doc(p("Hello world")),
        nodeViewComponents: { paragraph: Paragraph },
      });
      view.focus();

      const paragraph = view.dom.querySelector("p")!;
      const text = paragraph.firstChild as Text;

      // A listener that runs after the editor's, and re-renders a node
      // view without going through the editor state. React flushes this
      // in a microtask.
      const onBeforeInput = () => setCount(1);
      document.addEventListener("beforeinput", onBeforeInput);
      try {
        await dispatchDeleteContentBackward(view, text, 6, text, 9);
      } finally {
        document.removeEventListener("beforeinput", onBeforeInput);
      }
      expect(paragraph.getAttribute("data-count")).toBe("1");

      (paragraph.firstChild as Text).deleteData(3, 3);
      dispatchInput(view);

      expect(paragraph.textContent).toBe("Hello ld");
      expect(paragraph.getAttribute("data-count")).toBe("1");
    });

    it("leaves later changes alone when the event was canceled", async () => {
      const { view } = tempEditor({ doc: doc(p("Hello world")) });
      view.focus();

      const paragraph = view.dom.querySelector("p")!;
      const text = paragraph.firstChild as Text;
      await dispatchDeleteContentBackward(view, text, 6, text, 9);

      // No input event; the browser respected preventDefault()
      await new Promise((resolve) => setTimeout(resolve, 10));

      view.dispatch(view.state.tr.insertText("wor", 7));
      dispatchInput(view);
      expect(paragraph.textContent).toBe("Hello world");
    });
  });
});

// When the browser dispatches an event, microtasks run after the listeners
// and before the default action. Script-dispatched events don't get that
// checkpoint, so we wait for it here.
async function dispatchDeleteContentBackward(
  view: EditorView,
  startContainer: Node,
  startOffset: number,
  endContainer: Node,
  endOffset: number
) {
  const event = new InputEvent("beforeinput", {
    inputType: "deleteContentBackward",
    bubbles: true,
    cancelable: true,
    targetRanges: [
      new StaticRange({ startContainer, startOffset, endContainer, endOffset }),
    ],
  });
  view.dom.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  await Promise.resolve();
}

function dispatchInput(view: EditorView) {
  view.dom.dispatchEvent(
    new InputEvent("input", {
      inputType: "deleteContentBackward",
      bubbles: true,
    })
  );
}

function createPlugins() {
  return [
    keymap({
      "Shift-Enter": (state, dispatch) => {
        const { tr } = state;
        if (schema.nodes.hard_break) {
          tr.insert(tr.selection.from, schema.nodes.hard_break.create());
          dispatch?.(tr);
          return true;
        }

        return false;
      },
    }),
    keymap(baseKeymap),
    beforeInputPlugin(),
  ];
}

function setCursorAtEnd(view: EditorView) {
  const endPos = view.state.doc.content.size - 1;
  view.dispatch(
    view.state.tr.setSelection(
      TextSelection.near(view.state.doc.resolve(endPos))
    )
  );
}
