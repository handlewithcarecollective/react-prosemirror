import { NodeViewConstructor } from "prosemirror-view";
import { useCallback, useContext, useMemo, useRef } from "react";

import { ReactEditorView } from "../ReactEditorView.js";
import { NodeViewComponentProps } from "../components/nodes/NodeViewComponentProps.js";
import { ChildDescriptionsContext } from "../contexts/ChildDescriptionsContext.js";
import { EditorContext } from "../contexts/EditorContext.js";
import {
  NodeViewDesc,
  ReactNodeViewDesc,
  ViewDesc,
  sortViewDescs,
} from "../viewdesc.js";

import { useClientLayoutEffect } from "./useClientLayoutEffect.js";
import { useEffectEvent } from "./useEffectEvent.js";

type Props = Omit<NodeViewComponentProps["nodeProps"], "contentDOMRef">;

export function useNodeViewDescription(
  getDOM: () => HTMLElement | null,
  getContentDOM: (
    nodeView: { contentDOM?: HTMLElement | null } | null
  ) => HTMLElement | null,
  constructor: NodeViewConstructor,
  props: Props
) {
  const mountedRef = useRef(false);
  const { view } = useContext(EditorContext);
  const { parentRef, siblingsRef } = useContext(ChildDescriptionsContext);
  const contentDOMRef = useRef<HTMLElement | null>(null);

  const viewDescRef = useRef<NodeViewDesc | undefined>();
  const childrenRef = useRef<ViewDesc[]>([]);

  const create = useEffectEvent(() => {
    if (!(view instanceof ReactEditorView)) {
      return;
    }

    const dom = getDOM();
    if (!dom) {
      return;
    }

    const { node, getPos, decorations, innerDecorations } = props;
    const nodeView = constructor(
      node,
      view,
      getPos,
      decorations,
      innerDecorations
    );
    if (!nodeView) {
      return;
    }

    const parent = parentRef.current;
    const children = childrenRef.current;

    const contentDOM = getContentDOM(nodeView);
    const nodeDOM = nodeView.dom;

    const viewDesc = new ReactNodeViewDesc(
      parent,
      children,
      getPos,
      node,
      decorations,
      innerDecorations,
      dom,
      contentDOM,
      nodeDOM,
      nodeView
    );

    for (const child of children) {
      child.parent = viewDesc;
    }

    const siblings = siblingsRef.current;

    if (!siblings.includes(viewDesc)) {
      siblings.push(viewDesc);
    }
    siblings.sort(sortViewDescs);

    contentDOMRef.current = getContentDOM(nodeView);

    return viewDesc;
  });

  const update = useEffectEvent(() => {
    if (!(view instanceof ReactEditorView)) {
      return false;
    }

    const viewDesc = viewDescRef.current;
    if (!viewDesc) {
      return false;
    }

    const dom = getDOM();
    if (!dom || dom !== viewDesc.dom) {
      return false;
    }

    const contentDOM = getContentDOM(viewDesc);
    if (contentDOM !== viewDesc.contentDOM) {
      return false;
    }

    if (!dom.contains(viewDesc.nodeDOM)) {
      return false;
    }

    const { node, decorations, innerDecorations, getPos } = props;
    return (
      viewDesc.matchesNode(node, decorations, innerDecorations) ||
      viewDesc.update(node, decorations, innerDecorations, view, getPos())
    );
  });

  const destroy = useEffectEvent(() => {
    const viewDesc = viewDescRef.current;
    if (!viewDesc) {
      return;
    }

    viewDescRef.current = undefined;
    viewDesc.destroy();

    const siblings = siblingsRef.current;

    if (siblings.includes(viewDesc)) {
      const index = siblings.indexOf(viewDesc);
      siblings.splice(index, 1);
    }

    contentDOMRef.current = null;
  });

  useClientLayoutEffect(() => {
    mountedRef.current = true;
    viewDescRef.current = create();
    return () => {
      mountedRef.current = false;
      destroy();
    };
  }, [create, destroy]);

  const refUpdated = useCallback(() => {
    if (!mountedRef.current) return;
    if (!update()) {
      destroy();
      viewDescRef.current = create();
    }
  }, [create, destroy, update]);

  useClientLayoutEffect(() => {
    if (!update()) {
      destroy();
      viewDescRef.current = create();
    }

    const viewDesc = viewDescRef.current;
    if (!viewDesc) {
      return;
    }

    if (view.dom === viewDesc.dom && view instanceof ReactEditorView) {
      view.docView = viewDesc;
    }

    const parent = parentRef.current;
    const siblings = siblingsRef.current;
    const children = childrenRef.current;

    viewDesc.parent = parent;

    if (!siblings.includes(viewDesc)) {
      siblings.push(viewDesc);
    }

    // In strict/concurrent mode, a node can sometimes re-render
    // entirely on its own, without even its parent re-rendering.
    // In this case, we will have added our view descriptions to
    // our parent's children, but our parent has no opportunity
    // to sort its children, because it never renders. So
    // we always sort our siblings, too.
    siblings.sort(sortViewDescs);

    // If a child updates, usually it will re-render and sort
    // our children for us. But it's possible to reorder
    // child nodes without changing their keys or node
    // instances, in which case our children _won't_
    // rerender. As a fallback, we do one last pass through
    // our own child view descriptions and make sure
    // they're ordered. This should be a cheap no-op in most cases.
    children.sort(sortViewDescs);

    for (const child of children) {
      child.parent = viewDesc;
    }
  });

  const childContextValue = useMemo(
    () => ({
      parentRef: viewDescRef,
      siblingsRef: childrenRef,
    }),
    []
  );

  const isMounted = useCallback(() => mountedRef.current, []);

  return {
    childContextValue,
    contentDOM: contentDOMRef.current,
    refUpdated,
    isMounted,
  };
}
