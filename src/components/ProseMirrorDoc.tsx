import { Node } from "prosemirror-model";
import { Decoration, DecorationSource } from "prosemirror-view";
import React, {
  ElementType,
  HTMLProps,
  createContext,
  forwardRef,
  useContext,
} from "react";

import { KeyNode } from "../plugins/reactKeys.js";

import { DocNodeView } from "./nodes/DocNodeView.js";

export interface DocNodeViewContextValue {
  node: Node;
  getPos: () => number;
  decorations: readonly Decoration[];
  innerDecorations: DecorationSource;
  setMount: (mount: HTMLElement | null) => void;
  isSelectionVisible: boolean;
  keyTree: KeyNode;
}

export const DocNodeViewContext = createContext<DocNodeViewContextValue>(
  null as unknown as DocNodeViewContextValue
);

interface Props extends Omit<HTMLProps<HTMLElement>, "as"> {
  as?: ElementType;
}

export const ProseMirrorDoc = forwardRef<HTMLElement, Props>(
  function ProseMirrorDoc({ as, ...props }, ref) {
    const docProps = useContext(DocNodeViewContext);
    return <DocNodeView ref={ref} {...props} {...docProps} as={as} />;
  }
);
