# @bwthomas/outline-numbering

Framework-agnostic ProseMirror plugin (with Tiptap wrapper) for nested ordered-list numbering with pluggable strategies.

- **Alphanumeric** (Harvard / Purdue OWL) — `I. A. 1. a.`
- **Decimal** — `1. 2. 3.` at every depth (pair with CSS counters for `1.1.1.` composition)
- **Legal** — `I. A. 1. a. (1) (a) (i)` across 7 levels
- **Arabic flat** — plain numbered lists
- **Lower Roman flat** — `i. ii. iii.`
- **Custom** — any `(counter, depth) → string` you like (emoji, CJK, whatever)

## Install

```sh
npm install @bwthomas/outline-numbering
```

Peer deps: `prosemirror-state`, `prosemirror-view`. `@tiptap/core` is required only if you use the Tiptap wrapper.

## Usage

### Tiptap

```ts
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { OutlineNumbering } from '@bwthomas/outline-numbering/tiptap';
import { decimalStrategy } from '@bwthomas/outline-numbering';

new Editor({
  extensions: [
    StarterKit,
    OutlineNumbering.configure({ strategy: decimalStrategy }),
  ],
});
```

### Raw ProseMirror

```ts
import { EditorState } from 'prosemirror-state';
import { outlineNumberingPlugin, alphanumericStrategy } from '@bwthomas/outline-numbering';

const state = EditorState.create({
  doc: myDoc,
  plugins: [
    outlineNumberingPlugin({ strategy: alphanumericStrategy }),
    ...otherPlugins,
  ],
});
```

### CSS

The plugin only attaches data attributes. Style the markers yourself:

```css
ol li[data-outline-marker] {
  position: relative;
  padding-left: 2.5em;
  list-style: none;
}

ol li[data-outline-marker]::before {
  content: attr(data-outline-marker);
  position: absolute;
  left: 0;
  width: 2em;
  text-align: right;
  opacity: 0.8;
}
```

## Strategies

```ts
import {
  alphanumericStrategy,  // I. A. 1. a. — the default
  harvardStrategy,       // alias for alphanumericStrategy
  purdueOwlStrategy,     // alias for alphanumericStrategy
  decimalStrategy,       // 1. at every depth
  legalStrategy,         // I. A. 1. a. (1) (a) (i) over 7 levels
  arabicStrategy,        // 1. at every depth
  lowerRomanStrategy,    // i. at every depth
} from '@bwthomas/outline-numbering';
```

### Custom strategies

```ts
import type { OutlineNumberingStrategy } from '@bwthomas/outline-numbering';

const emojiStrategy: OutlineNumberingStrategy = {
  name: 'emoji',
  format(counter, depth) {
    const glyphs = ['🎯', '✦', '🔹', '▸'];
    return `${glyphs[depth % glyphs.length]} `;
  },
};
```

The `format` function must be pure. It's called once per list item during every walk of the document.

## Options

```ts
outlineNumberingPlugin({
  strategy: alphanumericStrategy,
  descendThroughContainers: true,
});
```

- **`strategy`** — any `OutlineNumberingStrategy`. Default: `alphanumericStrategy`.
- **`descendThroughContainers`** — when `true` (default), ordered lists nested inside non-ordered containers (bullet lists, blockquotes, custom blocks) within a list item are discovered and numbered one level deeper than the enclosing item. When `false`, only ordered lists that are direct children of a list item are walked.
- **`skipItem`** — `(item, {depth, pos, index}) => boolean`. A row this returns `true` for is passed over entirely: it takes no marker **and does not advance the counter**, so the row after it gets the number this one would have had. It keeps its `data-outline-depth`, and its children are still walked, so a nested list inside a skipped row still numbers. Default: `skipCardOnlyItems`.
- **`numberHeadings`** — `boolean | () => boolean`. When on, headings outside list items are numbered as outline levels: `h1` at depth 0 (`I.`), `h2` at depth 1 (`A.`), `h3` at depth 2 (`1.`). An ordered list after a heading starts one level below it, and a heading shares its level's counter with the points there, so an `h2` after two points under an `h1` reads `C.`. Each level resets under a new parent heading. Pass a function to toggle it at runtime, then dispatch `tr.setMeta(OUTLINE_NUMBERING_KEY, { refresh: true })` to recompute without a document change. Default: `false`.
- **`numberBlock`** — `(node, {depth, pos}) => boolean`. Asked about each block outside a list item that is neither a heading nor an ordered list. One it returns `true` for takes the run's next number at the level of the lists around it, and the run carries on past it, so `[ol[1, 2], card, ol[3]]` reads `I.`, `II.`, `III.` (the card), `IV.`. It is read on every recompute, so it can be toggled at runtime with the same `refresh` meta as `numberHeadings`. Default: numbers no such block.

### `skipCardOnlyItems` — the default, and why it changed in 0.4.0

**Breaking:** before 0.4.0 every `listItem` took a number. The default now passes over a row that holds no words of its own but does hold another, non-list block — a citation card, a callout, an embed. Such a row is a *container* a reader does not count, so numbering it makes the outline's numbering disagree with what the reader sees. Pass `numberEveryItem` as `skipItem` to restore the old behaviour exactly.

The test is on the row's **leading child**, not on "does the row contain any text", and that distinction is load-bearing. A citation-style node typically declares `content: 'text*'`, so it *is* a textblock carrying text — the very shape a "row with no words" test reads as words. Since `listItem` content is `paragraph block*`, a row's first child is always its own structural paragraph, and whether *that* is empty is what separates a row someone wrote in from a row that is only a container.

```
listItem(paragraph("Methods"))              → numbered. Has words.
listItem(paragraph(""))                     → numbered. An empty row someone is
                                              about to type into must keep its
                                              number, or it appears on keypress.
listItem(paragraph(""), citation(…))        → SKIPPED. A card-only row.
listItem(paragraph("Methods"), citation(…)) → numbered. The card is beside words.
listItem(paragraph(""), orderedList(…))     → numbered. A row that only groups a
                                              sublist is still a row.
```

## API

```ts
// Framework-agnostic
import {
  outlineNumberingPlugin,   // (options?) => Plugin<DecorationSet>
  computeDecorations,       // (doc, strategy, descendThroughContainers?) => DecorationSet
  OUTLINE_NUMBERING_KEY,    // PluginKey — use to read plugin state from other plugins
  OutlineNumberingStrategy,
  OutlineNumberingPluginOptions,
  OutlineNumberingItemInfo,
  skipCardOnlyItems,        // default skipItem predicate
  numberEveryItem,          // pre-0.4 behaviour: every row numbers
  toRoman,
  toLetter,
  // ...all named strategies
} from '@bwthomas/outline-numbering';

// Tiptap wrapper
import { OutlineNumbering, OutlineNumberingOptions } from '@bwthomas/outline-numbering/tiptap';
```

## Things to keep in mind if you fork this

Short list of conventions worth preserving if you take this in a different direction:

- **Support both raw ProseMirror and Tiptap from a single package.** The main entry (`./`) is framework-neutral; the Tiptap wrapper lives at the `/tiptap` subpath. `@tiptap/core` is declared as an optional peer via `peerDependenciesMeta`, so raw-PM users don't get pulled into the Tiptap dep tree. Keep this split if you keep the repo; drop it only if you deliberately commit to one framework.
- **Strategies are pure.** `format(counter, depth) → string`, same inputs → same output, no closures over mutable state. The plugin invokes them during a walk and assumes no side effects.
- **Keep the plugin render-only.** It attaches data attributes; it never manipulates the document or dispatches transactions. That's what keeps it composable with collaborative editing (Yjs) and undo/redo — the walker runs against the current doc and produces decorations, full stop.
- **Alphanumeric is the canonical name; `harvardStrategy` / `purdueOwlStrategy` are aliases.** If you add more, prefer the technical/neutral name as primary and informal names as aliases.
- **Future: consider wrappers for Lexical, Slate, other editor frameworks.** The walker is framework-agnostic in principle — only the plugin lifecycle differs.

## License

MIT — see [LICENSE](./LICENSE).
