import { EditorView } from "prosemirror-view";

import { ReactEditorView } from "../ReactEditorView.js";
import { DOMSelectionRange, contains } from "../dom.js";

import { useEditorEffect } from "./useEditorEffect.js";

export function useRemoveHideSelectionOnSelectionChange(
  isSelectionVisible: boolean
) {
  useEditorEffect(
    (v) => {
      if (isSelectionVisible) return;

      // useEditorEffect always passes a ReactEditorView
      const view = v as ReactEditorView;

      const doc = view.dom.ownerDocument;

      const domSel = view.domSel.readRange();
      const node = domSel.anchorNode,
        offset = domSel.anchorOffset;

      function hideSelectionGuard() {
        if (domSel.anchorNode != node || domSel.anchorOffset != offset) {
          doc.removeEventListener("selectionchange", hideSelectionGuard);
          setTimeout(() => {
            if (!editorOwnsSelection(view) || view.state.selection.visible)
              view.dom.classList.remove("ProseMirror-hideselection");
          }, 20);
        }
      }

      doc.addEventListener("selectionchange", hideSelectionGuard);

      return () => {
        view.dom.ownerDocument.removeEventListener(
          "selectionchange",
          hideSelectionGuard
        );
      };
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
