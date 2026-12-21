// Browser stand-ins for the other server-only modules the Notion importer uses (vite.demo.config.ts swaps them in).
import { BlockNoteEditor } from '@blocknote/core';

// node:crypto
export const randomUUID = () => crypto.randomUUID();

// jsdom: the browser parses HTML itself. Documents made this way never load pictures or run scripts.
export class JSDOM {
  window: { document: Document };
  constructor(html: string) {
    this.window = { document: new DOMParser().parseFromString(html, 'text/html') };
  }
}

// @blocknote/server-util: the same editor, without the fake DOM.
export const getDocument = () => document;
export class ServerBlockNoteEditor {
  static create(opts: any) {
    return BlockNoteEditor.create(opts);
  }
}
