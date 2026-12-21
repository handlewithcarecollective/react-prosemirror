import { Node } from "prosemirror-model";
import { Transaction } from "prosemirror-state";

/**
 * The part of the document that an in-progress IME composition is
 * protecting.
 */
export interface CompositionRange {
  /**
   * The range of text that the composition's DOM text node
   * represents. This can be more than just the text that's being
   * composed: browsers usually compose inside of an existing text
   * node.
   */
  from: number;
  to: number;
  /**
   * The part of that range that the composition itself has produced.
   * As long as this is left alone, the composition can continue.
   */
  activeFrom: number;
  activeTo: number;
  /**
   * The React key of the rendered text that the composition is
   * happening in. That text stays mounted, and keeps rendering what
   * it rendered when the composition started. Null when the browser
   * is composing in a text node of its own, in which case nothing is
   * rendered for the range.
   */
  key: string | null;
}

/** The two-way mapping between document positions and React keys. */
export interface KeyMaps {
  posToKey: Map<number, string>;
  keyToPos: Map<string, number>;
}

/** Stands in for nodes that aren't text. */
export const LEAF = "\ufffc";

function textBetween(doc: Node, from: number, to: number) {
  return doc.textBetween(from, to, LEAF, LEAF);
}

/**
 * A composition range has to cover text, and only text, in a single
 * parent node. Returns the range if it does, and null otherwise.
 */
export function validComposition(doc: Node, range: CompositionRange | null) {
  if (!range || range.from >= range.to) return null;
  if (range.from < 0 || range.to > doc.content.size) return null;
  if (range.activeFrom < range.from || range.activeTo > range.to) return null;
  if (range.activeFrom > range.activeTo) return null;
  const $from = doc.resolve(range.from);
  const $to = doc.resolve(range.to);
  if (!$from.sameParent($to) || !$from.parent.inlineContent) return null;
  if (textBetween(doc, range.from, range.to).includes(LEAF)) return null;
  return range;
}

/**
 * Maps the protected composition range through a transaction that
 * didn't come from the composition itself.
 *
 * The composition survives as long as the text that it produced is
 * untouched. If the rest of the text in its DOM text node is also
 * untouched (changes directly next to it are fine), nothing changes.
 * Otherwise the range shrinks to just the composed text, so that
 * everything around it can be rendered normally.
 */
export function mapComposition(
  range: CompositionRange,
  tr: Transaction,
  oldDoc: Node,
  newDoc: Node
) {
  if (!tr.docChanged) return range;

  const activeFrom = tr.mapping.map(range.activeFrom, 1);
  const activeTo =
    range.activeFrom == range.activeTo
      ? activeFrom
      : tr.mapping.map(range.activeTo, -1);
  if (activeFrom > activeTo) return null;

  if (
    textBetween(newDoc, activeFrom, activeTo) !==
    textBetween(oldDoc, range.activeFrom, range.activeTo)
  ) {
    return null;
  }

  const key = range.key;
  const from = Math.min(tr.mapping.map(range.from, 1), activeFrom);
  const to = Math.max(tr.mapping.map(range.to, -1), activeTo);
  const whole = validComposition(newDoc, {
    from,
    to,
    activeFrom,
    activeTo,
    key,
  });
  if (
    whole &&
    textBetween(newDoc, from, to) === textBetween(oldDoc, range.from, range.to)
  ) {
    return whole;
  }

  return validComposition(newDoc, {
    from: activeFrom,
    to: activeTo,
    activeFrom,
    activeTo,
    key,
  });
}

/**
 * The composition range after a transaction.
 *
 * `located` is where the composition tracker found the composition
 * to be, for transactions that were read from the composition's DOM.
 * It's undefined for every other transaction.
 */
export function nextComposition(
  range: CompositionRange | null,
  located: CompositionRange | null | undefined,
  tr: Transaction,
  oldDoc: Node,
  newDoc: Node
) {
  if (located !== undefined) return validComposition(newDoc, located);
  if (!range) return null;
  // A change that was read from the composition's DOM moves the
  // composition in ways that only the DOM can tell. When it wasn't
  // dispatched through the view, and so didn't get located, there's
  // no telling where the composition went.
  if (tr.getMeta("composition") !== undefined) return null;
  return mapComposition(range, tr, oldDoc, newDoc);
}

/**
 * Keys normally stay with the first part of a node that gets split.
 * The DOM that the browser is composing in can't be moved, though, so
 * while there's a composition, the nodes around it keep their keys
 * (and with that, their DOM) no matter which part it ends up in.
 */
export function followComposition(
  oldDoc: Node,
  newDoc: Node,
  oldRange: CompositionRange,
  newRange: CompositionRange,
  oldKeys: KeyMaps,
  newKeys: KeyMaps
) {
  const $old = oldDoc.resolve(oldRange.from);
  const $new = newDoc.resolve(newRange.from);
  if ($old.depth != $new.depth) return;

  for (let depth = $old.depth; depth > 0; depth--) {
    if ($old.node(depth).type != $new.node(depth).type) return;
    const key = oldKeys.posToKey.get($old.before(depth));
    const pos = $new.before(depth);
    if (key == null || newKeys.posToKey.get(pos) == key) continue;

    // Whichever node the key was mapped to gets a new one
    const displaced = newKeys.keyToPos.get(key);
    if (displaced != null) newKeys.posToKey.delete(displaced);
    const replaced = newKeys.posToKey.get(pos);
    if (replaced != null) newKeys.keyToPos.delete(replaced);

    newKeys.posToKey.set(pos, key);
    newKeys.keyToPos.set(key, pos);
  }
}
