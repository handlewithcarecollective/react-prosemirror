import { Fragment, Slice } from "prosemirror-model";
import { Plugin, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";

import { ReactEditorView } from "../ReactEditorView.js";
import { browser } from "../browser.js";
import { CursorWrapper } from "../components/CursorWrapper.js";
import { widget } from "../decorations/ReactWidgetType.js";

import { reactKeysPluginKey } from "./reactKeys.js";

// Taken from https://github.com/ProseMirror/prosemirror-gapcursor/blob/master/src/index.ts#L67-L84
// This is a hack that, when a composition starts while a gap cursor
// is active, quickly creates an inline context for the composition to
// happen in, to avoid it being aborted by the DOM selection being
// moved into a valid position.
//
// We can't rely on the actual hack from prosemirror-gapcursor, because
// it happens too late. We start observing the DOM that's being composed
// in during compositionstart, but the gapcursor hack runs in beforeinput
// (after compositionstart).
function handleGapCursorComposition(view: EditorView) {
  // @ts-expect-error Internal property - jsonID
  if (!(view.state.selection.jsonID === "gapcursor")) {
    return;
  }
  const { $from } = view.state.selection;
  const insert = $from.parent
    .contentMatchAt($from.index())
    // All schemas _must_ have a text node type
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    .findWrapping(view.state.schema.nodes.text!);
  if (!insert) return;

  let fragment = Fragment.empty;
  for (let i = insert.length - 1; i >= 0; i--) {
    fragment = Fragment.from(
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      insert[i]!.createAndFill(null, fragment)
    );
  }
  const tr = view.state.tr.replace(
    $from.pos,
    $from.pos,
    new Slice(fragment, 0, 0)
  );
  tr.setSelection(TextSelection.near(tr.doc.resolve($from.pos + 1)));
  view.dispatch(tr);
}

function endComposition(view: ReactEditorView, immediate = false) {
  view.input.composing = false;
  view.input.compositionEndedAt = Date.now();
  // Changes that the browser makes right as the composition ends
  // still belong to it.
  view.input.compositionPendingChanges = view.input.compositionID;
  view.input.compositionNode = null;
  view.input.compositionNodes = [];
  view.input.compositionID++;

  if (immediate) view.composition.finish();
  else view.composition.end();

  view.input.compositionPendingChanges = 0;
}

/**
 * Starts and ends IME compositions. What happens to the DOM in
 * between is the `CompositionTracker`'s business.
 */
export function compositionPlugin() {
  return new Plugin({
    props: {
      handleDOMEvents: {
        compositionstart(view) {
          if (!(view instanceof ReactEditorView)) return false;

          // If the previous composition hasn't been cleaned up yet, do
          // so before the browser starts changing the DOM for this one.
          view.composition.finish();

          const storedMarks = view.state.selection.empty
            ? view.state.storedMarks
            : view.state.storedMarks ??
              (view.state.selection instanceof TextSelection
                ? view.state.selection.$from.marksAcross(
                    view.state.selection.$to
                  )
                : null);

          view.dispatch(
            view.state.tr.deleteSelection().setStoredMarks(storedMarks)
          );

          handleGapCursorComposition(view);
          const { selection } = view.state;

          const tr = view.state.tr.delete(selection.from, selection.to);
          const $from = tr.doc.resolve(tr.mapping.map(selection.from));
          const isEmptyTextblock =
            $from.parent.isTextblock && $from.parent.childCount === 0;

          if (storedMarks != null || (browser.safari && isEmptyTextblock)) {
            view.dispatch(
              view.state.tr.setMeta(reactKeysPluginKey, {
                cursorWrapper: widget(
                  view.state.selection.from,
                  CursorWrapper,
                  {
                    key: "cursor-wrapper",
                    ...(storedMarks !== null && { marks: storedMarks }),
                    side: 0,
                    raw: true,
                  }
                ),
              })
            );
            // Pin the DOM cursor to PM's canonical position before the IME
            // captures wherever the browser happened to leave it. Without this,
            // a cursor at a mark boundary lands in either the left or right text
            // node depending on the user's last navigation direction, and the
            // IME composes into whichever one it found.
          } else if (view.state.selection.empty && view.domSelection()) {
            view.domSel.sync(true);
          }

          // The DOM that holds the content that the composition is
          // happening in. The browser is going to change it, and we
          // need to know how. (Whatever else the node's view renders
          // around its content is none of the composition's business.)
          const $pos = view.state.selection.$from;
          const contentDOM = $pos.depth
            ? view.docView.descAt($pos.before())?.contentDOM
            : view.dom;
          if (!contentDOM) return false;

          view.input.composing = true;
          view.composition.start(contentDOM);

          return true;
        },
        compositionupdate() {
          return true;
        },
        compositionend(view) {
          if (!(view instanceof ReactEditorView)) return false;
          if (!view.composing && !view.composition.active) return false;

          endComposition(view);
          return true;
        },
        contextmenu(view) {
          if (!(view instanceof ReactEditorView)) return false;
          if (!view.composing && !view.composition.active) return false;

          endComposition(view, true);
          return false;
        },
        mousedown(view) {
          if (!(view instanceof ReactEditorView)) return false;
          if (!view.composing && !view.composition.active) return false;

          endComposition(view, true);
          return false;
        },
        touchstart(view) {
          if (!(view instanceof ReactEditorView)) return false;
          if (!view.composing && !view.composition.active) return false;

          endComposition(view, true);
          return false;
        },
      },
    },
  });
}
