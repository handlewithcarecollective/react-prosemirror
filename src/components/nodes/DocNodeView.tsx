import { Node } from "prosemirror-model";
import { Decoration, DecorationSource } from "prosemirror-view";
import React, {
  ElementType,
  HTMLProps,
  createElement,
  forwardRef,
  memo,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";

import { ChildDescriptionsContext } from "../../contexts/ChildDescriptionsContext.js";
import { useNodeViewDescription } from "../../hooks/useNodeViewDescription.js";
import { ChildNodeViews, wrapInDeco } from "../ChildNodeViews.js";

export interface DocNodeViewProps extends Omit<HTMLProps<HTMLElement>, "as"> {
  as?: ElementType;
  node: Node;
  getPos: () => number;
  decorations: readonly Decoration[];
  innerDecorations: DecorationSource;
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
      ...elementProps
    },
    ref
  ) {
    const innerRef = useRef<HTMLElement>(null);
    useImperativeHandle(ref, () => innerRef.current as HTMLElement);
    useImperativeHandle(setMount, () => innerRef.current as HTMLElement);

    const [hideSelection, setHideSelection] = useState(false);
    const [focused, setFocused] = useState(false);

    // Persist ProseMirror-hideselection and ProseMirror-focused
    // in React state so that they don't get blown away by re-renders
    // that update the className prop
    useEffect(() => {
      if (!innerRef.current) return;

      function syncPmClassNames() {
        if (!innerRef.current) return;
        setHideSelection(
          innerRef.current.classList.contains("ProseMirror-hideselection")
        );
        setFocused(innerRef.current.classList.contains("ProseMirror-focused"));
      }

      const observer = new MutationObserver((mutations) => {
        if (!innerRef.current) return;
        if (
          !mutations.some(
            (mut) => mut.type === "attributes" && mut.attributeName === "class"
          )
        ) {
          return;
        }

        syncPmClassNames();
      });

      syncPmClassNames();

      observer.observe(innerRef.current, {
        attributes: true,
      });

      return () => {
        observer.disconnect();
      };
    }, []);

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
      if (!hideSelection && !focused) return decorations;

      const result = [...decorations];
      if (hideSelection) {
        result.push(
          Decoration.node(0, node.nodeSize, {
            class: "ProseMirror-hideselection",
          })
        );
      }
      if (focused) {
        result.push(
          Decoration.node(0, node.nodeSize, {
            class: "ProseMirror-focused",
          })
        );
      }

      return result;
    }, [hideSelection, focused, decorations, node.nodeSize]);

    return resolvedDecorations.reduce(wrapInDeco, element);
  })
);
