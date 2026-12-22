import React, {
  ReactNode,
  useContext,
  useMemo,
  useSyncExternalStore,
} from "react";

import {
  EditorStateStore,
  EditorStateStoreContext,
  createEditorStateStore,
} from "../contexts/EditorStateStoreContext.js";
import { useBeforeLayoutEffect } from "../hooks/useBeforeLayoutEffect.js";
import { useClientLayoutEffect } from "../hooks/useClientLayoutEffect.js";
import { useEditorState } from "../hooks/useEditorState.js";

interface RegistrarProps {
  children: ReactNode;
}

export function EditorStateSelectorsRegistrar({ children }: RegistrarProps) {
  const store = useMemo<EditorStateStore>(() => createEditorStateStore(), []);

  return (
    <EditorStateStoreContext.Provider value={store}>
      {children}
    </EditorStateStoreContext.Provider>
  );
}

interface ProviderProps {
  children: JSX.Element | null;
}

export function EditorStateSelectorsProvider({ children }: ProviderProps) {
  const editorState = useEditorState();
  const store = useContext(EditorStateStoreContext);
  if (!store.getCommittedState()) {
    store.commitState(editorState);
  }

  // This _must_ be set during render so that child components
  // get the latest values from their selectors during render,
  // if they happen to render before store.notifyListeners()
  // is called
  store.setRenderingState(editorState);
  // Subscribe the provider _itself_ to the store. This forces
  // React to throw away any render with torn state (which can
  // happen if the render yields, then the microtask below runs,
  // and then the render resumes) without committing or running
  // effects.
  useSyncExternalStore(
    store.subscribe,
    store.getRenderingState,
    store.getRenderingState
  );
  if (editorState !== store.getCommittedState()) {
    // Because we modified a ref during render, we risk leaking
    // the update if React abandons the render. So we also
    // queue a microtask to reset the rendering state to
    // the committed state. If the useBeforeLayoutEffect
    // below has already run because React _didn't_ abandon
    // the render, this is a no-op; otherwise, it wipes up
    // the leak.
    queueMicrotask(() => {
      store.resetRenderingState();
    });
  }

  useBeforeLayoutEffect(() => {
    store.commitState(editorState);
  });

  // This means that we get a double-render whenever the selectors update,
  // but everything is consistent during both renders.
  // Only components with new selector values will render on
  // the second render cycle
  useClientLayoutEffect(() => {
    store.notifyListeners();
  }, [editorState, store]);

  return children;
}
