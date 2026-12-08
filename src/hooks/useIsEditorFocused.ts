import { useState } from "react";

import { useEditorEffect } from "./useEditorEffect.js";

export function useIsEditorFocused(): boolean {
  const [isFocused, setIsFocused] = useState(false);

  useEditorEffect((view) => {
    const dom = view.dom;
    setIsFocused(dom === document.activeElement);

    function handleFocus() {
      setIsFocused(true);
    }

    function handleBlur() {
      setIsFocused(false);
    }

    dom.addEventListener("focus", handleFocus);
    dom.addEventListener("blur", handleBlur);

    return () => {
      dom.removeEventListener("focus", handleFocus);
      dom.removeEventListener("blur", handleBlur);
    };
  }, []);

  return isFocused;
}
