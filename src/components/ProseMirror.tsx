import { EditorState } from "prosemirror-state";
import React, {
  Component,
  ComponentType,
  ReactNode,
  useMemo,
  useState,
} from "react";

import { AbstractEditorView } from "../AbstractEditorView.js";
import {
  ReactEditorView,
  buildNodeViews,
  changedNodeViews,
} from "../ReactEditorView.js";
import { StaticEditorView } from "../StaticEditorView.js";
import {
  ChildDescriptionsContext,
  ChildDescriptionsContextValue,
} from "../contexts/ChildDescriptionsContext.js";
import { EditorContext } from "../contexts/EditorContext.js";
import { EditorStateContext } from "../contexts/EditorStateContext.js";
import {
  NodeViewContext,
  NodeViewContextValue,
} from "../contexts/NodeViewContext.js";
import { computeDocDeco } from "../decorations/computeDocDeco.js";
import { viewDecorations } from "../decorations/viewDecorations.js";
import { UseEditorOptions, useEditor } from "../hooks/useEditor.js";
import { reactKeysInternalKey } from "../plugins/reactKeys.js";

import {
  EditorStateSelectorsProvider,
  EditorStateSelectorsRegistrar,
} from "./EditorStateSelectorsProvider.js";
import { LayoutGroup } from "./LayoutGroup.js";
import {
  DocNodeViewContext,
  DocNodeViewContextValue,
} from "./ProseMirrorDoc.js";
import { MarkViewComponentProps } from "./marks/MarkViewComponentProps.js";
import { NodeViewComponentProps } from "./nodes/NodeViewComponentProps.js";

function getPos() {
  return -1;
}

const rootChildDescriptionsContextValue = {
  parentRef: { current: undefined },
  siblingsRef: {
    current: [],
  },
} satisfies ChildDescriptionsContextValue;

export type Props = UseEditorOptions & {
  children?: ReactNode;
  nodeViewComponents?: {
    [nodeType: string]: ComponentType<NodeViewComponentProps>;
  };
  markViewComponents?: {
    [markType: string]: ComponentType<MarkViewComponentProps>;
  };
};

/**
 * Gives the composition tracker a chance to look at the DOM right
 * before React starts mutating it. Only class components can run code
 * at that point in a commit.
 */
class BeforeCommit extends Component<{
  view: AbstractEditorView;
  state: EditorState;
  children: ReactNode;
}> {
  getSnapshotBeforeUpdate() {
    const { view } = this.props;
    if (view instanceof ReactEditorView) view.composition.beforeCommit();
    return null;
  }

  componentDidUpdate() {
    // Required by React when getSnapshotBeforeUpdate is defined
  }

  render() {
    return this.props.children;
  }
}

function ProseMirrorInner({
  children,
  nodeViewComponents,
  markViewComponents,
  ...props
}: Props) {
  const [mount, setMount] = useState<HTMLElement | null>(null);

  const { editor, state, directEditorProps } = useEditor(mount, props);
  const isHydrated = editor.view instanceof ReactEditorView;

  const staticView = new StaticEditorView(directEditorProps);

  const editable =
    isHydrated && !staticView.someProp("editable", (f) => f(state) === false);

  const nextNodeViews = isHydrated
    ? buildNodeViews(staticView)
    : editor.view.nodeViews;

  const nodeViewConstructors = changedNodeViews(
    editor.view.nodeViews,
    nextNodeViews
  )
    ? nextNodeViews
    : editor.view.nodeViews;

  const nodeViewContextValue = useMemo<NodeViewContextValue>(() => {
    return {
      components: { ...nodeViewComponents, ...markViewComponents },
      constructors: nodeViewConstructors,
    };
  }, [markViewComponents, nodeViewComponents, nodeViewConstructors]);

  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  const keyTree = reactKeysInternalKey.getState(state)!.keyTree;

  const node = state.doc;
  const decorations = computeDocDeco(editor.view, staticView, editable);
  const innerDecorations = viewDecorations(editor.view, staticView);
  const isSelectionVisible = state.selection.visible;
  const docNodeViewContextValue = useMemo<DocNodeViewContextValue>(
    () => ({
      setMount,
      node,
      getPos,
      decorations,
      innerDecorations,
      isSelectionVisible,
      keyTree,
    }),
    [node, decorations, innerDecorations, isSelectionVisible, keyTree]
  );

  return (
    <EditorContext.Provider value={editor}>
      <EditorStateContext.Provider value={state}>
        <EditorStateSelectorsProvider>
          <NodeViewContext.Provider value={nodeViewContextValue}>
            <ChildDescriptionsContext.Provider
              value={rootChildDescriptionsContextValue}
            >
              <DocNodeViewContext.Provider value={docNodeViewContextValue}>
                <BeforeCommit view={editor.view} state={state}>
                  {children}
                </BeforeCommit>
              </DocNodeViewContext.Provider>
            </ChildDescriptionsContext.Provider>
          </NodeViewContext.Provider>
        </EditorStateSelectorsProvider>
      </EditorStateContext.Provider>
    </EditorContext.Provider>
  );
}

export function ProseMirror(props: Props) {
  return (
    <LayoutGroup>
      <EditorStateSelectorsRegistrar>
        <ProseMirrorInner {...props} />
      </EditorStateSelectorsRegistrar>
    </LayoutGroup>
  );
}
