import { Node } from "prosemirror-model";
import { Decoration, DecorationSource } from "prosemirror-view";
import React, {
  ElementType,
  HTMLProps,
  createElement,
  forwardRef,
  memo,
  useImperativeHandle,
  useMemo,
  useRef,
} from "react";

import { ChildDescriptionsContext } from "../../contexts/ChildDescriptionsContext.js";
import { useEditorStateSelector } from "../../hooks/useEditorStateSelector.js";
import { useIsEditorFocused } from "../../hooks/useIsEditorFocused.js";
import { useNodeViewDescription } from "../../hooks/useNodeViewDescription.js";
import { useRemoveHideSelectionOnSelectionChange } from "../../hooks/useRemoveHideSelectionOnSelectionChange.js";
import { KeyNode } from "../../plugins/reactKeys.js";
import { ChildNodeViews, wrapInDeco } from "../ChildNodeViews.js";

export interface DocNodeViewProps extends Omit<HTMLProps<HTMLElement>, "as"> {
  as?: ElementType;
  node: Node;
  getPos: () => number;
  decorations: readonly Decoration[];
  innerDecorations: DecorationSource;
  keyTree: KeyNode;
  setMount: (mount: HTMLElement | null) => void;
}

export const DocNodeView = memo(
  forwardRef<HTMLElement, DocNodeViewProps>(function DocNodeView(
    {
      as,
      node,
      getPos,
      decorations,
      innerDecorations,
      setMount,
      keyTree,
      ...elementProps
    },
    ref
  ) {
    const innerRef = useRef<HTMLElement>(null);
    useImperativeHandle(ref, () => innerRef.current as HTMLElement);
    useImperativeHandle(setMount, () => innerRef.current as HTMLElement);

    const isSelectionVisible = useEditorStateSelector(
      (state) => state.selection.visible
    );
    const isEditorFocused = useIsEditorFocused();

    useRemoveHideSelectionOnSelectionChange(isSelectionVisible);

    const nodeProps = useMemo(
      () => ({
        node,
        getPos,
        decorations,
        innerDecorations,
        contentDOMRef: innerRef,
      }),
      [node, getPos, decorations, innerDecorations]
    );

    const { childContextValue } = useNodeViewDescription(
      () => innerRef.current,
      () => innerRef.current,
      () => {
        const dom = innerRef.current as HTMLElement;
        return {
          dom,
          contentDOM: dom,
          update() {
            return true;
          },
        };
      },
      nodeProps
    );

    const children = (
      <ChildDescriptionsContext.Provider value={childContextValue}>
        <ChildNodeViews
          getPos={getPos}
          node={node}
          innerDecorations={innerDecorations}
          keyNode={keyTree}
        />
      </ChildDescriptionsContext.Provider>
    );

    const props = {
      ...elementProps,
      suppressContentEditableWarning: true,
      ref: innerRef,
    } satisfies HTMLProps<HTMLElement>;

    const element = as
      ? createElement(as, props, children)
      : createElement("div", props, children);

    const resolvedDecorations = useMemo(() => {
      if (isSelectionVisible && !isEditorFocused) {
        return decorations;
      }

      const result = [...decorations];

      if (!isSelectionVisible) {
        result.push(
          Decoration.node(0, node.nodeSize, {
            class: "ProseMirror-hideselection",
          })
        );
      }
      if (isEditorFocused) {
        result.push(
          Decoration.node(0, node.nodeSize, {
            class: "ProseMirror-focused",
          })
        );
      }

      return result;
    }, [decorations, isEditorFocused, isSelectionVisible, node.nodeSize]);

    return resolvedDecorations.reduce(wrapInDeco, element);
  })
);
