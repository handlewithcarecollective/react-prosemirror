/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { act, render } from "@testing-library/react";
import { Node } from "prosemirror-model";
import { NodeSelection, TextSelection } from "prosemirror-state";
import { doc, hr, img, p } from "prosemirror-test-builder";
import React from "react";
import { describe, expect, it } from "vitest";

import { tempEditor } from "../../testing/editorViewTestHelpers.js";

const HIDE_SELECTION = "ProseMirror-hideselection";
const FOCUSED = "ProseMirror-focused";

function startDoc() {
  return doc(p("foo", img()), hr(), p(img(), "bar"));
}

function selectImage(target: Node) {
  return NodeSelection.create(target, 4);
}

function selectText(target: Node) {
  return TextSelection.create(target, 2);
}

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
}

function focusElementOutsideEditor() {
  const { container } = render(<button type="button">context menu</button>);
  container.querySelector("button")!.focus();
}

describe("ProseMirror-hideselection", () => {
  it("survives a change to the attributes class while the editor is unfocused", async () => {
    const { view, rerender } = tempEditor({ doc: startDoc() });

    view.dom.focus();
    await nextFrame();

    act(() => {
      view.dispatch(view.state.tr.setSelection(selectImage(view.state.doc)));
    });
    await nextFrame();

    expect(view.state.selection.visible).toBe(false);
    expect(view.dom.classList.contains(HIDE_SELECTION)).toBe(true);

    focusElementOutsideEditor();
    rerender({ attributes: { class: "spotlight-active" } });

    expect(document.activeElement!.tagName).toBe("BUTTON");
    expect(view.dom.classList.contains("spotlight-active")).toBe(true);
    expect(view.dom.classList.contains(HIDE_SELECTION)).toBe(true);
  });

  it("is removed again when the selection becomes visible", async () => {
    const { view } = tempEditor({ doc: startDoc() });

    view.dom.focus();
    await nextFrame();

    act(() => {
      view.dispatch(view.state.tr.setSelection(selectImage(view.state.doc)));
    });
    await nextFrame();

    expect(view.dom.classList.contains(HIDE_SELECTION)).toBe(true);

    act(() => {
      view.dispatch(view.state.tr.setSelection(selectText(view.state.doc)));
    });
    await nextFrame();

    expect(view.state.selection.visible).toBe(true);
    expect(view.dom.classList.contains(HIDE_SELECTION)).toBe(false);
  });

  it("is not added by a change to the attributes class when the selection is visible", async () => {
    const { view, rerender } = tempEditor({ doc: startDoc() });

    view.dom.focus();
    await nextFrame();

    rerender({ attributes: { class: "spotlight-active" } });

    expect(view.state.selection.visible).toBe(true);
    expect(view.dom.classList.contains("spotlight-active")).toBe(true);
    expect(view.dom.classList.contains(HIDE_SELECTION)).toBe(false);
  });
});

describe("ProseMirror-focused", () => {
  it("survives a change to the attributes class", async () => {
    const { view, rerender } = tempEditor({ doc: startDoc() });

    view.dom.focus();
    await nextFrame();

    expect(view.dom.classList.contains(FOCUSED)).toBe(true);

    rerender({ attributes: { class: "spotlight-active" } });

    expect(view.dom.classList.contains("spotlight-active")).toBe(true);
    expect(view.dom.classList.contains(FOCUSED)).toBe(true);
  });

  it("is not re-added by a change to the attributes class after the editor loses focus", async () => {
    const { view, rerender } = tempEditor({ doc: startDoc() });

    view.dom.focus();
    await nextFrame();

    view.dom.blur();
    await nextFrame();

    expect(view.dom.classList.contains(FOCUSED)).toBe(false);

    rerender({ attributes: { class: "spotlight-active" } });

    expect(view.dom.classList.contains("spotlight-active")).toBe(true);
    expect(view.dom.classList.contains(FOCUSED)).toBe(false);
  });
});
