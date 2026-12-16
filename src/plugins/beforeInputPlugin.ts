import { Fragment, Mark, Slice } from "prosemirror-model";
import { Plugin, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";

import { ReactEditorView } from "../ReactEditorView.js";
import { browser } from "../browser.js";
import { CursorWrapper } from "../components/CursorWrapper.js";
import { widget } from "../decorations/ReactWidgetType.js";
import { DOMNode } from "../dom.js";
import {
  CompositionViewDesc,
  TextViewDesc,
  findTextInFragment,
} from "../viewdesc.js";

import { reactKeysPluginKey } from "./reactKeys.js";

function insertText(
  view: EditorView,
  eventData: string | null,
  options: {
    from?: number;
    to?: number;
    bust?: boolean;
    marks?: readonly Mark[] | null;
  } = {}
) {
  if (eventData === null) return false;

  const from = options.from ?? view.state.selection.from;
  const to = options.to ?? view.state.selection.to;

  if (
    view.someProp("handleTextInput", (f) =>
      f(view, from, to, eventData, () =>
        view.state.tr.insertText(eventData, from, to)
      )
    )
  ) {
    return true;
  }

  const { tr } = view.state;
  if (options.marks) tr.ensureMarks(options.marks);

  tr.insertText(eventData, from, to);

  view.dispatch(tr);
  return true;
}

// Taken from https://github.com/ProseMirror/prosemirror-gapcursor/blob/master/src/index.ts#L67-L84
// This is a hack that, when a composition starts while a gap cursor
// is active, quickly creates an inline context for the composition to
// happen in, to avoid it being aborted by the DOM selection being
// moved into a valid position.
//
// We can't rely on the actual hack from prosemirror-gapcursor, because
// it happens too late. We snapshot the DOM during compositionstart, but
// the gapcursor hack runs in beforeinput (after compositionstart).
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

const observeOptions = {
  childList: true,
  characterData: true,
  characterDataOldValue: true,
  attributes: true,
  attributeOldValue: true,
  subtree: true,
};

/**
 * Undo a list of DOM mutations, restoring the DOM to the state it
 * was in before the first of them was made.
 */
function revertMutations(records: MutationRecord[]) {
  for (let i = records.length - 1; i >= 0; i--) {
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const record = records[i]!;
    const target = record.target;

    if (record.type === "characterData") {
      target.nodeValue = record.oldValue;
      continue;
    }

    if (record.type === "attributes") {
      if (!(target instanceof Element) || record.attributeName === null) {
        continue;
      }
      if (record.oldValue === null) {
        target.removeAttributeNS(
          record.attributeNamespace,
          record.attributeName
        );
      } else {
        target.setAttributeNS(
          record.attributeNamespace,
          record.attributeName,
          record.oldValue
        );
      }
      continue;
    }

    for (const added of record.addedNodes) {
      if (added.parentNode === target) target.removeChild(added);
    }
    const before =
      record.nextSibling?.parentNode === target ? record.nextSibling : null;
    for (const removed of record.removedNodes) {
      target.insertBefore(removed, before);
    }
  }
}

export function beforeInputPlugin() {
  let observer: MutationObserver | null = null;
  let preCompositionSnapshot: Fragment | null = null;

  // Chrome on Android dispatches deleteContentBackward beforeinput events
  // that claim to be cancelable, but for which preventDefault() does
  // nothing: the browser goes on to mutate the DOM and dispatch an input
  // event regardless (https://issues.chromium.org/issues/528500162). This
  // happens, for example, when GBoard replaces a word with a suggestion.
  //
  // We've already applied the deletion to the editor state (and React has
  // already updated the DOM to match) by the time the browser makes its own
  // change, so anything that it does to the DOM is unwanted, and leaves the
  // DOM out of sync with what React believes it rendered. To work around
  // this, we watch for mutations made between the beforeinput event and the
  // corresponding input event, and revert them.
  //
  // Only the browser's own mutations may be reverted. Other beforeinput
  // listeners that run after ours, and microtasks queued while handling the
  // event, can cause React to re-render parts of the editor (for example, a
  // node view component with local state), and undoing those would corrupt
  // React's view of the DOM. The last script to run before the browser's
  // default action is the microtask checkpoint that follows the final
  // listener, so we discard everything recorded up to a microtask queued
  // from a listener on the window, which is the last stop for the event.
  let uncancelableDelete: {
    observer: MutationObserver;
    records: MutationRecord[];
    timeout: ReturnType<typeof setTimeout>;
    win: Window | null;
    onWindowBeforeInput: () => void;
  } | null = null;

  function stopWatchingUncancelableDelete() {
    if (!uncancelableDelete) return;
    const { observer, timeout, win, onWindowBeforeInput } = uncancelableDelete;
    observer.disconnect();
    clearTimeout(timeout);
    win?.removeEventListener("beforeinput", onWindowBeforeInput);
    uncancelableDelete = null;
  }

  function takeUncancelableDeleteRecords() {
    if (!uncancelableDelete) return [];
    const { observer, records } = uncancelableDelete;
    uncancelableDelete.records = [];
    return [...records, ...observer.takeRecords()];
  }

  function watchUncancelableDelete(view: ReactEditorView) {
    stopWatchingUncancelableDelete();
    const mutationObserver = new MutationObserver((records) => {
      watching.records.push(...records);
    });
    mutationObserver.observe(view.dom, observeOptions);

    const watching = {
      observer: mutationObserver,
      records: [] as MutationRecord[],
      // If the browser respected preventDefault(), there won't be an
      // input event. The default action and the input event are both
      // synchronous with the beforeinput event, so if we haven't seen
      // one by the next task, it's not coming.
      timeout: setTimeout(stopWatchingUncancelableDelete, 0),
      win: view.dom.ownerDocument.defaultView,
      onWindowBeforeInput() {
        queueMicrotask(() => {
          if (uncancelableDelete !== watching) return;
          takeUncancelableDeleteRecords();
        });
      },
    };
    uncancelableDelete = watching;

    // If something stops the event from propagating this far, we
    // fall back to only discarding the mutations from editor updates
    // (see the plugin view below).
    watching.win?.addEventListener(
      "beforeinput",
      watching.onWindowBeforeInput,
      {
        once: true,
      }
    );
  }

  function teardownComposition(view: ReactEditorView) {
    view.input.composing = false;

    if (observer) {
      if (
        view.input.compositionNode &&
        view.dom.contains(view.input.compositionNode)
      ) {
        view.domObserver.queue.push(...observer.takeRecords());
        view.domObserver.flush();
      } else {
        const freezeFrom = reactKeysPluginKey.getState(view.state)?.freezeFrom;
        const frozenNode =
          freezeFrom == null ? null : view.state.doc.nodeAt(freezeFrom);

        if (
          freezeFrom != null &&
          frozenNode != null &&
          preCompositionSnapshot
        ) {
          // This is a little hacky — it only works because we always abort
          // compositions if the node after freezeFrom changes, so we can
          // be sure that if a composition was canceled by the user/browser,
          // the content hasn't changed since the composition started
          view.dispatch(
            view.state.tr.replaceWith(
              freezeFrom + 1,
              freezeFrom + 1 + frozenNode.content.size,
              preCompositionSnapshot
            )
          );
        }
      }
      observer.disconnect();
      observer = null;
    }

    view.input.compositionEndedAt = Date.now();
    view.input.compositionNode = null;
    view.input.compositionNodes = [];
    view.input.compositionID++;
  }

  function teardownCompositionAndUnfreeze(view: ReactEditorView) {
    teardownComposition(view);
    view.dispatch(
      view.state.tr.setMeta(reactKeysPluginKey, {
        cursorWrapper: null,
        freezeFrom: null,
      })
    );
  }

  return new Plugin({
    view() {
      return {
        update(view) {
          if (!(view instanceof ReactEditorView)) return;
          const frozen =
            reactKeysPluginKey.getState(view.state)?.freezeFrom != null;

          if (observer && view.composing && !frozen) {
            teardownComposition(view);
          }

          // Any mutations recorded up to this point were made by
          // React while rendering this update, not by the browser,
          // so clear them
          takeUncancelableDeleteRecords();
        },
        destroy() {
          stopWatchingUncancelableDelete();
        },
      };
    },
    props: {
      handleDOMEvents: {
        compositionstart(view) {
          if (!(view instanceof ReactEditorView)) return false;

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

          const freezeFrom = view.state.selection.$from.before();

          view.dispatch(
            view.state.tr.setMeta(reactKeysPluginKey, {
              freezeFrom,
            })
          );

          const frozenDom = view.nodeDOM(freezeFrom);
          if (!frozenDom) {
            view.dispatch(
              view.state.tr.setMeta(reactKeysPluginKey, {
                cursorWrapper: null,
                freezeFrom: null,
              })
            );
            return false;
          }

          preCompositionSnapshot =
            view.state.doc.nodeAt(freezeFrom)?.content ?? null;

          view.input.composing = true;

          observer = new MutationObserver((records) => {
            if (reactKeysPluginKey.getState(view.state)?.freezeFrom == null) {
              return;
            }
            view.domObserver.queue.push(...records);
            view.domObserver.flush();
            syncCompositionViewDescs(view);
          });

          observer.observe(frozenDom, observeOptions);

          return true;
        },
        compositionupdate() {
          return true;
        },
        compositionend(view) {
          if (!(view instanceof ReactEditorView)) return false;
          if (!view.composing) return false;

          teardownCompositionAndUnfreeze(view);
          return true;
        },
        contextmenu(view) {
          if (!(view instanceof ReactEditorView)) return false;
          if (!view.composing) return false;

          teardownCompositionAndUnfreeze(view);
          return false;
        },
        mousedown(view) {
          if (!(view instanceof ReactEditorView)) return false;
          if (!view.composing) return false;

          teardownCompositionAndUnfreeze(view);
          return false;
        },
        touchstart(view) {
          if (!(view instanceof ReactEditorView)) return false;
          if (!view.composing) return false;

          teardownCompositionAndUnfreeze(view);
          return false;
        },
        input(view, event) {
          if (!uncancelableDelete) return false;

          const records = takeUncancelableDeleteRecords();
          stopWatchingUncancelableDelete();

          if (
            !(view instanceof ReactEditorView) ||
            (event as InputEvent).inputType !== "deleteContentBackward" ||
            !records.length
          ) {
            return false;
          }

          revertMutations(records);
          // The browser will also have moved the DOM selection
          view.domSel.sync(true);
          return false;
        },
        beforeinput(view, event) {
          stopWatchingUncancelableDelete();
          if (event.inputType !== "insertFromComposition") {
            event.preventDefault();
          }
          switch (event.inputType) {
            case "insertParagraph":
            case "insertLineBreak": {
              // ProseMirror-view has a hack that runs the Enter event handlers
              // on iOS, to avoid a bug in Safari with calling event.preventDefault() on
              // Enter events.
              //
              // We want to prevent that hack, because we run the Enter event handlers
              // here, where there is no such bug. So we set this flag, which prosemirror-view
              // uses to check whether it should run the deferred event handlers.
              (view as ReactEditorView).input.lastIOSEnter = 0;

              // Fire a synthetic keydown event to trigger ProseMirror's keymap
              const keyEvent = new KeyboardEvent("keydown", {
                bubbles: true,
                cancelable: true,
                key: "Enter",
                code: "Enter",
                keyCode: 13,
                shiftKey: event.inputType === "insertLineBreak",
              });

              // Use someProp to directly call ProseMirror handlers
              return (
                view.someProp("handleKeyDown", (f) => f(view, keyEvent)) ??
                false
              );
            }
            case "insertReplacementText": {
              const ranges = event.getTargetRanges();
              event.dataTransfer?.items[0]?.getAsString((data) => {
                for (const range of ranges) {
                  const from = view.posAtDOM(
                    range.startContainer,
                    range.startOffset,
                    1
                  );
                  const to = view.posAtDOM(
                    range.endContainer,
                    range.endOffset,
                    1
                  );
                  insertText(view, data, { from, to });
                }
              });
              break;
            }
            case "insertText": {
              const ranges = event.getTargetRanges();
              if (
                ranges.length === 0 ||
                (ranges.length === 1 && ranges[0] && ranges[0].collapsed)
              ) {
                insertText(view, event.data);
              } else {
                for (const range of ranges) {
                  const from = view.posAtDOM(
                    range.startContainer,
                    range.startOffset,
                    1
                  );
                  const to = view.posAtDOM(
                    range.endContainer,
                    range.endOffset,
                    1
                  );
                  insertText(view, event.data, { from, to });
                }
              }
              break;
            }
            case "deleteWordBackward":
            case "deleteHardLineBackward":
            case "deleteSoftLineBackward":
            case "deleteContentBackward":
            case "deleteWordForward":
            case "deleteHardLineForward":
            case "deleteSoftLineForward":
            case "deleteContentForward":
            case "deleteContent": {
              const targetRanges = event.getTargetRanges();
              const { tr } = view.state;
              for (const range of targetRanges) {
                const start = view.posAtDOM(
                  range.startContainer,
                  range.startOffset
                );
                const end = view.posAtDOM(range.endContainer, range.endOffset);
                const { doc } = view.state;

                const marks = doc.resolve(start).marksAcross(doc.resolve(end));

                tr.delete(start, end);

                if (marks) {
                  tr.ensureMarks(marks);
                }
              }
              view.dispatch(tr);

              if (
                browser.android &&
                event.inputType === "deleteContentBackward" &&
                view instanceof ReactEditorView &&
                // During a composition, the browser owns the DOM in the
                // composing block, and we read its changes back into the
                // state, so there's nothing to revert.
                !view.composing
              ) {
                watchUncancelableDelete(view);
              }
              break;
            }
            default: {
              break;
            }
          }
          return true;
        },
      },
    },
  });
}

function syncCompositionViewDescs(view: ReactEditorView) {
  const compositionNode = view.domObserver.lastChangedTextNode;
  if (!compositionNode) return;

  const freezeFrom = reactKeysPluginKey.getState(view.state)?.freezeFrom;
  if (freezeFrom == null) return;

  const compositionBlock = view.state.doc.nodeAt(freezeFrom);
  if (!compositionBlock) return;

  const compositionBlockDesc = view.docView.descAt(freezeFrom);
  if (!compositionBlockDesc) return;

  const desc = view.docView.nearestDesc(compositionNode);

  compositionBlockDesc.node = compositionBlock;

  if (desc instanceof TextViewDesc) {
    if (
      compositionNode.nodeValue &&
      desc.node.text !== compositionNode.nodeValue
    ) {
      desc.node = view.state.schema.text(
        compositionNode.nodeValue,
        desc.node.marks
      );
      desc.nodeDOM = compositionNode;
      compositionNode.pmViewDesc = desc;
    }
    return;
  }

  if (desc instanceof CompositionViewDesc) {
    if (
      compositionNode.nodeValue != null &&
      desc.text !== compositionNode.nodeValue
    ) {
      desc.dom = compositionNode;
      desc.textDOM = compositionNode;
      desc.text = compositionNode.nodeValue;
      compositionNode.pmViewDesc = desc;
    }
    return;
  }

  const parentDesc = desc?.contentDOM ? desc : compositionBlockDesc;

  const children = parentDesc.children;

  // Drop any text or composition desc in this container whose DOM the
  // IME has detached. This covers two cases: a TextViewDesc the IME subsumed
  // into the composition node, and (on Safari, which replaces the whole text
  // node on each composition update) any orphaned composition view
  // desc(s) left over from the previous composition steps.
  for (let i = children.length - 1; i >= 0; i--) {
    const c = children[i];
    if (!(c instanceof TextViewDesc) && !(c instanceof CompositionViewDesc)) {
      continue;
    }
    const dom = c.dom;
    if (view.dom.contains(dom)) continue;
    children.splice(i, 1);
  }

  const contentStart = freezeFrom + 1;
  const { from, to } = view.state.selection;
  const textPos = findTextInFragment(
    compositionBlock.content,
    compositionNode.nodeValue ?? "",
    from - contentStart,
    to - contentStart
  );
  if (textPos < 0) return;
  const startPos = contentStart + textPos;

  let topDOM: DOMNode = compositionNode;
  while (topDOM.parentNode && topDOM.parentNode !== parentDesc.contentDOM) {
    topDOM = topDOM.parentNode;
  }

  const insertIndex =
    children.findLastIndex((c) => c.posBefore <= startPos) + 1;
  children.splice(
    insertIndex,
    0,
    new CompositionViewDesc(
      parentDesc,
      () => startPos,
      topDOM,
      compositionNode,
      compositionNode.nodeValue ?? ""
    )
  );
}
