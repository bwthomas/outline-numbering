/**
 * Framework-agnostic ProseMirror plugin for nested ordered-list numbering.
 *
 * The plugin walks the document, counts items per nesting level, and attaches
 * `data-outline-depth` + `data-outline-marker` decorations to each list item.
 * The marker string itself is produced by the caller-supplied strategy, so
 * consumers can render Harvard (I/A/1/a), decimal (1.1.1), legal, emoji, CJK,
 * or any other custom numbering scheme.
 *
 * Consumers turn the attributes into visible markers in CSS, typically via
 * `content: attr(data-outline-marker)` on a `::before` pseudo-element.
 */
import { Plugin, PluginKey } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import { alphanumericStrategy } from './strategies';

/**
 * Produces the marker string for a given 1-based `counter` at a given nesting
 * `depth`. Implementations must be pure (same inputs → same output); the
 * plugin invokes the strategy once per list item during a walk.
 */
export interface OutlineNumberingStrategy {
  name: string;
  format(counter: number, depth: number): string;
}

export interface OutlineNumberingPluginOptions {
  /** Numbering scheme. Defaults to `alphanumericStrategy` (Harvard I/A/1/a). */
  strategy: OutlineNumberingStrategy;
  /**
   * When true (default), nested orderedLists inside non-orderedList containers
   * (bulletList, blockquote, custom blocks) within a listItem are discovered
   * and numbered at one level deeper. When false, only orderedLists that are
   * direct children of a listItem are numbered.
   */
  descendThroughContainers: boolean;
  /**
   * When true, also emit a widget decoration `<span class="outline-marker">…</span>`
   * at the start of each numbered listItem. Off by default for back-compat — the
   * historical pattern is `::before { content: attr(data-outline-marker); }` in
   * consumer CSS, which leaves the marker invisible to screen readers (SR users
   * hear only "list item"). Turn on to make markers part of the rendered DOM
   * so SR voicing includes them; the consumer's CSS must then style
   * `.outline-marker` instead of `::before`.
   */
  renderMarkerInline: boolean;
  /**
   * Sibling node types that should NOT reset the orderedList counter when
   * they appear between two orderedLists at the same level. Defaults to `[]`
   * (every non-orderedList sibling resets). For example, an outline editor
   * may want callouts/citations placed between list items not to interrupt
   * the numbering of the surrounding list:
   *
   *   [ol[1, 2], citation, ol[3, 4]]   →  numbering stays I, II, III, IV
   *   [ol[1, 2], heading,  ol[3, 4]]   →  numbering resets — I, II, I, II
   *
   * Headings, paragraphs, and any other "hard break" sibling reset the
   * counter even with this option set, unless they're listed too.
   */
  continueAcrossNodeTypes: string[];
  /**
   * Decides whether a listItem is passed over by the numbering entirely — it
   * takes no marker AND does not advance the counter, so the item after it
   * gets the number this one would have had. Its children are still walked, so
   * a nested list inside a skipped row still numbers.
   *
   * Defaults to {@link skipCardOnlyItems}, which passes over a row that holds
   * no words of its own but does hold a block — a citation card, a callout, an
   * embed. Such a row is a CONTAINER a reader does not count, and numbering it
   * makes the outline's own numbering disagree with what the reader sees.
   *
   * Pass {@link numberEveryItem} for the pre-0.4 behaviour, or any predicate
   * of your own — the item and its position are both supplied, so a consumer
   * that knows its own schema can be exact where the default has to generalise.
   */
  skipItem: (item: any, info: OutlineNumberingItemInfo) => boolean;
  /**
   * Numbers headings as outline levels: an h1 is depth 0 (I.), an h2 depth 1
   * (A.), an h3 depth 2 (1.), each counter resetting under a new parent
   * heading. An orderedList after a heading starts one level below it, so the
   * points under an "A." heading read 1., 2., 3. Only headings outside list
   * items count. Off by default.
   *
   * Pass a function to toggle it at runtime, then dispatch a transaction with
   * `tr.setMeta(OUTLINE_NUMBERING_KEY, { refresh: true })` so the plugin
   * recomputes without a document change.
   */
  numberHeadings: boolean | (() => boolean);
  /**
   * Decides whether a block that sits between lists, outside any list item, takes
   * a number of its own — the run's next one, at the level of the lists around
   * it — and carries the run on, so the list after it continues from its number:
   *
   *   [ol[1, 2], card, ol[3]]  →  I, II, III (card), IV
   *
   * Headings and orderedLists are never asked. Read on every recompute, so a
   * consumer can toggle it at runtime with a `{ refresh: true }` meta, as for
   * {@link numberHeadings}. Defaults to numbering no such block.
   */
  numberBlock: (node: any, info: { depth: number; pos: number }) => boolean;
}

/** Where a candidate listItem sits, supplied to {@link OutlineNumberingPluginOptions.skipItem}. */
export interface OutlineNumberingItemInfo {
  /** 0-based nesting depth, the same value passed to the strategy. */
  depth: number;
  /** Document position of the listItem node. */
  pos: number;
  /** 0-based index of this listItem among its parent list's listItem children. */
  index: number;
}

/** True for a node that holds list items, so the default predicate can tell a
 *  row that merely nests a sublist from a row that holds a card. Name-based
 *  with a group fallback, because the schema is the consumer's, not ours. */
function isListLike(node: any): boolean {
  const name = node.type.name;
  if (name === 'orderedList' || name === 'bulletList') return true;
  const group: string = node.type.spec?.group ?? '';
  return group.split(' ').includes('list');
}

/**
 * The default {@link OutlineNumberingPluginOptions.skipItem}: pass over a row
 * whose own leading paragraph is empty but which carries another, non-list
 * block — a citation card, a callout, an embed.
 *
 * The test is on the LEADING child, not on "does the row contain any text",
 * and that distinction was measured rather than reasoned. A citation node
 * declares `content: 'text*'`, so it is a TEXTBLOCK CARRYING TEXT — the very
 * shape a "row with no words" test reads as words. `listItem` content is
 * `paragraph block*`, so a row's first child is always its own structural
 * paragraph, and whether THAT is empty is the thing that separates a row
 * someone wrote in from a row that is only a container.
 *
 *   listItem(paragraph("Methods"))            → NUMBERED. Has words.
 *   listItem(paragraph(""))                   → NUMBERED. An empty row someone
 *                                               is about to type into must keep
 *                                               its number, or it appears the
 *                                               moment they press a key.
 *   listItem(paragraph(""), citation(…))      → SKIPPED. A card-only row.
 *   listItem(paragraph("Methods"), citation(…)) → NUMBERED. The row has its own
 *                                               words; the card is beside them.
 *   listItem(paragraph(""), orderedList(…))   → NUMBERED. A row that only
 *                                               groups a sublist is still a row.
 */
export function skipCardOnlyItems(item: any): boolean {
  let leadingIsEmpty = false;
  let hasOtherBlock = false;
  item.forEach((child: any, _offset: number, index: number) => {
    if (index === 0) {
      leadingIsEmpty = child.isTextblock && child.textContent.trim().length === 0;
    } else if (!isListLike(child)) {
      hasOtherBlock = true;
    }
  });
  return leadingIsEmpty && hasOtherBlock;
}

/** The pre-0.4 behaviour: every listItem takes a number. Pass as `skipItem`. */
export function numberEveryItem(): boolean {
  return false;
}

/**
 * Stable plugin key — exposed so other plugins can read the current
 * DecorationSet via `OUTLINE_NUMBERING_KEY.getState(editorState)`.
 */
export const OUTLINE_NUMBERING_KEY = new PluginKey<DecorationSet>('outlineNumbering');

export function outlineNumberingPlugin(
  options: Partial<OutlineNumberingPluginOptions> = {},
): Plugin<DecorationSet> {
  const strategy = options.strategy ?? alphanumericStrategy;
  const descendThroughContainers = options.descendThroughContainers ?? true;
  const renderMarkerInline = options.renderMarkerInline ?? false;
  const continueAcrossNodeTypes = options.continueAcrossNodeTypes ?? [];
  const skipItem = options.skipItem ?? skipCardOnlyItems;
  const numberHeadings = options.numberHeadings ?? false;
  const numberBlock = options.numberBlock ?? (() => false);
  const headingsOn = () => (typeof numberHeadings === 'function' ? numberHeadings() : numberHeadings);
  const compute = (doc: any) =>
    computeDecorations(doc, strategy, descendThroughContainers, renderMarkerInline, continueAcrossNodeTypes, skipItem, headingsOn(), numberBlock);

  return new Plugin<DecorationSet>({
    key: OUTLINE_NUMBERING_KEY,
    state: {
      init(_, { doc }) {
        return compute(doc);
      },
      apply(tr, decorationSet) {
        if (tr.docChanged || tr.getMeta(OUTLINE_NUMBERING_KEY)?.refresh) {
          return compute(tr.doc);
        }
        return decorationSet.map(tr.mapping, tr.doc);
      },
    },
    props: {
      decorations(state) {
        return this.getState(state);
      },
    },
  });
}

/**
 * Computes the DecorationSet for a document given a strategy. Exported for
 * programmatic use (tests, custom plugin composition); the plugin itself
 * calls this internally.
 */
export function computeDecorations(
  doc: any,
  strategy: OutlineNumberingStrategy,
  descendThroughContainers: boolean = true,
  renderMarkerInline: boolean = false,
  continueAcrossNodeTypes: string[] = [],
  skipItem: (item: any, info: OutlineNumberingItemInfo) => boolean = skipCardOnlyItems,
  numberHeadings: boolean = false,
  numberBlock: (node: any, info: { depth: number; pos: number }) => boolean = () => false,
): DecorationSet {
  const decorations: Decoration[] = [];
  const continueSet = new Set(continueAcrossNodeTypes);

  /** The marker widget renderMarkerInline puts at the start of a numbered node. */
  function markerWidget(pos: number, markerText: string, key: string) {
    decorations.push(
      Decoration.widget(pos, () => {
        const span = document.createElement('span');
        span.className = 'outline-marker';
        span.setAttribute('aria-hidden', 'false');
        span.setAttribute('data-outline-marker', markerText);
        span.style.pointerEvents = 'none';
        span.textContent = markerText;
        return span;
      }, { side: -1, key }),
    );
  }

  /** Walk a parent's children, handling orderedLists with run-counter
   *  continuity. The runCounter accumulates across consecutive
   *  orderedList siblings (and any siblings whose type is in
   *  continueSet); any other sibling resets the run. */
  function iterateChildren(parent: any, parentChildrenStart: number, depth: number, insideListItem: boolean) {
    let childOffset = 0;
    let runCounter = 0;
    // With numberHeadings, headings and lists share one counter per depth, and a list starts one level below the last heading.
    const headingsHere = numberHeadings && !insideListItem;
    const levelCounters: number[] = [];
    let listDepth = depth;
    parent.forEach((child: any) => {
      const childPos = parentChildrenStart + childOffset;
      if (child.type.name === 'orderedList' && headingsHere) {
        levelCounters[listDepth] = walkOrderedList(child, childPos, listDepth, levelCounters[listDepth] ?? 0);
      } else if (child.type.name === 'orderedList') {
        runCounter = walkOrderedList(child, childPos, listDepth, runCounter);
      } else if (headingsHere && child.type.name === 'heading') {
        const headingDepth = depth + Math.max(0, (child.attrs?.level ?? 1) - 1);
        levelCounters.length = headingDepth + 1;
        levelCounters[headingDepth] = (levelCounters[headingDepth] ?? 0) + 1;
        const markerText = strategy.format(levelCounters[headingDepth], headingDepth);
        decorations.push(
          Decoration.node(childPos, childPos + child.nodeSize, {
            'data-outline-depth': String(headingDepth),
            'data-outline-marker': markerText,
          }),
        );
        if (renderMarkerInline) markerWidget(childPos + 1, markerText, `outline-heading-marker-${headingDepth}-${markerText}`);
        listDepth = headingDepth + 1;
      } else if (!insideListItem && numberBlock(child, { depth: listDepth, pos: childPos })) {
        // A numbered block takes the run's next number at the lists' level, and the run carries on past it.
        const counter = headingsHere ? (levelCounters[listDepth] = (levelCounters[listDepth] ?? 0) + 1) : ++runCounter;
        const markerText = strategy.format(counter, listDepth);
        decorations.push(
          Decoration.node(childPos, childPos + child.nodeSize, {
            'data-outline-depth': String(listDepth),
            'data-outline-marker': markerText,
          }),
        );
        if (renderMarkerInline) markerWidget(childPos + 1, markerText, `outline-block-marker-${listDepth}-${counter}-${markerText}`);
      } else {
        if (!continueSet.has(child.type.name)) {
          runCounter = 0;
        }
        walk(child, childPos, depth, insideListItem);
      }
      childOffset += child.nodeSize;
    });
  }

  function walk(node: any, pos: number, depth: number, insideListItem: boolean) {
    if (node.type.name === 'orderedList') {
      // Direct call (e.g. recursion landed on an orderedList without
      // going through a parent's iterateChildren). Treat as a fresh run.
      walkOrderedList(node, pos, depth, 0);
      return;
    }
    if (insideListItem && !descendThroughContainers) return;
    if (!node.isBlock || node.isLeaf) return;
    const childrenStart = pos + (node.type.name === 'doc' ? 0 : 1);
    iterateChildren(node, childrenStart, depth, insideListItem);
  }

  /** Walk one orderedList, emitting decorations for its listItem
   *  children. `startCounter` is the running counter inherited from
   *  any preceding orderedList siblings in the same run. Returns the
   *  counter value after the last listItem so the caller can pass it
   *  to the next orderedList in the run. */
  function walkOrderedList(node: any, pos: number, depth: number, startCounter: number): number {
    const offset = pos + 1;
    let counter = startCounter;
    let childOffset = 0;
    let itemIndex = 0;
    node.forEach((child: any) => {
      if (child.type.name !== 'listItem') {
        childOffset += child.nodeSize;
        return;
      }
      const itemPos = offset + childOffset;
      // A skipped row takes no marker and does not advance the counter, so the
      // row after it gets the number this one would have had. It still carries
      // `data-outline-depth`, because a consumer's CSS indents from that and a
      // row that lost its depth would jump to the left margin — a worse defect
      // than the number it was there to remove. Its children are still walked
      // below, so a nested list inside a card row still numbers.
      if (skipItem(child, { depth, pos: itemPos, index: itemIndex })) {
        decorations.push(
          Decoration.node(itemPos, itemPos + child.nodeSize, {
            'data-outline-depth': String(depth),
            'data-outline-skipped': '',
          }),
        );
        iterateChildren(child, itemPos + 1, depth + 1, true);
        childOffset += child.nodeSize;
        itemIndex++;
        return;
      }
      counter++;
      itemIndex++;
      const markerText = strategy.format(counter, depth);
      decorations.push(
        Decoration.node(itemPos, itemPos + child.nodeSize, {
          'data-outline-depth': String(depth),
          'data-outline-marker': markerText,
        }),
      );

      // Widget at the start of the listItem renders the marker as part of the DOM so screen readers voice it; `side: -1` puts it before any inline content.
      if (renderMarkerInline) markerWidget(itemPos + 1, markerText, `outline-marker-${depth}-${counter}-${markerText}`);

      // Recurse into the listItem's children with depth+1, using the
      // same run-counter logic so nested adjacent orderedLists also
      // continue across continue-set siblings.
      iterateChildren(child, itemPos + 1, depth + 1, true);
      childOffset += child.nodeSize;
    });
    return counter;
  }

  walk(doc, 0, 0, false);
  return DecorationSet.create(doc, decorations);
}
