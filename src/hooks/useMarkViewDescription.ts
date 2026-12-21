import { MarkViewConstructor } from "prosemirror-view";
import { useCallback, useContext, useMemo, useRef } from "react";

import { ReactEditorView } from "../ReactEditorView.js";
import { MarkViewComponentProps } from "../components/marks/MarkViewComponentProps.js";
import { ChildDescriptionsContext } from "../contexts/ChildDescriptionsContext.js";
import { EditorContext } from "../contexts/EditorContext.js";
import {
  MarkViewDesc,
  ReactMarkViewDesc,
  ViewDesc,
  placeViewDesc,
  sortViewDescs,
} from "../viewdesc.js";

import { useClientLayoutEffect } from "./useClientLayoutEffect.js";
import { useEffectEvent } from "./useEffectEvent.js";

type Props = Omit<MarkViewComponentProps["markProps"], "contentDOMRef">;

export function useMarkViewDescription(
  getDOM: () => HTMLElement | null,
  getContentDOM: (
    markView: { contentDOM?: HTMLElement | null } | null
  ) => HTMLElement | null,
  constructor: MarkViewConstructor,
  props: Props
) {
  const mountedRef = useRef(false);
  const { view } = useContext(EditorContext);
  const { parentRef, siblingsRef } = useContext(ChildDescriptionsContext);

  const contentDOMRef = useRef<HTMLElement | null>(null);

  const viewDescRef = useRef<MarkViewDesc | undefined>();
  const childrenRef = useRef<ViewDesc[]>([]);

  const create = useEffectEvent(() => {
    if (!(view instanceof ReactEditorView)) {
      return;
    }

    const dom = getDOM();
    if (!dom) {
      return;
    }

    const { mark, inline, getPos } = props;

    const markView = constructor(mark, view, inline);
    if (!markView) {
      return;
    }

    const parent = parentRef.current;
    const children = childrenRef.current;

    const contentDOM = getContentDOM(markView);

    const viewDesc = new ReactMarkViewDesc(
      parent,
      children,
      getPos,
      mark,
      dom,
      contentDOM ?? (markView.dom as HTMLElement),
      markView
    );

    // When create() runs after a destroy() (either here in a layout
    // effect or in refUpdated), the inherited children still reference
    // the just-destroyed desc. Re-parent them onto this fresh desc
    // before any other code can observe the stale pointer.
    for (const child of children) {
      child.parent = viewDesc;
    }

    contentDOMRef.current = contentDOM;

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
    if (contentDOM !== (viewDesc.contentDOM ?? dom)) {
      return false;
    }

    const { mark } = props;
    return viewDesc.matchesMark(mark);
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

    const parent = parentRef.current;
    const siblings = siblingsRef.current;
    const children = childrenRef.current;

    viewDesc.parent = parent;
    // The mark view is positioned by its first child, and which child
    // that is can change while the text that's being composed in
    // holds it in place.
    viewDesc.getPos = props.getPos;

    placeViewDesc(siblings, viewDesc);

    // Children can be reordered without rerendering, and each child
    // only places itself among its siblings. As in
    // useNodeViewDescription, make sure our own children are ordered.
    // This is a cheap no-op when they already are.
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

  return {
    childContextValue,
    contentDOM:
      contentDOMRef.current ??
      (viewDescRef.current?.dom as HTMLElement | undefined),
    refUpdated,
  };
}
