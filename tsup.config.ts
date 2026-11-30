import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    tiptap: 'src/tiptap.ts',
  },
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  treeshake: true,
  splitting: true, // one shared chunk, so index and tiptap hold the same OUTLINE_NUMBERING_KEY
  external: [
    '@tiptap/core',
    'prosemirror-state',
    'prosemirror-view',
    'prosemirror-model',
  ],
});
