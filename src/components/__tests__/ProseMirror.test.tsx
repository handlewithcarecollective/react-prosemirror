/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { act, render, screen } from "@testing-library/react";
import { userEvent } from "@vitest/browser/context";
import { Schema } from "prosemirror-model";
import { EditorState, Plugin } from "prosemirror-state";
import {
  doc,
  em,
  hr,
  li,
  p,
  schema,
  strong,
  ul,
} from "prosemirror-test-builder";
import { EditorView } from "prosemirror-view";
import React, {
  Suspense,
  forwardRef,
  startTransition,
  useEffect,
  useReducer,
  useState,
} from "react";
import { describe, expect, it } from "vitest";

import { useEditorEffect } from "../../hooks/useEditorEffect.js";
import { useEditorStateSelector } from "../../hooks/useEditorStateSelector.js";
import { useStopEvent } from "../../hooks/useStopEvent.js";
import { reactKeys } from "../../plugins/reactKeys.js";
import { tempEditor } from "../../testing/editorViewTestHelpers.js";
import { ProseMirror } from "../ProseMirror.js";
import { ProseMirrorDoc } from "../ProseMirrorDoc.js";
import { NodeViewComponentProps } from "../nodes/NodeViewComponentProps.js";

describe("ProseMirror", () => {
  it("renders a contenteditable", async () => {
    const schema = new Schema({
      nodes: {
        text: {},
        doc: { content: "text*" },
      },
    });
    const editorState = EditorState.create({ schema, plugins: [reactKeys()] });

    function TestEditor() {
      return (
        <ProseMirror defaultState={editorState}>
          <ProseMirrorDoc data-testid="editor" />
        </ProseMirror>
      );
    }
    render(<TestEditor />);

    const editor = screen.getByTestId("editor");
    editor.focus();
    await userEvent.keyboard("H");
    await userEvent.keyboard("e");
    await userEvent.keyboard("l");
    await userEvent.keyboard("l");
    await userEvent.keyboard("o");
    await userEvent.keyboard(",");
    await userEvent.keyboard(" ");
    await userEvent.keyboard("w");
    await userEvent.keyboard("o");
    await userEvent.keyboard("r");
    await userEvent.keyboard("l");
    await userEvent.keyboard("d");
    await userEvent.keyboard("!");

    expect(editor.textContent).toBe("Hello, world!");
  });

  it("supports lifted editor state", async () => {
    const schema = new Schema({
      nodes: {
        text: {},
        doc: { content: "text*" },
      },
    });
    let outerEditorState = EditorState.create({
      schema,
      plugins: [reactKeys()],
    });
    function TestEditor() {
      const [editorState, setEditorState] = useState(outerEditorState);

      useEffect(() => {
        outerEditorState = editorState;
      }, [editorState]);

      return (
        <ProseMirror
          state={editorState}
          dispatchTransaction={(tr) => setEditorState(editorState.apply(tr))}
        >
          <ProseMirrorDoc data-testid="editor" />
        </ProseMirror>
      );
    }
    render(<TestEditor />);

    const editor = screen.getByTestId("editor");
    editor.focus();
    await userEvent.keyboard("H");
    await userEvent.keyboard("e");
    await userEvent.keyboard("l");
    await userEvent.keyboard("l");
    await userEvent.keyboard("o");
    await userEvent.keyboard(",");
    await userEvent.keyboard(" ");
    await userEvent.keyboard("w");
    await userEvent.keyboard("o");
    await userEvent.keyboard("r");
    await userEvent.keyboard("l");
    await userEvent.keyboard("d");
    await userEvent.keyboard("!");

    expect(outerEditorState.doc.textContent).toBe("Hello, world!");
  });

  it("supports React NodeViews", async () => {
    const schema = new Schema({
      nodes: {
        text: {},
        paragraph: {
          content: "text*",
          toDOM() {
            return ["p", 0];
          },
        },
        doc: { content: "paragraph+" },
      },
    });
    const editorState = EditorState.create({ schema, plugins: [reactKeys()] });

    const Paragraph = forwardRef<HTMLDivElement | null, NodeViewComponentProps>(
      function Paragraph({ children }, ref) {
        return (
          <p ref={ref} data-testid="paragraph">
            {children}
          </p>
        );
      }
    );

    const reactNodeViews = {
      paragraph: Paragraph,
    };

    function TestEditor() {
      return (
        <ProseMirror
          defaultState={editorState}
          nodeViewComponents={reactNodeViews}
        >
          <ProseMirrorDoc data-testid="editor" />
        </ProseMirror>
      );
    }
    render(<TestEditor />);

    const editor = screen.getByTestId("editor");

    editor.focus();
    await userEvent.keyboard("H");
    await userEvent.keyboard("e");
    await userEvent.keyboard("l");
    await userEvent.keyboard("l");
    await userEvent.keyboard("o");
    await userEvent.keyboard(",");
    await userEvent.keyboard(" ");
    await userEvent.keyboard("w");
    await userEvent.keyboard("o");
    await userEvent.keyboard("r");
    await userEvent.keyboard("l");
    await userEvent.keyboard("d");
    await userEvent.keyboard("!");

    expect(editor.textContent).toBe("Hello, world!");
    // Ensure that ProseMirror really rendered our Paragraph
    // component, not just any old <p> tag
    expect(screen.getAllByTestId("paragraph").length).toBeGreaterThanOrEqual(1);
  });

  it("reflects the current state in .props", async () => {
    const { view } = tempEditor({
      doc: doc(p()),
    });

    expect(view.state).toBe(view.props.state);
  });

  it("calls handleScrollToSelection when appropriate", async () => {
    let scrolled = 0;

    const { view } = tempEditor({
      doc: doc(p()),
      handleScrollToSelection: () => {
        scrolled++;
        return false;
      },
    });

    view.focus();

    view.dispatch(view.state.tr.scrollIntoView());

    expect(scrolled).toBe(1);
  });

  it("can be queried for the DOM position at a doc position", async () => {
    const { view } = tempEditor({ doc: doc(ul(li(p(strong("foo"))))) });

    const inText = view.domAtPos(4);
    expect(inText.offset).toBe(1);
    expect(inText.node.nodeValue).toBe("foo");
    const beforeLI = view.domAtPos(1);
    expect(beforeLI.offset).toBe(0);
    expect(beforeLI.node.nodeName).toBe("UL");
    const afterP = view.domAtPos(7);
    expect(afterP.offset).toBe(1);
    expect(afterP.node.nodeName).toBe("LI");
  });

  it("can bias DOM position queries to enter nodes", async () => {
    const { view } = tempEditor({
      doc: doc(p(em(strong("a"), "b"), "c")),
    });

    function get(pos: number, bias: number) {
      const r = view.domAtPos(pos, bias);
      return (
        (r.node.nodeType == 1 ? r.node.nodeName : r.node.nodeValue) +
        "@" +
        r.offset
      );
    }

    expect(get(1, 0)).toBe("P@0");
    expect(get(1, -1)).toBe("P@0");
    expect(get(1, 1)).toBe("a@0");
    expect(get(2, -1)).toBe("a@1");
    expect(get(2, 0)).toBe("EM@1");
    expect(get(2, 1)).toBe("b@0");
    expect(get(3, -1)).toBe("b@1");
    expect(get(3, 0)).toBe("P@1");
    expect(get(3, 1)).toBe("c@0");
    expect(get(4, -1)).toBe("c@1");
    expect(get(4, 0)).toBe("P@2");
    expect(get(4, 1)).toBe("P@2");
  });

  it("can be queried for a node's DOM representation", async () => {
    const { view } = tempEditor({
      doc: doc(p("foo"), hr()),
    });

    expect(view.nodeDOM(0)!.nodeName).toBe("P");
    expect(view.nodeDOM(5)!.nodeName).toBe("HR");
    expect(view.nodeDOM(3)).toBeNull();
  });

  it("can map DOM positions to doc positions", async () => {
    const { view } = tempEditor({
      doc: doc(p("foo"), hr()),
    });

    expect(view.posAtDOM(view.dom.firstChild!.firstChild!, 2)).toBe(3);
    expect(view.posAtDOM(view.dom, 1)).toBe(5);
    expect(view.posAtDOM(view.dom, 2)).toBe(6);
    expect(view.posAtDOM(view.dom.lastChild!, 0, -1)).toBe(5);
    expect(view.posAtDOM(view.dom.lastChild!, 0, 1)).toBe(6);
  });

  it("binds this to itself in dispatchTransaction prop", async () => {
    let thisBinding: any;

    const { view } = tempEditor({
      doc: doc(p("foo"), hr()),
      dispatchTransaction() {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        thisBinding = this;
      },
    });

    view.dispatch(view.state.tr.insertText("x"));
    expect(view).toBe(thisBinding);
  });

  it("supports focusing interactive controls", async () => {
    tempEditor({
      doc: doc(hr()),
      nodeViewComponents: {
        horizontal_rule: forwardRef<HTMLButtonElement, NodeViewComponentProps>(
          function Button({ nodeProps, ...props }, ref) {
            useStopEvent(() => {
              return true;
            });
            return (
              <button {...props} id="button" ref={ref} type="button">
                Click me
              </button>
            );
          }
        ),
      },
    });

    const button = screen.getByText("Click me");
    await userEvent.click(button);
    expect(document.activeElement === button).toBeTruthy();
  });

  it("cleans up event listeners on reconfigure", async () => {
    let firstFocusHandlerCalled = 0;
    let secondFocusHandlerCalled = 0;

    const viewPlugin = () =>
      new Plugin({
        props: {
          nodeViews: {
            horizontal_rule() {
              const dom = document.createElement("hr");
              return {
                dom,
              };
            },
          },
        },
      });

    const startDoc = doc(p("first"));
    const firstState = EditorState.create({
      doc: startDoc,
      schema,
      plugins: [viewPlugin(), reactKeys()],
    });

    let firstView: EditorView | null = null;
    let secondView: EditorView | null = null as EditorView | null;

    function Test() {
      useEditorEffect((v) => {
        if (firstView === null) {
          firstView = v;
        } else {
          secondView = v;
        }
      });

      return null;
    }

    const { rerender } = render(
      <ProseMirror
        state={firstState}
        handleDOMEvents={{
          focus: () => {
            firstFocusHandlerCalled++;
          },
        }}
      >
        <Test></Test>
        <ProseMirrorDoc />
      </ProseMirror>
    );

    const secondState = EditorState.create({
      doc: doc(p("second")),
      schema,
      plugins: [viewPlugin(), reactKeys()],
    });

    rerender(
      <ProseMirror
        state={secondState}
        handleDOMEvents={{
          focus: () => {
            secondFocusHandlerCalled++;
          },
        }}
      >
        <Test></Test>
        <ProseMirrorDoc />
      </ProseMirror>
    );

    secondView!.dom.focus();
    expect(firstFocusHandlerCalled).toBe(0);
    expect(secondFocusHandlerCalled).toBe(1);
  });

  // React is allowed to start rendering an update and then abandon it without
  // committing (an interrupted or suspended transition, for example). Nothing
  // observable outside of render may change until the update commits: the
  // EditorView, node positions, and selector values all have to keep
  // describing the document that is actually in the DOM.
  describe("when a render is abandoned before it commits", () => {
    function setup() {
      const initialState = EditorState.create({
        doc: doc(p("one"), p("two")),
        schema,
        plugins: [reactKeys()],
      });

      const never = new Promise<never>(() => {
        // Never resolves, so a render that waits on it never commits.
      });

      const harness = {
        initialState,
        view: null as EditorView | null,
        getPosByText: new Map<string, () => number>(),
        suspend: false,
        setEditorState: null as unknown as (state: EditorState) => void,
        setEditable: null as unknown as (editable: boolean) => void,
        rerenderSelected: null as unknown as () => void,
        /**
         * Start rendering an update in a transition. The update suspends
         * after the whole editor has rendered, so React throws the render
         * away and keeps showing the previous commit.
         */
        async abandon(update: () => void) {
          harness.suspend = true;
          await act(async () => {
            startTransition(update);
          });
        },
      };

      const Paragraph = forwardRef<
        HTMLParagraphElement | null,
        NodeViewComponentProps
      >(function Paragraph({ children, nodeProps, ...props }, ref) {
        harness.getPosByText.set(nodeProps.node.textContent, nodeProps.getPos);
        return (
          <p ref={ref} {...props}>
            {children}
          </p>
        );
      });

      function CaptureView() {
        useEditorEffect((view) => {
          harness.view = view;
        });
        return null;
      }

      function Selected() {
        const text = useEditorStateSelector((state) => state.doc.textContent);
        const [, rerender] = useReducer((x: number) => x + 1, 0);
        harness.rerenderSelected = rerender;
        return <span data-testid="selected">{text}</span>;
      }

      // Rendered last, so that everything else in the editor has already
      // rendered with the new props by the time the render is abandoned.
      function Suspender() {
        if (harness.suspend) throw never;
        return null;
      }

      const nodeViewComponents = { paragraph: Paragraph };

      function TestEditor() {
        const [editorState, setEditorState] = useState(initialState);
        const [editable, setEditable] = useState(true);
        harness.setEditorState = setEditorState;
        harness.setEditable = setEditable;

        return (
          <Suspense fallback={null}>
            <ProseMirror
              state={editorState}
              editable={() => editable}
              nodeViewComponents={nodeViewComponents}
            >
              <CaptureView />
              <ProseMirrorDoc data-testid="editor" />
              <Selected />
              <Suspender />
            </ProseMirror>
          </Suspense>
        );
      }

      render(<TestEditor />);

      return harness;
    }

    it("keeps getPos in sync with the committed document", async () => {
      const harness = setup();
      const getPos = harness.getPosByText.get("two")!;
      expect(getPos()).toBe(5);

      await harness.abandon(() => {
        harness.setEditorState(
          harness.initialState.apply(harness.initialState.tr.insertText("!", 1))
        );
      });

      // The insertion never made it to the DOM...
      expect(screen.getByTestId("editor").textContent).toBe("onetwo");
      // ... so the second paragraph hasn't moved.
      expect(getPos()).toBe(5);
    });

    it("keeps the EditorView state in sync with the committed document", async () => {
      const harness = setup();
      const view = harness.view!;
      expect(view.state).toBe(harness.initialState);

      await harness.abandon(() => {
        harness.setEditorState(
          harness.initialState.apply(harness.initialState.tr.insertText("!", 1))
        );
      });

      expect(screen.getByTestId("editor").textContent).toBe("onetwo");
      expect(view.state.doc.textContent).toBe("onetwo");
      expect(view.state).toBe(harness.initialState);
    });

    it("keeps the EditorView props in sync with the committed props", async () => {
      const harness = setup();
      const view = harness.view!;
      expect(view.editable).toBe(true);

      await harness.abandon(() => {
        harness.setEditable(false);
      });

      expect(screen.getByTestId("editor").contentEditable).toBe("true");
      expect(view.editable).toBe(true);
    });

    it("keeps editor state selectors in sync with the committed state", async () => {
      const harness = setup();
      expect(screen.getByTestId("selected").textContent).toBe("onetwo");

      await harness.abandon(() => {
        harness.setEditorState(
          harness.initialState.apply(harness.initialState.tr.insertText("!", 1))
        );
      });

      // An unrelated update re-renders the subscriber on its own, while the
      // abandoned update is still pending.
      await act(async () => {
        harness.rerenderSelected();
      });

      expect(screen.getByTestId("editor").textContent).toBe("onetwo");
      expect(screen.getByTestId("selected").textContent).toBe("onetwo");
    });
  });
});
