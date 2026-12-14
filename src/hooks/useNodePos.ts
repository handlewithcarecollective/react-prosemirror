import { useContext } from "react";

import { NodeKeyContext } from "../components/nodes/NodeView.js";
import { reactKeysPluginKey } from "../plugins/reactKeys.js";

import { useEditorState } from "./useEditorState.js";

/**
 * Get this node's current position in the document.
 *
 * Using this hook will subscribe this node to the
 * EditorState, which means that it will be re-rendered
 * on every EditorState update. This may have performance
 * implications for large documents.
 */
export function useNodePos() {
  const state = useEditorState();
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  const { keyToPos } = reactKeysPluginKey.getState(state)!;
  const key = useContext(NodeKeyContext);
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  return keyToPos.get(key)!;
}
