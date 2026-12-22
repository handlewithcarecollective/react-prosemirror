import { useContext } from "react";

import { NodeKeyContext } from "../components/nodes/NodeView.js";
import { reactKeysPluginKey } from "../plugins/reactKeys.js";

import { useEditorStateSelector } from "./useEditorStateSelector.js";

/**
 * Get this node's current position in the document.
 *
 * Using this hook will cause the component to re-render
 * whenever its position changes.
 */
export function useNodePos() {
  const key = useContext(NodeKeyContext);
  return useEditorStateSelector((state) => {
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const { keyToPos } = reactKeysPluginKey.getState(state)!;
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    return keyToPos.get(key)!;
  });
}
