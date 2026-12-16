import { Mark, Node } from "prosemirror-model";
import { Decoration, DecorationSource } from "prosemirror-view";
import React, {
  ComponentType,
  ReactNode,
  cloneElement,
  createContext,
  createElement,
  memo,
  useCallback,
  useContext,
  useMemo,
  useRef,
} from "react";

import { ChildDescriptionsContext } from "../contexts/ChildDescriptionsContext.js";
import { EditorContext } from "../contexts/EditorContext.js";
import { ReactWidgetDecoration } from "../decorations/ReactWidgetType.js";
import { InternalDecorationSource } from "../decorations/internalTypes.js";
import { iterDeco } from "../decorations/iterDeco.js";
import { useBeforeLayoutEffect } from "../hooks/useBeforeLayoutEffect.js";
import { KeyNode } from "../plugins/reactKeys.js";
import { htmlAttrsToReactProps, mergeReactProps } from "../props.js";
import { sameOuterDeco } from "../viewdesc.js";

import { NativeWidgetView } from "./NativeWidgetView.js";
import { SeparatorHackView } from "./SeparatorHackView.js";
import { TextNodeView } from "./TextNodeView.js";
import { TrailingHackView } from "./TrailingHackView.js";
import { WidgetView } from "./WidgetView.js";
import { MarkView } from "./marks/MarkView.js";
import { NodeView } from "./nodes/NodeView.js";

export function wrapInDeco(reactNode: JSX.Element | string, deco: Decoration) {
  const {
    nodeName,
    ...attrs
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } = (deco as any).type.attrs;

  const props = htmlAttrsToReactProps(attrs);

  // We auto-wrap text nodes in spans so that we can apply attributes
  // and styles, but we want to avoid double-wrapping the same
  // text node
  if (nodeName || typeof reactNode === "string") {
    return createElement(nodeName ?? "span", props, reactNode);
  }

  return cloneElement(reactNode, mergeReactProps(reactNode.props, props));
}

const COMPOSITION_KEY = "composition";

function areChildrenEqual(a: Child, b: Child) {
  return (
    a.type === b.type &&
    a.marks.every((mark) => mark.isInSet(b.marks)) &&
    b.marks.every((mark) => mark.isInSet(a.marks)) &&
    a.key === b.key &&
    (a.type !== "composition" ||
      b.type !== "composition" ||
      a.text === b.text) &&
    (a.type !== "node" ||
      b.type !== "node" ||
      (a.node.eq(b.node) &&
        sameOuterDeco(a.outerDeco, b.outerDeco) &&
        (a.innerDeco as InternalDecorationSource).eq(b.innerDeco) &&
        a.keyNode === b.keyNode)) &&
    (a as ChildWidget).widget === (b as ChildWidget).widget
  );
}

type ChildWidget = {
  type: "widget";
  widget: ReactWidgetDecoration;
  marks: readonly Mark[];
  index: number;
  key: string;
};

type ChildNativeWidget = {
  type: "native-widget";
  widget: Decoration;
  marks: readonly Mark[];
  index: number;
  key: string;
};

type ChildNode = {
  type: "node";
  keyNode: KeyNode;
  node: Node;
  marks: readonly Mark[];
  innerDeco: DecorationSource;
  outerDeco: readonly Decoration[];
  index: number;
  key: string;
};

type ChildHack = {
  type: "hack";
  component: ComponentType<{ getPos: () => number }>;
  marks: readonly Mark[];
  index: number;
  key: string;
};

/**
 * Stands in for the range of text that an in-progress IME composition
 * owns. The DOM for it belongs to the browser, so this renders
 * nothing.
 */
type ChildComposition = {
  type: "composition";
  text: string;
  marks: readonly Mark[];
  index: number;
  key: string;
};

type Child =
  | ChildNode
  | ChildWidget
  | ChildNativeWidget
  | ChildHack
  | ChildComposition;

type SharedMarksProps = {
  childViews: Child[];
};

const ChildView = memo(function ChildView({ child }: { child: Child }) {
  const { view } = useContext(EditorContext);

  const getPos = useGetPos(child);

  return child.type === "widget" ? (
    <WidgetView
      key={child.key}
      getPos={getPos}
      widget={child.widget as unknown as ReactWidgetDecoration}
    />
  ) : child.type === "native-widget" ? (
    <NativeWidgetView key={child.key} widget={child.widget} getPos={getPos} />
  ) : child.type === "hack" ? (
    <child.component key={child.key} getPos={getPos} />
  ) : child.type === "composition" ? null : child.node.isText ? (
    <ChildDescriptionsContext.Consumer key={child.key}>
      {({ siblingsRef, parentRef }) => (
        <TextNodeView
          view={view}
          getPos={getPos}
          node={child.node}
          siblingsRef={siblingsRef}
          parentRef={parentRef}
          decorations={child.outerDeco}
        />
      )}
    </ChildDescriptionsContext.Consumer>
  ) : (
    <NodeView
      key={child.key}
      getPos={getPos}
      keyNode={child.keyNode}
      node={child.node}
      outerDeco={child.outerDeco}
      innerDeco={child.innerDeco}
    />
  );
});

const InlinePartition = memo(function InlinePartition({
  childViews,
}: {
  childViews: [Child, ...Child[]];
}) {
  const firstChild = childViews[0];
  const getPos = useGetPos(firstChild);

  const firstMark = firstChild.marks[0];
  if (!firstMark) {
    return (
      <>
        {childViews.map((child) => {
          return <ChildView key={child.key} child={child} />;
        })}
      </>
    );
  }

  return (
    <MarkView key={firstChild.key} getPos={getPos} mark={firstMark} inline>
      <InlineView
        key={firstChild.key}
        childViews={childViews.map((child) => ({
          ...child,
          marks: child.marks.slice(1),
        }))}
      />
    </MarkView>
  );
});

const InlineView = memo(function InlineView({ childViews }: SharedMarksProps) {
  // const editorState = useEditorState();
  const partitioned = childViews.reduce((acc, child) => {
    const lastPartition = acc[acc.length - 1];
    if (!lastPartition) {
      return [[child]];
    }
    const lastChild = lastPartition[lastPartition.length - 1];
    if (!lastChild) {
      return [...acc.slice(0, acc.length), [child]];
    }

    if (
      (!child.marks.length && !lastChild.marks.length) ||
      (child.marks.length &&
        lastChild.marks.length &&
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        child.marks[0]?.eq(lastChild.marks[0]!))
    ) {
      return [
        ...acc.slice(0, acc.length - 1),
        [...lastPartition.slice(0, lastPartition.length), child],
      ];
    }

    return [...acc, [child]];
  }, [] as Child[][]);

  return (
    <>
      {partitioned.map((childViews) => {
        const firstChild = childViews[0];
        if (!firstChild) return null;
        return (
          <InlinePartition
            key={firstChild.key}
            childViews={childViews as [Child, ...Child[]]}
          />
        );
      })}
    </>
  );
});

function adjustWidgetMarksForward(
  lastNodeChild: ChildNode | null,
  widgetChild: ChildWidget | ChildNativeWidget | null
) {
  if (
    !widgetChild ||
    // Using internal Decoration property, "type"
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (widgetChild.widget as any).type.side >= 0
  )
    return;

  if (!lastNodeChild || !lastNodeChild.node.isInline) return;

  const marksToSpread = lastNodeChild.marks;

  widgetChild.marks = widgetChild.marks.reduce(
    (acc, mark) => mark.addToSet(acc),
    marksToSpread
  );
}

function adjustWidgetMarksBack(
  widgetChildren: Array<ChildNativeWidget | ChildWidget>,
  nodeChild: ChildNode
) {
  if (!nodeChild.node.isInline) return;

  const marksToSpread = nodeChild.marks;
  for (let i = widgetChildren.length - 1; i >= 0; i--) {
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const child = widgetChildren[i]!;

    if (
      // Using internal Decoration property, "type"
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (child.widget as any).type.side < 0 ||
      // Using internal Decoration property, "type"
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (child.widget as any).type.spec.marks
    ) {
      continue;
    }

    child.marks = child.marks.reduce(
      (acc, mark) => mark.addToSet(acc),
      marksToSpread
    );
  }
}

const ChildElement = memo(
  function ChildElement({ child }: { child: Child }) {
    const getPos = useGetPos(child);

    if (child.type === "node") {
      return child.marks.reduce(
        (element, mark) => (
          <MarkView mark={mark} getPos={getPos} inline={false}>
            {element}
          </MarkView>
        ),
        <NodeView
          key={child.key}
          getPos={getPos}
          keyNode={child.keyNode}
          outerDeco={child.outerDeco}
          node={child.node}
          innerDeco={child.innerDeco}
        />
      );
    } else {
      return <InlineView key={child.key} childViews={[child]} />;
    }
  }
  /**
   * It's safe to skip re-rendering a ChildElement component as long
   * as its child prop is shallowly equivalent to the previous render.
   * posToKey will be updated on every doc update, but if the child
   * hasn't changed, it will still have the same key.
   */
  // (prevProps, nextProps) => areChildrenEqual(prevProps.child, nextProps.child)
);

function createChildElements(children: Child[]): ReactNode[] {
  if (!children.length) return [];

  if (children.every((child) => child.type !== "node" || child.node.isInline)) {
    return [<InlineView key="inline" childViews={children} />];
  }

  return children.map((child) => {
    return <ChildElement key={child.key} child={child} />;
  });
}

export const ChildNodeViews = memo(function ChildNodeViews({
  getPos,
  node,
  innerDecorations,
  keyNode: parentKeyNode,
}: {
  getPos: () => number;
  node: Node | undefined;
  innerDecorations: DecorationSource;
  keyNode: KeyNode;
}) {
  const byKeyRef = useRef<{
    children: Map<string, Child>;
    offsets: Map<string, number>;
  }>({ children: new Map(), offsets: new Map() });

  const getInnerPos = useCallback(() => getPos() + 1, [getPos]);
  const getOffset = useCallback(
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    (key: string) => byKeyRef.current.offsets.get(key)!,
    []
  );

  const getPosContextValue = useMemo(
    () => ({
      getInnerPos,
      getOffset,
    }),
    [getInnerPos, getOffset]
  );

  const offsetsByKey = new Map<string, number>();
  const childrenByKey = new Map<string, Child>();

  useBeforeLayoutEffect(() => {
    byKeyRef.current = {
      children: childrenByKey,
      offsets: offsetsByKey,
    };
  });

  if (!node) return null;

  const keysSeen = new Map<string, number>();

  let widgetChildren: Array<ChildNativeWidget | ChildWidget> = [];
  let lastNodeChild: ChildNode | null = null;

  const composition = parentKeyNode.composition;

  function addNode(
    childNode: Node,
    keyNode: KeyNode,
    outerDeco: readonly Decoration[],
    innerDeco: DecorationSource,
    offset: number,
    index: number
  ) {
    const key = keyNode.key;
    const child: ChildNode = {
      type: "node",
      keyNode,
      node: childNode,
      marks: childNode.marks,
      innerDeco,
      outerDeco,
      index,
      key: keyNode.key,
    };

    adjustWidgetMarksBack(widgetChildren, child);

    const prevChild = byKeyRef.current.children.get(key);
    if (prevChild && areChildrenEqual(prevChild, child)) {
      offsetsByKey.set(key, offset);
      childrenByKey.set(key, prevChild);
      lastNodeChild = prevChild as ChildNode;
    } else {
      offsetsByKey.set(key, offset);
      childrenByKey.set(key, child);
      lastNodeChild = child;
    }
    keysSeen.set(key, keysSeen.size);
    widgetChildren = [];
  }

  iterDeco(
    node,
    innerDecorations,
    (widget, isNative, offset, index, insideNode) => {
      // Like prosemirror-view, don't draw widgets in the middle of
      // the text that's being composed.
      if (composition && offset > composition.from && offset < composition.to) {
        return;
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const widgetMarks = ((widget as any).type.spec.marks as Mark[]) ?? [];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let key: string = (widget as any).type.spec.key;
      if (!key) {
        if (!isNative) {
          // eslint-disable-next-line no-console
          console.warn(
            `Widget at offset ${offset} in its parent doesn't have a key specified. React ProseMirror will generate a key partially based on this widget’s index into its parent’s children. This can cause issues if there are multiple adjacent widgets.`,
            widget
          );
        }
        // Widgets at the same position are reported consecutively,
        // with index = (index of the following node) + (number of
        // widgets already reported at this position). Base the key
        // on the key of the node that starts at this position, if
        // there is one, so that it survives changes earlier in the
        // parent.
        const nodeKey = insideNode
          ? undefined
          : parentKeyNode.children[index - widgetChildren.length]?.key;
        key = `${nodeKey}-${index}`;
      }
      const child: ChildWidget | ChildNativeWidget = isNative
        ? {
            type: "native-widget",
            widget,
            marks: widgetMarks,
            index,
            key,
          }
        : {
            type: "widget",
            widget: widget as ReactWidgetDecoration,
            marks: widgetMarks,
            index,
            key,
          };

      adjustWidgetMarksForward(lastNodeChild, child);

      const prevChild = byKeyRef.current.children.get(key);
      if (prevChild && areChildrenEqual(prevChild, child)) {
        offsetsByKey.set(key, offset);
        childrenByKey.set(key, prevChild);
      } else {
        offsetsByKey.set(key, offset);
        childrenByKey.set(key, child);
      }
      keysSeen.set(key, keysSeen.size);
      widgetChildren.push(child);
    },
    (childNode, outerDeco, innerDeco, offset, index) => {
      const keyNode = parentKeyNode.children[index] ?? {
        key: `${parentKeyNode.key}-${offset}`,
        // This fallback only occurs for text nodes split
        // by widgets (index === -1), so we can always set
        // children to []
        children: [],
        composition: null,
      };

      const end = offset + childNode.nodeSize;
      if (
        !composition ||
        !childNode.isText ||
        offset >= composition.to ||
        end <= composition.from
      ) {
        addNode(childNode, keyNode, outerDeco, innerDeco, offset, index);
        return;
      }

      // This text overlaps with the text that the browser is
      // composing. Render the parts of it that stick out on either
      // side, and nothing for the part that the composition owns.
      const cutFrom = Math.max(composition.from - offset, 0);
      const cutTo = Math.min(composition.to - offset, childNode.nodeSize);
      if (cutFrom > 0) {
        addNode(
          childNode.cut(0, cutFrom),
          { ...keyNode, key: `${keyNode.key}:before` },
          outerDeco,
          innerDeco,
          offset,
          -1
        );
      }
      if (!childrenByKey.has(COMPOSITION_KEY)) {
        const child: ChildComposition = {
          type: "composition",
          text: node.textBetween(composition.from, composition.to),
          marks: [],
          index,
          key: COMPOSITION_KEY,
        };
        const prevChild = byKeyRef.current.children.get(COMPOSITION_KEY);
        offsetsByKey.set(COMPOSITION_KEY, composition.from);
        childrenByKey.set(
          COMPOSITION_KEY,
          prevChild && areChildrenEqual(prevChild, child) ? prevChild : child
        );
        keysSeen.set(COMPOSITION_KEY, keysSeen.size);
        lastNodeChild = null;
        widgetChildren = [];
      }
      if (cutTo < childNode.nodeSize) {
        addNode(
          childNode.cut(cutTo),
          { ...keyNode, key: `${keyNode.key}:after` },
          outerDeco,
          innerDeco,
          offset + cutTo,
          -1
        );
      }
    }
  );

  const children = Array.from(childrenByKey.values()).sort(
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    (a, b) => keysSeen.get(a.key)! - keysSeen.get(b.key)!
  );

  if (node.isTextblock) {
    const lastChild = children[children.length - 1];

    if (
      !lastChild ||
      (lastChild.type === "composition"
        ? /\n$/.test(lastChild.text)
        : lastChild.type !== "node" ||
          (lastChild.node.isInline && !lastChild.node.isText) ||
          // RegExp.test actually handles undefined just fine
          // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
          /\n$/.test(lastChild.node.text!))
    ) {
      children.push(
        {
          type: "hack",
          component: SeparatorHackView,
          marks: [],
          index: (lastChild?.index ?? 0) + 1,
          key: "trailing-hack-img",
        },
        {
          type: "hack",
          component: TrailingHackView,
          marks: [],
          index: (lastChild?.index ?? 0) + 2,
          key: "trailing-hack-br",
        }
      );
      offsetsByKey.set(
        "trailing-hack-img",
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        lastChild ? offsetsByKey.get(lastChild.key)! : 0
      );
      offsetsByKey.set(
        "trailing-hack-br",
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        lastChild ? offsetsByKey.get(lastChild.key)! : 0
      );
    }
  }

  const childElements = createChildElements(children);

  return (
    <GetPosContext.Provider value={getPosContextValue}>
      {childElements}
    </GetPosContext.Provider>
  );
});

interface GetPosContextValue {
  getInnerPos: () => number;
  getOffset: (key: string) => number;
}

const GetPosContext = createContext(null as unknown as GetPosContextValue);

function useGetPos(child: Child) {
  const { getInnerPos, getOffset } = useContext(GetPosContext);
  return useCallback(
    () => getInnerPos() + getOffset(child.key),
    [child.key, getInnerPos, getOffset]
  );
}
