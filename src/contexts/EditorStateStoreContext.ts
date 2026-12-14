import { EditorState } from "prosemirror-state";
import { createContext } from "react";

export interface EditorStateStore {
  getRenderingState: () => EditorState;
  getCommittedState: () => EditorState;
  subscribe: (listener: () => void) => () => void;
  setRenderingState: (state: EditorState) => void;
  resetRenderingState: () => void;
  commitState: (state: EditorState) => void;
  notifyListeners: () => void;
}

export function createEditorStateStore(): EditorStateStore {
  let renderingState: EditorState = null as unknown as EditorState;
  let committedState: EditorState = null as unknown as EditorState;
  let pendingNotify = false;
  const listeners = new Set<() => void>();

  return {
    getRenderingState: () => renderingState,
    getCommittedState: () => committedState,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setRenderingState: (newState) => {
      renderingState = newState;
    },
    resetRenderingState: () => {
      renderingState = committedState;
    },
    commitState: (newState) => {
      if (committedState !== newState) {
        pendingNotify = true;
      }
      committedState = newState;
      renderingState = newState;
    },
    notifyListeners: () => {
      if (pendingNotify) {
        pendingNotify = false;
        listeners.forEach((l) => l());
      }
    },
  };
}

export const EditorStateStoreContext = createContext<EditorStateStore>(
  null as unknown as EditorStateStore
);
