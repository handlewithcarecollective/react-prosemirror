import { EditorView } from "prosemirror-view";
import { useRef } from "react";

import { ReactEditorView } from "../ReactEditorView.js";
import { DOMSelectionRange, contains } from "../dom.js";

import { useEditorEffect } from "./useEditorEffect.js";

export function useRemoveHideSelectionOnSelectionChange(
  isSelectionVisible: boolean
) {
  const hideSelectionGuardRef = useRef(() => {
    /* initially noop */
  });

  useEditorEffect(
    (v) => {
      // useEditorEffect always passes a ReactEditorView
      const view = v as ReactEditorView;
      if (!isSelectionVisible) {
        const doc = view.dom.ownerDocument;
        doc.removeEventListener(
          "selectionchange",
          hideSelectionGuardRef.current
        );
        const domSel = view.domSel.readRange();
        const node = domSel.anchorNode,
          offset = domSel.anchorOffset;
        doc.addEventListener(
          "selectionchange",
          (hideSelectionGuardRef.current = () => {
            if (domSel.anchorNode != node || domSel.anchorOffset != offset) {
              doc.removeEventListener(
                "selectionchange",
                hideSelectionGuardRef.current
              );
              setTimeout(() => {
                if (!editorOwnsSelection(view) || view.state.selection.visible)
                  view.dom.classList.remove("ProseMirror-hideselection");
              }, 20);
            }
          })
        );
      }
    },
    [isSelectionVisible]
  );
}

function editorOwnsSelection(view: ReactEditorView) {
  return view.editable
    ? view.hasFocus()
    : hasSelection(view, view.domSel.readRange()) &&
        (!document.activeElement || document.activeElement.contains(view.dom));
}

export function hasSelection(view: EditorView, sel: DOMSelectionRange) {
  if (!sel.anchorNode) return false;
  try {
    // Firefox will raise 'permission denied' errors when accessing
    // properties of `sel.anchorNode` when it's in a generated CSS
    // element.
    return (
      contains(view.dom, sel.anchorNode) &&
      (view.editable || contains(view.dom, sel.focusNode))
    );
  } catch (_) {
    return false;
  }
}
