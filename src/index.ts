/* Copyright (c) The New York Times Company */
"use client";

export { ProseMirror } from "./components/ProseMirror.js";
export { ProseMirrorDoc } from "./components/ProseMirrorDoc.js";
export { reorderSiblings } from "./commands/reorderSiblings.js";
export { useIsComposingIn } from "./hooks/useIsComposingIn.js";
export { useEditorEffect } from "./hooks/useEditorEffect.js";
export { useEditorEventCallback } from "./hooks/useEditorEventCallback.js";
export { useEditorEventListener } from "./hooks/useEditorEventListener.js";
export { useEditorState } from "./hooks/useEditorState.js";
export { useNodePos } from "./hooks/useNodePos.js";
export { useEditorStateSelector } from "./hooks/useEditorStateSelector.js";
export { useStopEvent } from "./hooks/useStopEvent.js";
export { useSelectNode } from "./hooks/useSelectNode.js";
export { useIgnoreMutation } from "./hooks/useIgnoreMutation.js";
export { useIsEditorStatic } from "./hooks/useIsEditorStatic.js";
export { useIsNodeSelected } from "./hooks/useIsNodeSelected.js";
export { reactKeys, type ReactKeysPluginMeta } from "./plugins/reactKeys.js";
export { widget } from "./decorations/ReactWidgetType.js";
export { useMergedDOMRefs } from "./refs.js";

export type { NodeViewComponentProps } from "./components/nodes/NodeViewComponentProps.js";
export type { MarkViewComponentProps } from "./components/marks/MarkViewComponentProps.js";
export type { WidgetViewComponentProps } from "./components/WidgetViewComponentProps.js";

import { PluginKey } from "prosemirror-state";

import {
  type ReactKeysPluginState,
  reactKeysPluginKey as internalPluginKey,
} from "./plugins/reactKeys.js";

const reactKeysPluginKey =
  internalPluginKey as unknown as PluginKey<ReactKeysPluginState>;

export { reactKeysPluginKey, ReactKeysPluginState };
