import { useContext } from "react";

import { NodeKeyContext } from "../components/nodes/NodeView.js";
import { reactKeysInternalKey } from "../plugins/reactKeys.js";

import { useEditorStateSelector } from "./useEditorStateSelector.js";

/**
 * Returns true while an IME composition is active directly inside the
 * current node: from the first change that the composition makes to
 * the document, until its DOM has been handed back to React.
 */
export function useIsComposingIn(): boolean {
  const nodeKey = useContext(NodeKeyContext);
  return useEditorStateSelector((state) => {
    const keys = reactKeysInternalKey.getState(state);
    const range = keys?.composition;
    if (!range) return false;
    const $from = state.doc.resolve(range.from);
    return !!$from.depth && keys.keyToPos.get(nodeKey) === $from.before();
  });
}
