import { useContext, useState } from "react";

import { NodeKeyContext } from "../components/nodes/NodeView.js";
import { reactKeysPluginKey, useEditorEventListener } from "../index.js";

/**
 * Returns true while an IME composition is active inside the current node.
 */
export function useIsComposingIn(): boolean {
  const [isComposing, setIsComposing] = useState(false);
  const nodeKey = useContext(NodeKeyContext);
  useEditorEventListener("compositionstart", (view) => {
    const compositionRoot = view.state.selection.$from.before();
    const pos = reactKeysPluginKey.getState(view.state)?.keyToPos.get(nodeKey);
    setIsComposing(compositionRoot === pos);
  });

  useEditorEventListener("compositionend", () => {
    setIsComposing(false);
  });

  return isComposing;
}
