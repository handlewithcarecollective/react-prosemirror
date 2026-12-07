/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { act, render } from "@testing-library/react";
import { NodeSelection, TextSelection } from "prosemirror-state";
import { doc, hr, img, p } from "prosemirror-test-builder";
import React from "react";
import { describe, expect, it } from "vitest";

import { tempEditor } from "../../testing/editorViewTestHelpers.js";

const HIDE_SELECTION = "ProseMirror-hideselection";
const FOCUSED = "ProseMirror-focused";

function focusElementOutsideEditor() {
  const { container } = render(<button type="button">context menu</button>);
  container.querySelector("button")!.focus();
}

describe("ProseMirror-hideselection", () => {
  it("survives a change to the attributes class while the editor is unfocused", async () => {
    const { view, rerender } = tempEditor({
      doc: doc(p("foo", img()), hr(), p(img(), "bar")),
    });

    view.dom.focus();

    act(() => {
      view.dispatch(
        view.state.tr.setSelection(NodeSelection.create(view.state.doc, 4))
      );
    });

    expect(view.state.selection.visible).toBe(false);
    expect(view.dom.classList.contains(HIDE_SELECTION)).toBe(true);

    focusElementOutsideEditor();
    rerender({ attributes: { class: "spotlight-active" } });

    expect(document.activeElement!.tagName).toBe("BUTTON");
    expect(view.dom.classList.contains("spotlight-active")).toBe(true);
    expect(view.dom.classList.contains(HIDE_SELECTION)).toBe(true);
  });

  it("is removed again when the selection becomes visible", async () => {
    const { view } = tempEditor({
      doc: doc(p("foo", img()), hr(), p(img(), "bar")),
    });

    view.dom.focus();

    act(() => {
      view.dispatch(
        view.state.tr.setSelection(NodeSelection.create(view.state.doc, 4))
      );
    });

    expect(view.dom.classList.contains(HIDE_SELECTION)).toBe(true);

    act(() => {
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, 2))
      );
    });

    expect(view.state.selection.visible).toBe(true);
    expect(view.dom.classList.contains(HIDE_SELECTION)).toBe(false);
  });

  it("is removed when the selection becomes visible while the editor is unfocused", async () => {
    const { view } = tempEditor({
      doc: doc(p("foo", img()), hr(), p(img(), "bar")),
    });

    view.dom.focus();

    act(() => {
      view.dispatch(
        view.state.tr.setSelection(NodeSelection.create(view.state.doc, 4))
      );
    });

    expect(view.dom.classList.contains(HIDE_SELECTION)).toBe(true);

    focusElementOutsideEditor();

    act(() => {
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, 2))
      );
    });

    expect(view.state.selection.visible).toBe(true);
    expect(view.dom.classList.contains(HIDE_SELECTION)).toBe(false);
  });

  it("is not added by a change to the attributes class when the selection is visible", async () => {
    const { view, rerender } = tempEditor({
      doc: doc(p("foo", img()), hr(), p(img(), "bar")),
    });

    view.dom.focus();

    rerender({ attributes: { class: "spotlight-active" } });

    expect(view.state.selection.visible).toBe(true);
    expect(view.dom.classList.contains("spotlight-active")).toBe(true);
    expect(view.dom.classList.contains(HIDE_SELECTION)).toBe(false);
  });
});

describe("ProseMirror-focused", () => {
  it("survives a change to the attributes class", async () => {
    const { view, rerender } = tempEditor({
      doc: doc(p("foo", img()), hr(), p(img(), "bar")),
    });

    view.dom.focus();

    expect(view.dom.classList.contains(FOCUSED)).toBe(true);

    rerender({ attributes: { class: "spotlight-active" } });

    expect(view.dom.classList.contains("spotlight-active")).toBe(true);
    expect(view.dom.classList.contains(FOCUSED)).toBe(true);
  });

  it("is not re-added by a change to the attributes class after the editor loses focus", async () => {
    const { view, rerender } = tempEditor({
      doc: doc(p("foo", img()), hr(), p(img(), "bar")),
    });

    view.dom.focus();

    view.dom.blur();

    expect(view.dom.classList.contains(FOCUSED)).toBe(false);

    rerender({ attributes: { class: "spotlight-active" } });

    expect(view.dom.classList.contains("spotlight-active")).toBe(true);
    expect(view.dom.classList.contains(FOCUSED)).toBe(false);
  });
});
