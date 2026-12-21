/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { act } from "@testing-library/react";
import { cdp } from "@vitest/browser/context";
import { EditorState, Plugin, TextSelection } from "prosemirror-state";
import {
  blockquote,
  br,
  code,
  doc,
  em,
  img,
  li,
  p,
  schema,
  strong,
  ul,
} from "prosemirror-test-builder";
import {
  Decoration,
  DecorationSet,
  // @ts-expect-error This is an internal export
  __endComposition,
} from "prosemirror-view";
import React, { forwardRef, useEffect, useState } from "react";
import { describe, expect, it, onTestFailed } from "vitest";

import { widget } from "../../decorations/ReactWidgetType.js";
import { useIsComposingIn } from "../../hooks/useIsComposingIn.js";
import { reactKeysInternalKey } from "../../plugins/reactKeys.js";
import { useMergedDOMRefs } from "../../refs.js";
import { tempEditor } from "../../testing/editorViewTestHelpers.js";
import { WidgetViewComponentProps } from "../WidgetViewComponentProps.js";
import { MarkViewComponentProps } from "../marks/MarkViewComponentProps.js";
import { NodeViewComponentProps } from "../nodes/NodeViewComponentProps.js";

function wordDeco(state: EditorState) {
  const re = /\w+/g,
    deco: Decoration[] = [];
  state.doc.descendants((node, pos) => {
    if (node.isText)
      for (let m; (m = re.exec(node.text!)); )
        deco.push(
          Decoration.inline(pos + m.index, pos + m.index + m[0].length, {
            class: "word",
          })
        );
  });
  return DecorationSet.create(state.doc, deco);
}

const wordHighlighter = new Plugin({
  props: { decorations: wordDeco },
});

const Widget = forwardRef<HTMLElement, WidgetViewComponentProps>(
  function Widget({ widget, getPos, ...props }, ref) {
    return (
      <var ref={ref} {...props}>
        ×
      </var>
    );
  }
);

function widgets(positions: number[], sides: number[]) {
  return new Plugin({
    state: {
      init(state) {
        const deco = positions.map((p, i) =>
          widget(p, Widget, { side: sides[i] })
        );
        return DecorationSet.create(state.doc!, deco);
      },
      apply(tr, deco) {
        return deco.map(tr.mapping, tr.doc);
      },
    },
    props: {
      decorations(this: Plugin, state) {
        return this.getState(state);
      },
    },
  });
}

async function compose(text: string) {
  await cdp().send("Input.imeSetComposition", {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });
}

async function commit(text: string) {
  await cdp().send("Input.insertText", { text });
}

/**
 * Counts the compositions that the browser starts and ends. If the
 * browser abandons a composition because of something that we did
 * to the DOM, it starts a new one on the next update.
 */
function countCompositions(dom: HTMLElement) {
  const count = { started: 0, ended: 0 };
  dom.addEventListener("compositionstart", () => count.started++, true);
  dom.addEventListener("compositionend", () => count.ended++, true);
  return count;
}

/** Wait for a finished composition to have been cleaned up. */
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 60));
}

/**
 * Once a composition is over, the DOM must be exactly what it would
 * have been if the document had been rendered from scratch.
 */
function expectCleanDOM(
  pm: { dom: HTMLElement; state: EditorState },
  options: Parameters<typeof tempEditor>[0] = {}
) {
  const { view: fresh, unmount } = tempEditor({
    ...options,
    doc: pm.state.doc as any,
  });
  try {
    expect(pm.dom.innerHTML).toBe(fresh.dom.innerHTML);
  } finally {
    unmount();
  }
}

function texts(dom: HTMLElement) {
  return Array.from(dom.querySelectorAll("p"), (p) => p.textContent);
}

describe("EditorView composition", () => {
  it("supports composition in an empty block", async () => {
    const { view: pm } = tempEditor({ doc: doc(p("<a>")) });

    pm.focus();

    await cdp().send("Input.imeSetComposition", {
      text: "a",
      selectionStart: 1,
      selectionEnd: 1,
    });
    await cdp().send("Input.imeSetComposition", {
      text: "ab",
      selectionStart: 2,
      selectionEnd: 2,
    });
    await cdp().send("Input.imeSetComposition", {
      text: "abc",
      selectionStart: 3,
      selectionEnd: 3,
    });
    await cdp().send("Input.insertText", { text: "abc" });

    expect(pm.state.doc).toEqualNode(doc(p("abc")));
  });

  it("supports composition at end of block", async () => {
    const { view: pm } = tempEditor({ doc: doc(p("foo<a>")) });

    pm.focus();

    await cdp().send("Input.imeSetComposition", {
      text: "!",
      selectionStart: 1,
      selectionEnd: 1,
    });

    await cdp().send("Input.imeSetComposition", {
      text: "!?",
      selectionStart: 2,
      selectionEnd: 2,
    });

    await cdp().send("Input.insertText", { text: "!?" });

    expect(pm.state.doc).toEqualNode(doc(p("foo!?")));
  });

  it("supports composition inside existing text", async () => {
    const { view: pm } = tempEditor({ doc: doc(p("f<a>oo")) });
    pm.focus();

    await cdp().send("Input.imeSetComposition", {
      text: "x",
      selectionStart: 1,
      selectionEnd: 1,
    });

    await cdp().send("Input.imeSetComposition", {
      text: "xy",
      selectionStart: 2,
      selectionEnd: 2,
    });

    await cdp().send("Input.imeSetComposition", {
      text: "xyz",
      selectionStart: 3,
      selectionEnd: 3,
    });

    await cdp().send("Input.insertText", { text: "xyz" });

    expect(pm.state.doc).toEqualNode(doc(p("fxyzoo")));
  });

  it("handles replacement of existing words", async () => {
    const startDoc = doc(p("one <a>two<b> three"));
    const { view: pm } = tempEditor({
      doc: startDoc,
      selection: TextSelection.between(
        startDoc.resolve(startDoc.tag!.a!),
        startDoc.resolve(startDoc.tag!.b!)
      ),
    });

    pm.focus();

    await cdp().send("Input.imeSetComposition", {
      text: "five",
      selectionStart: 4,
      selectionEnd: 4,
    });

    await cdp().send("Input.imeSetComposition", {
      text: "seven",
      selectionStart: 5,
      selectionEnd: 5,
    });

    await cdp().send("Input.imeSetComposition", {
      text: "zero",
      selectionStart: 4,
      selectionEnd: 4,
    });

    await cdp().send("Input.insertText", { text: "zero" });

    expect(pm.state.doc).toEqualNode(doc(p("one zero three")));
  });

  it("handles composition inside marks", async () => {
    const { view: pm } = tempEditor({ doc: doc(p("one ", em("two<a>"))) });

    pm.focus();

    await cdp().send("Input.imeSetComposition", {
      text: "o",
      selectionStart: 1,
      selectionEnd: 1,
    });

    await cdp().send("Input.imeSetComposition", {
      text: "oo",
      selectionStart: 2,
      selectionEnd: 2,
    });

    await cdp().send("Input.imeSetComposition", {
      text: "oow",
      selectionStart: 3,
      selectionEnd: 3,
    });

    await cdp().send("Input.insertText", { text: "oow" });

    expect(pm.state.doc).toEqualNode(doc(p("one ", em("twooow"))));
  });

  it("handles composition in a mark that has multiple children", async () => {
    const { view: pm } = tempEditor({
      doc: doc(p("one ", em("two<a>", strong(" three")))),
    });

    pm.focus();

    await cdp().send("Input.imeSetComposition", {
      text: "o",
      selectionStart: 1,
      selectionEnd: 1,
    });

    await cdp().send("Input.imeSetComposition", {
      text: "oo",
      selectionStart: 2,
      selectionEnd: 2,
    });

    await cdp().send("Input.imeSetComposition", {
      text: "oow",
      selectionStart: 3,
      selectionEnd: 3,
    });

    await cdp().send("Input.insertText", { text: "oow" });

    expect(pm.state.doc).toEqualNode(
      doc(p("one ", em("twooow", strong(" three"))))
    );
  });

  it("supports composition in a cursor wrapper", async () => {
    const { view: pm } = tempEditor({ doc: doc(p("<a>")) });

    pm.dispatch(pm.state.tr.addStoredMark(schema.marks.em!.create()));

    pm.focus();

    await cdp().send("Input.imeSetComposition", {
      text: "a",
      selectionStart: 1,
      selectionEnd: 1,
    });

    await cdp().send("Input.imeSetComposition", {
      text: "ab",
      selectionStart: 2,
      selectionEnd: 2,
    });

    await cdp().send("Input.imeSetComposition", {
      text: "abc",
      selectionStart: 3,
      selectionEnd: 3,
    });

    await cdp().send("Input.insertText", { text: "abc" });

    expect(pm.state.doc).toEqualNode(doc(p(em("abc"))));
  });

  // Safari commits a composition by deleting the composed text (along
  // with the cursor wrapper's mark, here) and inserting the final
  // text somewhere else, as two separate changes. Reading the first
  // of those puts the stored marks back, which makes prosemirror-view
  // decide that the composition is over. These replay what Safari
  // does to the DOM.
  for (const inserts of ["into the text before it", "as a new text node"]) {
    it(`handles a composition with stored marks being committed ${inserts}`, async () => {
      const { view: pm } = tempEditor({ doc: doc(p("something.<a>")) });
      pm.dispatch(pm.state.tr.addStoredMark(schema.marks.strong!.create()));
      pm.focus();
      const block = pm.dom.querySelector("p")!;
      const domSel = document.getSelection()!;
      const read = async () => {
        await Promise.resolve();
        await Promise.resolve();
      };

      pm.dom.dispatchEvent(
        new CompositionEvent("compositionstart", { bubbles: true })
      );
      const composed = document.createTextNode("n");
      block.querySelector("strong")!.appendChild(composed);
      block.querySelector("br")?.remove();
      domSel.collapse(composed, 1);
      await read();
      composed.nodeValue = "ni";
      domSel.collapse(composed, 2);
      await read();
      expect(pm.state.doc).toEqualNode(doc(p("something.", strong("ni"))));

      composed.remove();
      block.querySelector("strong")?.remove();
      const before = block.lastChild as Text;
      domSel.collapse(before, before.length);
      await read();
      expect(pm.state.doc).toEqualNode(doc(p("something.")));

      if (inserts == "into the text before it") {
        before.appendData("你");
        domSel.collapse(before, before.length);
      } else {
        const text = document.createTextNode("你");
        block.appendChild(text);
        domSel.collapse(text, 1);
      }
      await read();
      pm.dom.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true, data: "你" })
      );
      await settle();

      expect(pm.state.doc).toEqualNode(doc(p("something.", strong("你"))));
      expect(pm.dom.innerHTML).toBe("<p>something.<strong>你</strong></p>");
      expect(pm.composing).toBe(false);
    });
  }

  it("handles composition in a multi-child mark with a cursor wrapper", async () => {
    const { view: pm } = tempEditor({
      doc: doc(p("one ", em("two<a>", strong(" three")))),
    });
    pm.dispatch(pm.state.tr.addStoredMark(schema.marks.code!.create()));

    pm.focus();

    await cdp().send("Input.imeSetComposition", {
      text: "o",
      selectionStart: 1,
      selectionEnd: 1,
    });

    await cdp().send("Input.imeSetComposition", {
      text: "oo",
      selectionStart: 2,
      selectionEnd: 2,
    });

    await cdp().send("Input.imeSetComposition", {
      text: "oow",
      selectionStart: 3,
      selectionEnd: 3,
    });

    await cdp().send("Input.insertText", { text: "oow" });

    expect(pm.state.doc).toEqualNode(
      doc(p("one ", em("two", code("oow"), strong(" three"))))
    );
  });

  it("doesn't get interrupted by changes in decorations", async () => {
    const startDoc = doc(p("foo ..."));
    const { view: pm } = tempEditor({
      doc: startDoc,
      selection: TextSelection.between(
        startDoc.resolve(5),
        startDoc.resolve(8)
      ),
      plugins: [wordHighlighter],
    });

    pm.focus();

    await cdp().send("Input.imeSetComposition", {
      text: "h",
      selectionStart: 1,
      selectionEnd: 1,
    });

    await cdp().send("Input.imeSetComposition", {
      text: "hi",
      selectionStart: 2,
      selectionEnd: 2,
    });

    await cdp().send("Input.insertText", { text: "hi" });

    expect(pm.state.doc).toEqualNode(doc(p("foo hi")));
  });

  it("works inside highlighted text", async () => {
    const { view: pm } = tempEditor({
      doc: doc(p("one<a> two")),
      plugins: [wordHighlighter],
    });

    pm.focus();

    await cdp().send("Input.imeSetComposition", {
      text: "x",
      selectionStart: 1,
      selectionEnd: 1,
    });
    await cdp().send("Input.imeSetComposition", {
      text: "xy",
      selectionStart: 2,
      selectionEnd: 2,
    });
    await cdp().send("Input.imeSetComposition", {
      text: "xy.",
      selectionStart: 3,
      selectionEnd: 3,
    });

    await cdp().send("Input.insertText", {
      text: "xy.",
    });

    expect(pm.state.doc).toEqualNode(doc(p("onexy. two")));
  });

  // TODO: Figure out how to properly represent this with CDP Input.imeSetComposition
  // eslint-disable-next-line jest/no-disabled-tests
  it.skip("can handle compositions spanning multiple nodes", async () => {
    const { view: pm } = tempEditor({
      doc: doc(p("one two<a>")),
      plugins: [wordHighlighter],
    });

    pm.focus();

    await cdp().send("Input.imeSetComposition", {
      text: "one twoa",
      selectionStart: 8,
      selectionEnd: 8,
      // Causes command to fail, probably incorrect
      // argument values?
      // replacementStart: -7,
      // replacementEnd: 0,
    });

    await cdp().send("Input.imeSetComposition", {
      text: "one twoab",
      selectionStart: 9,
      selectionEnd: 9,
    });

    await cdp().send("Input.imeSetComposition", {
      text: "one twoabc",
      selectionStart: 10,
      selectionEnd: 10,
    });

    await cdp().send("Input.imeSetComposition", {
      text: "xone twoabc",
      selectionStart: 0,
      selectionEnd: 0,
    });

    await cdp().send("Input.imeSetComposition", {
      text: "xyone twoabc",
      selectionStart: 0,
      selectionEnd: 0,
    });

    await cdp().send("Input.imeSetComposition", {
      text: "xyzone twoabc",
      selectionStart: 0,
      selectionEnd: 0,
    });

    await cdp().send("Input.insertText", {
      text: "xyzone twoabc",
    });

    expect(pm.state.doc).toEqualNode(doc(p("xyzone twoabc")));
  });

  it("doesn't overwrite widgets next to the composition", async () => {
    const { view: pm } = tempEditor({
      doc: doc(p("<a>")),
      plugins: [widgets([1, 1], [-1, 1])],
    });

    pm.focus();

    await cdp().send("Input.imeSetComposition", {
      text: "a",
      selectionStart: 1,
      selectionEnd: 1,
    });

    await cdp().send("Input.imeSetComposition", {
      text: "ab",
      selectionStart: 2,
      selectionEnd: 2,
    });

    await cdp().send("Input.insertText", {
      text: "ab",
    });

    expect(pm.dom.querySelectorAll("var")).toHaveLength(2);
    expect(pm.state.doc).toEqualNode(doc(p("ab")));
  });

  it("cancels composition when a change fully overlaps with it", async () => {
    const { view: pm } = tempEditor({
      doc: doc(p("one"), p("two<a>"), p("three")),
    });

    pm.focus();

    await cdp().send("Input.imeSetComposition", {
      text: "x",
      selectionStart: 1,
      selectionEnd: 1,
    });

    pm.dispatch(pm.state.tr.insertText("---", 3, 13));

    expect(pm.state.doc).toEqualNode(doc(p("on---hree")));
  });

  // it.skip("cancels composition when a change partially overlaps with it", async () => {
  //   const { view: pm } = tempEditor({
  //     doc: doc(p("one"), p("<a>two"), p("three")),
  //   });
  //   pm.focus();

  //   await cdp().send("Input.imeSetComposition", {
  //     text: "x",
  //     selectionStart: 1,
  //     selectionEnd: 1,
  //   });

  //   pm.dispatch(pm.state.tr.insertText("---", 7, 15));

  //   expect(pm.state.doc).toEqualNode(doc(p("one"), p("x---ee")));
  // });

  // it.skip("cancels composition when a change happens inside of it", () => {
  //   const { view: pm } = requireFocus(
  //     tempEditor({ doc: doc(p("one"), p("two"), p("three")) })
  //   );
  //   compose(
  //     pm,
  //     () => edit(findTextNode(pm.dom, "two")!, "x", 0),
  //     [() => pm.dispatch(pm.state.tr.insertText("!", 7, 8))],
  //     { cancel: true }
  //   );
  //   ist(pm.state.doc, doc(p("one"), p("x!wo"), p("three")), eq);
  // });

  it("can handle cross-paragraph compositions", async () => {
    const startDoc = doc(p("one <a>two"), p("three"), p("four<b> five"));
    const { view: pm } = tempEditor({
      doc: startDoc,
      selection: TextSelection.between(
        startDoc.resolve(startDoc.tag!.a!),
        startDoc.resolve(startDoc.tag!.b!)
      ),
    });

    pm.focus();

    await cdp().send("Input.imeSetComposition", {
      text: "A",
      selectionStart: 1,
      selectionEnd: 1,
    });

    await cdp().send("Input.imeSetComposition", {
      text: "B",
      selectionStart: 1,
      selectionEnd: 1,
    });

    await cdp().send("Input.imeSetComposition", {
      text: "C",
      selectionStart: 1,
      selectionEnd: 1,
    });

    await cdp().send("Input.insertText", { text: "C" });

    expect(pm.state.doc).toEqualNode(doc(p("one C five")));
  });

  describe("alongside other changes", () => {
    it("keeps composing when text is inserted before it in the same text node", async () => {
      const { view: pm } = tempEditor({ doc: doc(p("hello<a> world")) });
      pm.focus();
      const count = countCompositions(pm.dom);

      await compose("x");
      pm.dispatch(pm.state.tr.insertText("Z", 1));

      expect(pm.composing).toBe(true);
      expect(pm.state.doc).toEqualNode(doc(p("Zhellox world")));
      expect(texts(pm.dom)).toEqual(["Zhellox world"]);

      await compose("xy");
      expect(pm.state.doc).toEqualNode(doc(p("Zhelloxy world")));
      expect(texts(pm.dom)).toEqual(["Zhelloxy world"]);

      pm.dispatch(pm.state.tr.insertText("Y", 1));
      await compose("xyz");
      await commit("xyz");

      expect(pm.state.doc).toEqualNode(doc(p("YZhelloxyz world")));
      expect(count).toEqual({ started: 1, ended: 1 });

      await settle();
      expect(pm.state.selection.from).toBe(11);
      expectCleanDOM(pm);
    });

    it("keeps composing when text is inserted after it in the same text node", async () => {
      const { view: pm } = tempEditor({ doc: doc(p("hello<a> world")) });
      pm.focus();
      const count = countCompositions(pm.dom);

      await compose("x");
      pm.dispatch(pm.state.tr.insertText("!", pm.state.doc.content.size - 1));
      expect(texts(pm.dom)).toEqual(["hellox world!"]);

      await compose("xy");
      pm.dispatch(pm.state.tr.insertText("?", pm.state.doc.content.size - 1));
      await commit("xy");

      expect(pm.state.doc).toEqualNode(doc(p("helloxy world!?")));
      expect(count).toEqual({ started: 1, ended: 1 });

      await settle();
      expectCleanDOM(pm);
    });

    it("keeps composing when text right next to it is deleted", async () => {
      const { view: pm } = tempEditor({ doc: doc(p("hello<a> world")) });
      pm.focus();
      const count = countCompositions(pm.dom);

      await compose("x");
      // Remove "hello" and " world", leaving just the composed text
      pm.dispatch(pm.state.tr.delete(7, 13).delete(1, 6));
      expect(pm.state.doc).toEqualNode(doc(p("x")));
      expect(texts(pm.dom)).toEqual(["x"]);

      await compose("xy");
      await commit("xy");

      expect(pm.state.doc).toEqualNode(doc(p("xy")));
      expect(count).toEqual({ started: 1, ended: 1 });

      await settle();
      expectCleanDOM(pm);
    });

    it("keeps composing when a change happens in another block", async () => {
      const { view: pm } = tempEditor({
        doc: doc(p("one"), p("two<a>"), p("three")),
      });
      pm.focus();
      const count = countCompositions(pm.dom);

      await compose("x");
      pm.dispatch(pm.state.tr.insertText("!", 2, 3));
      await compose("xy");
      pm.dispatch(pm.state.tr.insertText("?", pm.state.doc.content.size - 1));
      await commit("xy");

      expect(pm.state.doc).toEqualNode(doc(p("o!e"), p("twoxy"), p("three?")));
      expect(count).toEqual({ started: 1, ended: 1 });

      await settle();
      expectCleanDOM(pm);
    });

    it("keeps composing when the block is split after it", async () => {
      const { view: pm } = tempEditor({ doc: doc(p("one<a> two three")) });
      pm.focus();
      const count = countCompositions(pm.dom);

      await compose("x");
      pm.dispatch(pm.state.tr.split(9));
      expect(texts(pm.dom)).toEqual(["onex two", " three"]);

      await compose("xy");
      await commit("xy");

      expect(pm.state.doc).toEqualNode(doc(p("onexy two"), p(" three")));
      expect(count).toEqual({ started: 1, ended: 1 });

      await settle();
      expectCleanDOM(pm);
    });

    it("keeps composing when a mark is added around it", async () => {
      const { view: pm } = tempEditor({ doc: doc(p("hello<a> world")) });
      pm.focus();
      const count = countCompositions(pm.dom);

      await compose("x");
      pm.dispatch(
        pm.state.tr.addMark(
          1,
          pm.state.doc.content.size - 1,
          schema.marks.em!.create()
        )
      );
      expect(texts(pm.dom)).toEqual(["hellox world"]);

      await compose("xy");
      await commit("xy");

      expect(pm.state.doc).toEqualNode(doc(p(em("helloxy world"))));
      expect(count).toEqual({ started: 1, ended: 1 });

      await settle();
      expectCleanDOM(pm);
    });

    it("keeps composing inside a mark when marked text is inserted before it", async () => {
      const { view: pm } = tempEditor({
        doc: doc(p("one ", em(strong("two"), " three<a>"), " four")),
      });
      pm.focus();
      const count = countCompositions(pm.dom);

      await compose("x");
      pm.dispatch(pm.state.tr.insertText("Z", 9));
      expect(texts(pm.dom)).toEqual(["one two Zthreex four"]);

      await compose("xy");
      pm.dispatch(pm.state.tr.insertText("Y", 2));
      await commit("xy");

      expect(pm.state.doc).toEqualNode(
        doc(p("oYne ", em(strong("two"), " Zthreexy"), " four"))
      );
      expect(count).toEqual({ started: 1, ended: 1 });

      await settle();
      expectCleanDOM(pm);
    });

    it("keeps composing in an empty block when text is inserted next to it", async () => {
      const { view: pm } = tempEditor({ doc: doc(p("<a>")) });
      pm.focus();
      const count = countCompositions(pm.dom);

      await compose("a");
      pm.dispatch(pm.state.tr.insertText("Z", 1));
      expect(texts(pm.dom)).toEqual(["Za"]);

      await compose("ab");
      pm.dispatch(pm.state.tr.insertText("!", pm.state.doc.content.size - 1));
      expect(texts(pm.dom)).toEqual(["Zab!"]);
      await commit("ab");

      expect(pm.state.doc).toEqualNode(doc(p("Zab!")));
      expect(count).toEqual({ started: 1, ended: 1 });

      await settle();
      expectCleanDOM(pm);
    });

    it("keeps composing with stored marks when text is inserted next to it", async () => {
      const { view: pm } = tempEditor({ doc: doc(p("one<a> two")) });
      pm.dispatch(pm.state.tr.addStoredMark(schema.marks.em!.create()));
      pm.focus();
      const count = countCompositions(pm.dom);

      await compose("a");
      pm.dispatch(pm.state.tr.insertText("Z", 1));
      await compose("ab");
      await commit("ab");

      expect(pm.state.doc).toEqualNode(doc(p("Zone", em("ab"), " two")));
      expect(count).toEqual({ started: 1, ended: 1 });

      await settle();
      expectCleanDOM(pm);
    });

    it("keeps composing while decorations around it change", async () => {
      const { view: pm } = tempEditor({
        doc: doc(p("one<a> two")),
        plugins: [wordHighlighter],
      });
      pm.focus();
      const count = countCompositions(pm.dom);

      await compose("x");
      pm.dispatch(pm.state.tr.insertText("zero ", 1));
      await compose("x y");
      pm.dispatch(
        pm.state.tr.insertText(" ten", pm.state.doc.content.size - 1)
      );
      await commit("x y");

      expect(pm.state.doc).toEqualNode(doc(p("zero onex y two ten")));
      expect(count).toEqual({ started: 1, ended: 1 });

      await settle();
      expectCleanDOM(pm, { plugins: [wordHighlighter] });
    });

    it("gives up on the composition when its text is changed", async () => {
      const { view: pm } = tempEditor({ doc: doc(p("hello<a> world")) });
      pm.focus();

      await compose("abc");
      // Delete the "b" out of the middle of the composed text
      pm.dispatch(pm.state.tr.delete(7, 8));

      expect(pm.state.doc).toEqualNode(doc(p("helloac world")));
      expect(texts(pm.dom)).toEqual(["helloac world"]);

      await settle();
      expectCleanDOM(pm);
    });

    it("gives up on the composition when its block is deleted", async () => {
      const { view: pm } = tempEditor({
        doc: doc(p("one"), p("two<a>"), p("three")),
      });
      pm.focus();

      await compose("x");
      pm.dispatch(pm.state.tr.delete(5, 11));

      expect(pm.state.doc).toEqualNode(doc(p("one"), p("three")));
      expect(texts(pm.dom)).toEqual(["one", "three"]);

      await settle();
      expectCleanDOM(pm);
    });
  });

  it("doesn't remount the node view that's being composed in", async () => {
    let mounts = 0;
    const Paragraph = forwardRef<HTMLParagraphElement, NodeViewComponentProps>(
      function Paragraph({ children, nodeProps, ...props }, ref) {
        useEffect(() => {
          mounts++;
        }, []);
        return (
          <p ref={ref} {...props}>
            {children}
          </p>
        );
      }
    );

    const { view: pm } = tempEditor({
      doc: doc(p("one<a>")),
      nodeViewComponents: { paragraph: Paragraph },
    });
    pm.focus();
    const block = pm.dom.querySelector("p");

    await compose("x");
    await compose("xy");
    await commit("xy");
    await settle();

    await compose("z");
    await commit("z");
    await settle();

    expect(pm.state.doc).toEqualNode(doc(p("onexyz")));
    expect(mounts).toBe(1);
    expect(pm.dom.querySelector("p")).toBe(block);
  });

  it("doesn't remount the mark view or the text that's being composed in", async () => {
    let mounts = 0;
    const Em = forwardRef<HTMLElement, MarkViewComponentProps>(function Em(
      props,
      ref
    ) {
      useEffect(() => {
        mounts++;
      }, []);
      return <em ref={ref}>{props.children}</em>;
    });

    const { view: pm } = tempEditor({
      doc: doc(p("one ", em("two<a>", strong(" three")))),
      markViewComponents: { em: Em },
    });
    pm.focus();
    const markDOM = pm.dom.querySelector("em");
    const textDOM = markDOM?.firstChild;
    const count = countCompositions(pm.dom);

    await compose("x");
    pm.dispatch(pm.state.tr.insertText("Z", 1));
    await compose("xy");
    await commit("xy");
    await settle();

    expect(pm.state.doc).toEqualNode(
      doc(p("Zone ", em("twoxy", strong(" three"))))
    );
    expect(count).toEqual({ started: 1, ended: 1 });
    expect(mounts).toBe(1);
    expect(pm.dom.querySelector("em")).toBe(markDOM);
    expect(pm.dom.querySelector("em")?.firstChild).toBe(textDOM);
    expectCleanDOM(pm, { markViewComponents: { em: Em } });
  });

  it("tells node views whether they're being composed in", async () => {
    const Paragraph = forwardRef<HTMLParagraphElement, NodeViewComponentProps>(
      function Paragraph({ children, nodeProps, ...props }, ref) {
        const composing = useIsComposingIn();
        const mergedRef = useMergedDOMRefs(nodeProps.contentDOMRef, ref);
        return (
          <p {...props} ref={mergedRef} data-composing={composing}>
            {children}
          </p>
        );
      }
    );

    const { view: pm } = tempEditor({
      doc: doc(p("one"), p("two<a> three")),
      nodeViewComponents: { paragraph: Paragraph },
    });
    pm.focus();
    const composing = () =>
      Array.from(pm.dom.querySelectorAll("p"), (el) =>
        el.getAttribute("data-composing")
      );
    expect(composing()).toEqual(["false", "false"]);

    await compose("x");
    expect(composing()).toEqual(["false", "true"]);

    // The composition ends up in the second half of the split block
    pm.dispatch(pm.state.tr.split(7));
    expect(composing()).toEqual(["false", "false", "true"]);

    await compose("xy");
    await commit("xy");
    await settle();

    expect(pm.state.doc).toEqualNode(doc(p("one"), p("t"), p("woxy three")));
    expect(composing()).toEqual(["false", "false", "false"]);
  });

  it("lets node views hold back changes until the composition is over", async () => {
    // A prompt that shows up next to the content when it has a slash
    // in it, but not while that slash is still being composed
    const shown: boolean[] = [];
    const Paragraph = forwardRef<HTMLDivElement, NodeViewComponentProps>(
      function Paragraph({ children, nodeProps, ...props }, ref) {
        const composing = useIsComposingIn();
        const show = nodeProps.node.textContent.includes("/") && !composing;
        shown.push(show);
        return (
          <div {...props} ref={ref}>
            <p ref={nodeProps.contentDOMRef}>{children}</p>
            {show ? <span contentEditable={false}>prompt</span> : null}
          </div>
        );
      }
    );

    const { view: pm } = tempEditor({
      doc: doc(p("<a>")),
      nodeViewComponents: { paragraph: Paragraph },
    });
    pm.focus();
    const count = countCompositions(pm.dom);

    await compose("/");
    await compose("/a");
    await commit("/a");

    // Not even in the render that first had the slash in it
    expect(shown).not.toContain(true);
    expect(pm.dom.querySelector("span")).toBeNull();

    await settle();

    expect(pm.state.doc).toEqualNode(doc(p("/a")));
    expect(count).toEqual({ started: 1, ended: 1 });
    expect(pm.dom.querySelector("span")).not.toBeNull();
  });

  it("isn't bothered by node views that render around their content", async () => {
    let rerender: () => void = () => undefined;
    const Paragraph = forwardRef<HTMLDivElement, NodeViewComponentProps>(
      function Paragraph({ children, nodeProps, ...props }, ref) {
        const [renders, setRenders] = useState(0);
        rerender = () => setRenders((n) => n + 1);
        return (
          <div {...props} ref={ref}>
            {renders % 2 ? <span contentEditable={false}>before</span> : null}
            <p ref={nodeProps.contentDOMRef}>{children}</p>
            <span contentEditable={false}>{renders}</span>
          </div>
        );
      }
    );

    const { view: pm } = tempEditor({
      doc: doc(p("one<a> two")),
      nodeViewComponents: { paragraph: Paragraph },
    });
    pm.focus();
    const count = countCompositions(pm.dom);

    await compose("x");
    act(() => rerender());
    await compose("xy");
    act(() => rerender());
    await commit("xy");
    await settle();

    expect(pm.state.doc).toEqualNode(doc(p("onexy two")));
    expect(count).toEqual({ started: 1, ended: 1 });
    expect(pm.dom.innerHTML).toBe(
      '<div><p>onexy two</p><span contenteditable="false">2</span></div>'
    );
  });

  it("handles compositions that rapidly follow each other", async () => {
    const { view: pm } = tempEditor({ doc: doc(p("one<a> two")) });
    pm.focus();

    await compose("a");
    await commit("a");
    await compose("b");
    await commit("b");
    await compose("c");
    await compose("cd");
    await commit("cd");

    expect(pm.state.doc).toEqualNode(doc(p("oneabcd two")));

    await settle();
    expect(pm.state.selection.from).toBe(8);
    expectCleanDOM(pm);
  });

  it("leaves a clean DOM behind after composing in an empty block", async () => {
    const { view: pm } = tempEditor({ doc: doc(p("<a>")) });
    pm.focus();

    await compose("a");
    await compose("");
    expect(pm.state.doc).toEqualNode(doc(p()));
    await compose("b");
    await compose("bc");
    await commit("bc");

    expect(pm.state.doc).toEqualNode(doc(p("bc")));

    await settle();
    expectCleanDOM(pm);
  });

  it("leaves a clean DOM behind when a composition is cancelled", async () => {
    const { view: pm } = tempEditor({ doc: doc(p("one<a> two")) });
    pm.focus();

    await compose("abc");
    await cdp().send("Input.imeSetComposition", {
      text: "",
      selectionStart: 0,
      selectionEnd: 0,
    });
    await commit("");

    expect(pm.state.doc).toEqualNode(doc(p("one two")));

    await settle();
    expectCleanDOM(pm);
  });

  // Throws random changes "from another user" at a text block while
  // it's being composed in, and checks the result against a plain
  // string model of the document. None of the changes touch the
  // composed text itself, so the composition must survive all of them.
  describe("under random concurrent changes", () => {
    // mulberry32
    function random(seed: number) {
      return () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }

    // Without this, Chrome turns spaces next to the composed text
    // into non-breaking ones, as it would for any contenteditable
    // element. ProseMirror requires it to be set for that reason.
    const attributes = { style: "white-space: pre-wrap" };

    const docText = (node: EditorState["doc"]) =>
      node.textBetween(0, node.content.size, "\n");

    for (let seed = 1; seed <= 50; seed++) {
      it(`keeps the composition and the DOM intact (seed ${seed})`, async () => {
        const rand = random(seed);
        const int = (max: number) => Math.floor(rand() * max);
        const pick = <T,>(items: T[]) => items[int(items.length)]!;

        const startDocs = [
          doc(p("alpha beta gamma")),
          doc(p("alpha ", em("beta"), " gamma")),
          doc(p(em("alpha ", strong("beta"), " gamma"))),
          doc(p("alpha"), p("beta ", code("gamma")), p("delta")),
          doc(p("alpha ", em("beta")), p()),
          doc(p("alpha ", img(), " beta"), p("gam", br(), "ma")),
          doc(
            blockquote(p("alpha beta")),
            ul(li(p("gamma delta")), li(p(em("epsilon"))))
          ),
        ];
        // Decorations that change with every edit
        const plugins = rand() < 0.5 ? [wordHighlighter] : [];
        const startDoc = pick(startDocs);
        const cursors: number[] = [];
        startDoc.descendants((node, pos) => {
          if (!node.isTextblock) return;
          for (let i = 0; i <= node.content.size; i++)
            cursors.push(pos + 1 + i);
        });
        const cursor = pick(cursors);

        const { view: pm } = tempEditor({
          doc: startDoc,
          selection: TextSelection.create(startDoc, cursor),
          attributes,
          plugins,
        });
        pm.focus();
        const count = countCompositions(pm.dom);

        // The model: the document's text, and where in it the composed
        // text is.
        let model = docText(pm.state.doc);
        let composed = "";
        let composedAt = docText(pm.state.doc.cut(0, cursor)).length;

        const trace: string[] = [];
        // eslint-disable-next-line no-console
        onTestFailed(() => console.log(trace.join("\n")));

        const check = (step: string) => {
          trace.push(
            `${step}\n    ${pm.dom.innerHTML}\n    ${JSON.stringify(
              reactKeysInternalKey.getState(pm.state)?.composition
            )}`
          );
          expect(docText(pm.state.doc), step).toBe(model);
          expect(texts(pm.dom).join("\n"), step).toBe(model);
        };

        // Where the composed text is in the document. Changes from
        // elsewhere stay clear of it.
        const composedRange = () => {
          const { doc: node } = pm.state;
          for (let pos = 1; pos < node.content.size; pos++) {
            const to = pos + composed.length;
            if (
              to <= node.content.size &&
              node.resolve(pos).parent.isTextblock &&
              docText(node.cut(0, pos)).length == composedAt &&
              // (There can be nodes that aren't text around it)
              node.textBetween(pos, to, "\n", "\n") == composed
            ) {
              return { from: pos, to };
            }
          }
          throw new Error("The composed text isn't in the document");
        };

        const letters = "abcdefghij";
        const steps = 8 + int(8);
        for (let i = 0; i < steps; i++) {
          const action = int(7);
          const { from, to } = composedRange();
          const size = pm.state.doc.content.size;

          if (i == 0 || action < 2) {
            // The composition moves on
            const next =
              composed.length > 1 && rand() < 0.3
                ? composed.slice(0, -1)
                : composed + pick(letters.split(""));
            await compose(next);
            model =
              model.slice(0, composedAt) +
              next +
              model.slice(composedAt + composed.length);
            composed = next;
            check(`compose ${next}`);
            continue;
          }

          // Someone else changes something, outside of the composed text
          const positions: number[] = [];
          for (let pos = 1; pos < size; pos++) {
            if (pos > from && pos < to) continue;
            if (pm.state.doc.resolve(pos).parent.isTextblock) {
              positions.push(pos);
            }
          }
          const pos = pick(positions);
          const offset = docText(pm.state.doc.cut(0, pos)).length;

          if (action == 2 || action == 3) {
            const text = pick(["X", "YY", " Z "]);
            pm.dispatch(pm.state.tr.insertText(text, pos));
            model = model.slice(0, offset) + text + model.slice(offset);
            // Text inserted right where the composed text starts ends
            // up in front of it
            if (offset <= composedAt) composedAt += text.length;
            check(`insert ${JSON.stringify(text)} at ${pos}`);
          } else if (action == 4) {
            const $pos = pm.state.doc.resolve(pos);
            let end = Math.min(pos + 1 + int(3), $pos.end());
            if (pos <= from) end = Math.min(end, from);
            if (end <= pos) continue;
            // Inline nodes that aren't text don't show up in the model
            const length = pm.state.doc.textBetween(pos, end).length;
            pm.dispatch(pm.state.tr.delete(pos, end));
            model = model.slice(0, offset) + model.slice(offset + length);
            if (offset < composedAt) composedAt -= length;
            check(`delete ${pos}-${end}`);
          } else if (action == 5) {
            const $pos = pm.state.doc.resolve(pos);
            const mark = pick([schema.marks.em!, schema.marks.strong!]);
            const tr = pm.state.tr;
            if (rand() < 0.5)
              tr.addMark($pos.start(), $pos.end(), mark.create());
            else tr.removeMark($pos.start(), $pos.end(), mark);
            pm.dispatch(tr);
            check(`toggle ${mark.name}`);
          } else {
            pm.dispatch(pm.state.tr.split(pos));
            model = model.slice(0, offset) + "\n" + model.slice(offset);
            if (offset <= composedAt) composedAt += 1;
            check(`split at ${pos}`);
          }
        }

        await commit(composed);
        check("commit");
        expect(count).toEqual({ started: 1, ended: 1 });

        await settle();
        check("settle");
        expectCleanDOM(pm, { attributes, plugins });
      });
    }
  });
});
