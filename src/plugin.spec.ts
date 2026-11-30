import { Schema, Node as PMNode } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import {
  computeDecorations,
  outlineNumberingPlugin,
  OUTLINE_NUMBERING_KEY,
  OutlineNumberingStrategy,
  numberEveryItem,
  skipCardOnlyItems,
} from './plugin';
import { alphanumericStrategy } from './strategies';

// Minimal schema with the nodes the walker cares about.
const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*', toDOM: () => ['p', 0] },
    heading: { group: 'block', content: 'inline*', attrs: { level: { default: 1 } }, toDOM: (n) => ['h' + n.attrs.level, 0] },
    text: { group: 'inline' },
    orderedList: {
      group: 'block',
      content: 'listItem+',
      toDOM: () => ['ol', 0],
    },
    bulletList: {
      group: 'block',
      content: 'listItem+',
      toDOM: () => ['ul', 0],
    },
    listItem: {
      content: 'paragraph block*',
      toDOM: () => ['li', 0],
      defining: true,
    },
    blockquote: {
      group: 'block',
      content: 'block+',
      toDOM: () => ['blockquote', 0],
    },
    // A card: a BLOCK that is not a textblock and not a list — a citation, a
    // callout, an embed. The shape the default `skipItem` exists to recognise.
    card: {
      group: 'block',
      content: 'text*',
      toDOM: () => ['div', { class: 'card' }, 0],
    },
  },
});

const { doc, paragraph, text, orderedList, bulletList, listItem, blockquote, card } = schema.nodes;

function p(body: string): PMNode {
  return paragraph.create(null, body ? schema.text(body) : null);
}
function item(body: string, ...children: PMNode[]): PMNode {
  return listItem.create(null, [p(body), ...children]);
}
function ol(...items: PMNode[]): PMNode {
  return orderedList.create(null, items);
}
function ul(...items: PMNode[]): PMNode {
  return bulletList.create(null, items);
}
function bq(...children: PMNode[]): PMNode {
  return blockquote.create(null, children);
}
function h(level: number, body: string): PMNode {
  return schema.nodes.heading.create({ level }, schema.text(body));
}
function d(...children: PMNode[]): PMNode {
  return doc.create(null, children);
}
function cardNode(body = 'a source'): PMNode {
  return card.create(null, schema.text(body));
}
/** A row holding only a card: the empty leading paragraph is structural, since
 *  `listItem` content is `paragraph block*`. This is the shape a citation drop
 *  actually produces. */
function cardRow(body = 'a source'): PMNode {
  return listItem.create(null, [p(''), cardNode(body)]);
}

function spyStrategy(): OutlineNumberingStrategy & { calls: Array<[number, number]> } {
  const calls: Array<[number, number]> = [];
  return {
    name: 'spy',
    calls,
    format(counter, depth) {
      calls.push([counter, depth]);
      return `[${counter}@${depth}]`;
    },
  };
}

function extractMarkers(set: any): Array<{ depth: string; marker: string }> {
  const decos: any[] = set.find();
  return decos
    .sort((a: any, b: any) => a.from - b.from)
    .map((deco: any) => ({
      depth: deco.type.attrs['data-outline-depth'],
      marker: deco.type.attrs['data-outline-marker'],
    }));
}

describe('computeDecorations — empty and leaf cases', () => {
  it('returns an empty DecorationSet for an empty doc', () => {
    const set = computeDecorations(d(p('')), alphanumericStrategy);
    expect(set.find().length).toBe(0);
  });

  it('returns an empty DecorationSet when there are no lists', () => {
    const set = computeDecorations(d(p('hello'), p('world')), alphanumericStrategy);
    expect(set.find().length).toBe(0);
  });

  it('ignores bullet lists at the top level', () => {
    const set = computeDecorations(d(ul(item('one'), item('two'))), alphanumericStrategy);
    expect(set.find().length).toBe(0);
  });
});

describe('computeDecorations — flat ordered lists', () => {
  it('emits one decoration per item with sequential counters at depth 0', () => {
    const spy = spyStrategy();
    computeDecorations(d(ol(item('a'), item('b'), item('c'))), spy);
    expect(spy.calls).toEqual([[1, 0], [2, 0], [3, 0]]);

    const markers = extractMarkers(
      computeDecorations(d(ol(item('a'), item('b'), item('c'))), alphanumericStrategy),
    );
    expect(markers).toEqual([
      { depth: '0', marker: 'I.' },
      { depth: '0', marker: 'II.' },
      { depth: '0', marker: 'III.' },
    ]);
  });

  it('resets the counter between sibling ordered lists', () => {
    const spy = spyStrategy();
    computeDecorations(
      d(ol(item('a'), item('b')), p(''), ol(item('c'), item('d'))),
      spy,
    );
    expect(spy.calls).toEqual([[1, 0], [2, 0], [1, 0], [2, 0]]);
  });

  it('handles a single-item list', () => {
    const set = computeDecorations(d(ol(item('only'))), alphanumericStrategy);
    expect(extractMarkers(set)).toEqual([{ depth: '0', marker: 'I.' }]);
  });
});

describe('computeDecorations — nested ordered lists (direct nesting)', () => {
  it('increments depth for directly nested orderedList and resets inner counter', () => {
    const spy = spyStrategy();
    computeDecorations(
      d(ol(item('outer-1', ol(item('inner-1'), item('inner-2'))), item('outer-2'))),
      spy,
    );
    expect(spy.calls).toEqual([[1, 0], [1, 1], [2, 1], [2, 0]]);
  });

  it('tracks depth correctly across four levels (full alphanumeric cycle)', () => {
    const spy = spyStrategy();
    const deep = d(
      ol(item('L0', ol(item('L1', ol(item('L2', ol(item('L3')))))))),
    );
    computeDecorations(deep, spy);
    expect(spy.calls).toEqual([[1, 0], [1, 1], [1, 2], [1, 3]]);
  });

  it('cycles the alphanumeric phase at depth 4+', () => {
    const deep = d(
      ol(item('L0', ol(item('L1', ol(item('L2', ol(item('L3', ol(item('L4')))))))))),
    );
    const markers = extractMarkers(computeDecorations(deep, alphanumericStrategy)).map((x) => x.marker);
    expect(markers).toEqual(['I.', 'A.', '1.', 'a.', 'I.']);
  });

  it('resets sibling nested lists independently', () => {
    const spy = spyStrategy();
    computeDecorations(
      d(
        ol(
          item('outer-1', ol(item('1a'), item('1b'))),
          item('outer-2', ol(item('2a'), item('2b'), item('2c'))),
        ),
      ),
      spy,
    );
    expect(spy.calls).toEqual([
      [1, 0], [1, 1], [2, 1],
      [2, 0], [1, 1], [2, 1], [3, 1],
    ]);
  });
});

describe('computeDecorations — descendThroughContainers (default: true)', () => {
  it('numbers orderedLists nested inside a bulletList inside a listItem', () => {
    const spy = spyStrategy();
    computeDecorations(
      d(ol(item('outer-1', ul(item('bullet-1', ol(item('surfaced'))))))),
      spy,
    );
    expect(spy.calls).toEqual([[1, 0], [1, 1]]);
  });

  it('numbers orderedLists nested inside a blockquote inside a listItem', () => {
    const spy = spyStrategy();
    computeDecorations(
      d(ol(item('outer-1', bq(ol(item('in-quote'), item('in-quote-2')))))),
      spy,
    );
    expect(spy.calls).toEqual([[1, 0], [1, 1], [2, 1]]);
  });

  it('assigns depth relative to the enclosing listItem, not to container chain length', () => {
    // Multiple non-ordered containers stacked between the outer ordered list
    // and the inner ordered list. Depth should still be 1, not 2 or 3.
    const spy = spyStrategy();
    computeDecorations(
      d(ol(item('outer', ul(item('bullet', bq(ol(item('deep')))))))),
      spy,
    );
    expect(spy.calls).toEqual([[1, 0], [1, 1]]);
  });

  it('handles mixed sibling ordered lists at the same container depth', () => {
    const spy = spyStrategy();
    computeDecorations(
      d(
        ol(
          item(
            'outer-1',
            ul(
              item('bullet-a', ol(item('nested-a1'), item('nested-a2'))),
              item('bullet-b', ol(item('nested-b1'))),
            ),
          ),
        ),
      ),
      spy,
    );
    // Outer: (1,0). First bullet's ordered: (1,1), (2,1). Second bullet's ordered: (1,1) — reset.
    expect(spy.calls).toEqual([[1, 0], [1, 1], [2, 1], [1, 1]]);
  });
});

describe('computeDecorations — descendThroughContainers: false (legacy mode)', () => {
  it('does not walk orderedLists nested inside a bulletList inside a listItem', () => {
    const spy = spyStrategy();
    computeDecorations(
      d(ol(item('outer-1', ul(item('bullet-1', ol(item('hidden'))))))),
      spy,
      false,
    );
    expect(spy.calls).toEqual([[1, 0]]);
  });

  it('still numbers directly nested orderedLists even with descent disabled', () => {
    const spy = spyStrategy();
    computeDecorations(
      d(ol(item('outer', ol(item('inner'))))),
      spy,
      false,
    );
    expect(spy.calls).toEqual([[1, 0], [1, 1]]);
  });
});

describe('computeDecorations — top-level mixed content', () => {
  it('numbers adjacent ordered lists regardless of bullets between them', () => {
    const doc = d(ol(item('first')), ul(item('bullet')), ol(item('second')));
    const markers = extractMarkers(computeDecorations(doc, alphanumericStrategy)).map((x) => x.marker);
    expect(markers).toEqual(['I.', 'I.']);
  });

  it('finds orderedLists inside a top-level blockquote', () => {
    const set = computeDecorations(
      d(bq(ol(item('a'), item('b')))),
      alphanumericStrategy,
    );
    expect(extractMarkers(set)).toEqual([
      { depth: '0', marker: 'I.' },
      { depth: '0', marker: 'II.' },
    ]);
  });
});

describe('computeDecorations — decoration attributes', () => {
  it('sets data-outline-depth and data-outline-marker on every list item decoration', () => {
    const doc = d(ol(item('a'), item('b', ol(item('c')))));
    const markers = extractMarkers(computeDecorations(doc, alphanumericStrategy));
    expect(markers).toEqual([
      { depth: '0', marker: 'I.' },
      { depth: '0', marker: 'II.' },
      { depth: '1', marker: 'A.' },
    ]);
  });

  it('passes custom strategy output verbatim into data-outline-marker', () => {
    const emojiStrategy: OutlineNumberingStrategy = {
      name: 'emoji',
      format: (counter, depth) => `🎯${counter}·${depth}`,
    };
    const doc = d(ol(item('a'), item('b')));
    const markers = extractMarkers(computeDecorations(doc, emojiStrategy)).map((x) => x.marker);
    expect(markers).toEqual(['🎯1·0', '🎯2·0']);
  });

  it('emits exactly one decoration per list item', () => {
    const doc = d(
      ol(
        item('a', ol(item('a-i'), item('a-ii'))),
        item('b'),
        item('c', ol(item('c-i'))),
      ),
    );
    const set = computeDecorations(doc, alphanumericStrategy);
    expect(set.find().length).toBe(6);
  });
});

describe('computeDecorations — renderMarkerInline (DOM widget mode)', () => {
  it('off by default: emits only node decorations', () => {
    const doc = d(ol(item('a'), item('b')));
    const set = computeDecorations(doc, alphanumericStrategy);
    const decos: any[] = set.find();
    // 2 list items × 1 node decoration each = 2 total when widget mode is off
    expect(decos.length).toBe(2);
    expect(decos.every((d: any) => d.type?.attrs?.['data-outline-marker'])).toBe(true);
  });

  it('renderMarkerInline=true: emits a widget decoration alongside each node decoration', () => {
    const doc = d(ol(item('a'), item('b')));
    const set = computeDecorations(doc, alphanumericStrategy, true, true);
    const decos: any[] = set.find();
    // 2 node decorations + 2 widget decorations = 4 total
    expect(decos.length).toBe(4);
    const widgets = decos.filter((d: any) => d.type?.toDOM != null || d.type?.spec?.toDOM != null);
    // widget decorations have a toDOM constructor on the type
    const nodeDecos = decos.filter((d: any) => d.type?.attrs?.['data-outline-marker']);
    expect(nodeDecos.length).toBe(2);
    expect(widgets.length + nodeDecos.length).toBeGreaterThanOrEqual(4);
  });

  it('renderMarkerInline=true on nested lists also produces widgets', () => {
    const doc = d(ol(item('a', ol(item('a-i'))), item('b')));
    const set = computeDecorations(doc, alphanumericStrategy, true, true);
    // 3 list items × (1 node + 1 widget) = 6 decorations
    expect(set.find().length).toBe(6);
  });
});

describe('outlineNumberingPlugin — ProseMirror plugin integration', () => {
  it('exposes its DecorationSet via OUTLINE_NUMBERING_KEY', () => {
    const state = EditorState.create({
      doc: d(ol(item('a'), item('b'))),
      plugins: [outlineNumberingPlugin()],
    });
    const decorations = OUTLINE_NUMBERING_KEY.getState(state);
    expect(decorations).toBeDefined();
    expect(decorations!.find().length).toBe(2);
  });

  it('defaults to alphanumericStrategy when no strategy is provided', () => {
    const state = EditorState.create({
      doc: d(ol(item('a'))),
      plugins: [outlineNumberingPlugin()],
    });
    const decorations = OUTLINE_NUMBERING_KEY.getState(state)!;
    expect(extractMarkers(decorations)).toEqual([{ depth: '0', marker: 'I.' }]);
  });

  it('honors a custom strategy', () => {
    const customStrategy: OutlineNumberingStrategy = {
      name: 'custom',
      format: (counter) => `<${counter}>`,
    };
    const state = EditorState.create({
      doc: d(ol(item('a'), item('b'))),
      plugins: [outlineNumberingPlugin({ strategy: customStrategy })],
    });
    const markers = extractMarkers(OUTLINE_NUMBERING_KEY.getState(state)!).map((x) => x.marker);
    expect(markers).toEqual(['<1>', '<2>']);
  });

  it('honors descendThroughContainers: false', () => {
    const state = EditorState.create({
      doc: d(ol(item('outer', ul(item('bullet', ol(item('hidden'))))))),
      plugins: [outlineNumberingPlugin({ descendThroughContainers: false })],
    });
    expect(OUTLINE_NUMBERING_KEY.getState(state)!.find().length).toBe(1);
  });
});

describe('computeDecorations — continueAcrossNodeTypes', () => {
  it('default ([]): every non-orderedList sibling resets the counter', () => {
    // [ol[I, II], paragraph, ol[I, II]] — paragraph is the break.
    const document = d(ol(item('a'), item('b')), p('break'), ol(item('c'), item('d')));
    const markers = extractMarkers(
      computeDecorations(document, alphanumericStrategy),
    ).map((x) => x.marker);
    expect(markers).toEqual(['I.', 'II.', 'I.', 'II.']);
  });

  it('with continueAcrossNodeTypes including paragraph: counter continues', () => {
    // Same doc as above, but paragraph is in the continue-set, so the
    // run carries: I, II, [paragraph], III, IV.
    const document = d(ol(item('a'), item('b')), p('soft-break'), ol(item('c'), item('d')));
    const markers = extractMarkers(
      computeDecorations(document, alphanumericStrategy, true, false, ['paragraph']),
    ).map((x) => x.marker);
    expect(markers).toEqual(['I.', 'II.', 'III.', 'IV.']);
  });

  it('non-listed sibling between continue-set siblings still resets the run', () => {
    // [ol[I, II], paragraph, blockquote, ol[I, II]] — blockquote isn't
    // in the continue-set even though paragraph is; the run resets at
    // the blockquote.
    const document = d(
      ol(item('a'), item('b')),
      p('soft'),
      bq(p('hard')),
      ol(item('c'), item('d')),
    );
    const markers = extractMarkers(
      computeDecorations(document, alphanumericStrategy, true, false, ['paragraph']),
    ).map((x) => x.marker);
    expect(markers).toEqual(['I.', 'II.', 'I.', 'II.']);
  });

  it('continuity applies independently at nested depths', () => {
    // listItem at depth 0 contains: ol[a], paragraph (in continue-set), ol[b].
    // Inner counters should continue: A, B (depth 1).
    const document = d(
      ol(
        item('outer-1',
          ol(item('inner-a')),
          p('soft'),
          ol(item('inner-b')),
        ),
      ),
    );
    const markers = extractMarkers(
      computeDecorations(document, alphanumericStrategy, true, false, ['paragraph']),
    ).map((x) => x.marker);
    expect(markers).toEqual(['I.', 'A.', 'B.']);
  });

  it('plugin honors continueAcrossNodeTypes via integration path', () => {
    const state = EditorState.create({
      doc: d(ol(item('a'), item('b')), p('soft'), ol(item('c'), item('d'))),
      plugins: [outlineNumberingPlugin({ continueAcrossNodeTypes: ['paragraph'] })],
    });
    const markers = extractMarkers(OUTLINE_NUMBERING_KEY.getState(state)!).map((x) => x.marker);
    expect(markers).toEqual(['I.', 'II.', 'III.', 'IV.']);
  });
});

describe('computeDecorations — skipItem (default: skipCardOnlyItems)', () => {
  it('does not number a card-only row', () => {
    const set = computeDecorations(d(ol(item('one'), cardRow(), item('two'))),
      alphanumericStrategy);
    const markers = extractMarkers(set).map((m) => m.marker);
    // The card row takes no marker, and — the point of the report — does not
    // consume the number either: the row after it is II, not III.
    expect(markers).toEqual(['I.', undefined, 'II.']);
  });

  it('still numbers a row that has words AND a card', () => {
    const withText = listItem.create(null, [p('Methods'), cardNode()]);
    const set = computeDecorations(d(ol(item('one'), withText, item('two'))),
      alphanumericStrategy);
    expect(extractMarkers(set).map((m) => m.marker)).toEqual(['I.', 'II.', 'III.']);
  });

  it('still numbers an EMPTY row someone is about to type into', () => {
    // The discriminator cannot be "has no text" — a new row has none either,
    // and its number must not appear only once the first key lands.
    const set = computeDecorations(d(ol(item('one'), item(''), item('two'))),
      alphanumericStrategy);
    expect(extractMarkers(set).map((m) => m.marker)).toEqual(['I.', 'II.', 'III.']);
  });

  it('still numbers a row whose only other child is a nested list', () => {
    // A row that merely groups a sublist is a row, not a card.
    const grouping = listItem.create(null, [p(''), ol(item('inner'))]);
    const set = computeDecorations(d(ol(item('one'), grouping, item('two'))),
      alphanumericStrategy);
    const markers = extractMarkers(set).map((m) => m.marker);
    expect(markers.filter((m) => m !== undefined)).toEqual(['I.', 'II.', 'A.', 'III.']);
  });

  it('keeps the depth attribute on a skipped row so it stays indented', () => {
    const set = computeDecorations(d(ol(cardRow())), alphanumericStrategy);
    const decos = extractMarkers(set);
    expect(decos.length).toBe(1);
    expect(decos[0].depth).toBe('0');
    expect(decos[0].marker).toBeUndefined();
  });

  it('still numbers a list nested INSIDE a skipped row', () => {
    const nested = listItem.create(null, [p(''), cardNode(), ol(item('inner'))]);
    const set = computeDecorations(d(ol(nested)), alphanumericStrategy);
    const markers = extractMarkers(set).map((m) => m.marker);
    expect(markers).toContain('A.');
  });

  it('numbers every row when numberEveryItem is passed', () => {
    const set = computeDecorations(d(ol(item('one'), cardRow(), item('two'))),
      alphanumericStrategy, true, false, [], numberEveryItem);
    expect(extractMarkers(set).map((m) => m.marker)).toEqual(['I.', 'II.', 'III.']);
  });

  it('takes a caller predicate over the default', () => {
    // A consumer that knows its own schema can be exact where the default
    // generalises — here, skip the second row whatever it holds.
    const skipSecond = (_item: any, info: any) => info.index === 1;
    const set = computeDecorations(d(ol(item('one'), item('two'), item('three'))),
      alphanumericStrategy, true, false, [], skipSecond);
    expect(extractMarkers(set).map((m) => m.marker)).toEqual(['I.', undefined, 'II.']);
  });

  it('reports depth, pos and index to the predicate', () => {
    const seen: any[] = [];
    computeDecorations(d(ol(item('one'), item('two'))), alphanumericStrategy,
      true, false, [], (_i: any, info: any) => { seen.push({ ...info }); return false; });
    expect(seen.map((s) => s.index)).toEqual([0, 1]);
    expect(seen.every((s) => s.depth === 0)).toBe(true);
    expect(seen[0].pos).toBeLessThan(seen[1].pos);
  });
});

describe('computeDecorations — numberHeadings', () => {
  const on = (node: PMNode) =>
    extractMarkers(computeDecorations(node, alphanumericStrategy, true, false, [], skipCardOnlyItems, true));

  it('off by default: headings take no marker and a list after one starts at I.', () => {
    const set = computeDecorations(d(h(2, 'Point'), ol(item('a'))), alphanumericStrategy);
    expect(extractMarkers(set)).toEqual([{ depth: '0', marker: 'I.' }]);
  });

  it('numbers h1/h2/h3 as I./A./1. and resets a level under each new parent', () => {
    expect(on(d(h(1, 'Intro'), h(2, 'One'), h(3, 'x'), h(3, 'y'), h(2, 'Two'), h(3, 'z'), h(1, 'Body'), h(2, 'Three'))).map((m) => m.marker))
      .toEqual(['I.', 'A.', '1.', '2.', 'B.', '1.', 'II.', 'A.']);
  });

  it('starts a list one level below its heading', () => {
    expect(on(d(h(2, 'Point'), ol(item('a'), item('b'))))).toEqual([
      { depth: '1', marker: 'A.' },
      { depth: '2', marker: '1.' },
      { depth: '2', marker: '2.' },
    ]);
  });

  it('shares one counter between a heading and the points at its level, so an h2 after h1 points continues them', () => {
    expect(on(d(h(1, 'Intro'), ol(item('a'), item('b')), h(2, 'Next'), ol(item('c')))).map((m) => m.marker))
      .toEqual(['I.', 'A.', 'B.', 'C.', '1.']);
  });

  it('keeps counting the points under one heading across a paragraph between them', () => {
    expect(on(d(h(1, 'Intro'), ol(item('a')), p('a note'), ol(item('b')))).map((m) => m.marker))
      .toEqual(['I.', 'A.', 'B.']);
  });

  it('numbers lists nested in a point one level deeper still', () => {
    expect(on(d(h(1, 'Intro'), ol(item('a', ol(item('b'))))))).toEqual([
      { depth: '0', marker: 'I.' },
      { depth: '1', marker: 'A.' },
      { depth: '2', marker: '1.' },
    ]);
  });

  it('renders an inline marker widget on a heading when renderMarkerInline is on', () => {
    const set = computeDecorations(d(h(1, 'Intro')), alphanumericStrategy, true, true, [], skipCardOnlyItems, true);
    const widgets = set.find().filter((deco: any) => !deco.type.attrs);
    expect(widgets.length).toBe(1);
  });

  it('plugin reads a function option and recomputes on a refresh meta without a doc change', () => {
    let enabled = false;
    const plugin = outlineNumberingPlugin({ numberHeadings: () => enabled });
    const state = EditorState.create({ doc: d(h(1, 'Intro')), plugins: [plugin] });
    expect(extractMarkers(OUTLINE_NUMBERING_KEY.getState(state))).toEqual([]);

    enabled = true;
    const untouched = state.apply(state.tr);
    expect(extractMarkers(OUTLINE_NUMBERING_KEY.getState(untouched))).toEqual([]);
    const refreshed = state.apply(state.tr.setMeta(OUTLINE_NUMBERING_KEY, { refresh: true }));
    expect(extractMarkers(OUTLINE_NUMBERING_KEY.getState(refreshed))).toEqual([{ depth: '0', marker: 'I.' }]);
  });
});

describe('computeDecorations — numberBlock (default: none)', () => {
  const doc3 = () => d(ol(item('a'), item('b')), cardNode(), ol(item('c')));

  it('default: a card between lists takes no number', () => {
    const set = computeDecorations(doc3(), alphanumericStrategy, true, false, ['card']);
    expect(extractMarkers(set).map((x) => x.marker)).toEqual(['I.', 'II.', 'III.']);
  });

  it('a numbered card takes the run\'s next number and the list after it continues', () => {
    const set = computeDecorations(doc3(), alphanumericStrategy, true, false, ['card'],
      skipCardOnlyItems, false, (node) => node.type.name === 'card');
    expect(extractMarkers(set)).toEqual([
      { depth: '0', marker: 'I.' },
      { depth: '0', marker: 'II.' },
      { depth: '0', marker: 'III.' },
      { depth: '0', marker: 'IV.' },
    ]);
  });

  it('a numbered card continues the run even when its type is not in continueAcrossNodeTypes', () => {
    const set = computeDecorations(doc3(), alphanumericStrategy, true, false, [],
      skipCardOnlyItems, false, (node) => node.type.name === 'card');
    expect(extractMarkers(set).map((x) => x.marker)).toEqual(['I.', 'II.', 'III.', 'IV.']);
  });

  it('numbers a card one level below the heading above it, sharing the list counter', () => {
    const set = computeDecorations(d(h(1, 'Intro'), ol(item('a')), cardNode(), ol(item('b'))),
      alphanumericStrategy, true, false, ['card'], skipCardOnlyItems, true,
      (node) => node.type.name === 'card');
    expect(extractMarkers(set).map((x) => x.marker)).toEqual(['I.', 'A.', 'B.', 'C.']);
  });

  it('is not asked about nodes inside a list item', () => {
    const asked: string[] = [];
    computeDecorations(d(ol(cardRow())), alphanumericStrategy, true, false, [],
      skipCardOnlyItems, false, (node) => { asked.push(node.type.name); return false; });
    expect(asked).not.toContain('card');
  });

  it('renders an inline marker widget for a numbered block when renderMarkerInline is on', () => {
    const set = computeDecorations(doc3(), alphanumericStrategy, true, true, ['card'],
      skipCardOnlyItems, false, (node) => node.type.name === 'card');
    const widgets = set.find().filter((x: any) => !x.type.attrs);
    expect(widgets.length).toBe(4);
  });

  it('plugin reads numberBlock live on a refresh', () => {
    let on = false;
    const plugin = outlineNumberingPlugin({ continueAcrossNodeTypes: ['card'],
      numberBlock: (node) => on && node.type.name === 'card' });
    let state = EditorState.create({ doc: doc3(), plugins: [plugin] });
    expect(extractMarkers(OUTLINE_NUMBERING_KEY.getState(state)!).map((x) => x.marker))
      .toEqual(['I.', 'II.', 'III.']);
    on = true;
    state = state.apply(state.tr.setMeta(OUTLINE_NUMBERING_KEY, { refresh: true }));
    expect(extractMarkers(OUTLINE_NUMBERING_KEY.getState(state)!).map((x) => x.marker))
      .toEqual(['I.', 'II.', 'III.', 'IV.']);
  });
});
