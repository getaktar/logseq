import '@logseq/libs';

import { findMarker, replaceMarker, spacedAfter } from '../links.ts';
import type { MarkerEditor } from './flow.ts';

/**
 * Logseq's own document, where blocks are edited. The plugin runs in a
 * frame of its own; with `effect` on it shares Logseq's origin and can
 * reach it. Null when it can't (the web app, or `effect` turned off), and
 * then paste and drop are left to Logseq.
 */
export function hostDocument(): Document | null {
  try {
    const doc = window.top?.document;
    return doc && doc !== document ? doc : null;
  } catch {
    return null;
  }
}

/** The textarea a block is edited in, when the event happened in one. */
export function editorTextarea(target: EventTarget | null): HTMLTextAreaElement | null {
  const element = target as Element | null;
  if (!element || typeof element.closest !== 'function') return null;
  const textarea = element.closest('textarea');
  return textarea && textarea.closest('.editor-inner') ? (textarea as HTMLTextAreaElement) : null;
}

/** The UUID of the block an element belongs to (`blockid` on the block's element). */
export function blockUuidAt(target: EventTarget | null): string | null {
  const element = target as Element | null;
  if (!element || typeof element.closest !== 'function') return null;
  return element.closest('[blockid]')?.getAttribute('blockid') ?? null;
}

/** A block's text in file graphs (`content`) and DB graphs (`title`). */
function blockText(block: { content?: unknown; title?: unknown } | null): string | null {
  if (!block) return null;
  if (typeof block.content === 'string') return block.content;
  return typeof block.title === 'string' ? block.title : null;
}

/** The block being edited, if any. */
export async function editingBlock(): Promise<string | null> {
  const editing = await logseq.Editor.checkEditing();
  return typeof editing === 'string' ? editing : null;
}

/** The open editor's text up to the cursor, or '' when there's no open editor. */
function textBeforeCursor(): string {
  const doc = hostDocument();
  const textarea = editorTextarea(doc?.activeElement ?? null) ?? doc?.querySelector<HTMLTextAreaElement>('.editor-inner textarea') ?? null;
  return textarea ? textarea.value.slice(0, textarea.selectionStart) : '';
}

/**
 * Replaces the marker in the editor's textarea when the block is open, the
 * way typing would (so Logseq saves it as usual). False when no open
 * editor has it.
 */
function replaceInOpenEditor(id: string, text: string): boolean {
  const doc = hostDocument();
  if (!doc) return false;
  for (const textarea of Array.from(doc.querySelectorAll<HTMLTextAreaElement>('.editor-inner textarea'))) {
    const at = findMarker(textarea.value, id);
    if (!at) continue;
    textarea.setRangeText(text, at.start, at.end, 'preserve');
    textarea.dispatchEvent(new (doc.defaultView?.Event ?? Event)('input', { bubbles: true }));
    return true;
  }
  return false;
}

/**
 * Markers in one block: inserted at the cursor of the block being edited,
 * or added to the end of a block that isn't open (a drop on it).
 */
export class BlockMarkerEditor implements MarkerEditor {
  readonly blockUuid: string;
  private readonly mode: 'cursor' | 'append';

  constructor(blockUuid: string, mode: 'cursor' | 'append') {
    this.blockUuid = blockUuid;
    this.mode = mode;
  }

  async insert(text: string): Promise<void> {
    if (this.mode === 'cursor' && (await editingBlock()) === this.blockUuid) {
      await logseq.Editor.insertAtEditingCursor(spacedAfter(textBeforeCursor(), text));
      return;
    }
    const current = blockText(await logseq.Editor.getBlock(this.blockUuid)) ?? '';
    await logseq.Editor.updateBlock(this.blockUuid, current.trim() ? `${current.replace(/\s+$/, '')}\n${text}` : text);
  }

  async replace(id: string, text: string): Promise<boolean> {
    if (replaceInOpenEditor(id, text)) return true;
    const current = blockText(await logseq.Editor.getBlock(this.blockUuid));
    const next = current === null ? null : replaceMarker(current, id, text);
    if (next === null) return false;
    await logseq.Editor.updateBlock(this.blockUuid, next);
    return true;
  }
}

/** The page a block is on, as its name ("Projects/Aktar" for a namespaced page). */
export async function pageNameOf(blockUuid: string | null): Promise<string> {
  try {
    const block = blockUuid ? await logseq.Editor.getBlock(blockUuid) : null;
    const page = block?.page?.id ? await logseq.Editor.getPage(block.page.id) : await logseq.Editor.getCurrentPage();
    const named = page as { originalName?: unknown; title?: unknown; name?: unknown } | null;
    for (const value of [named?.originalName, named?.title, named?.name]) if (typeof value === 'string' && value) return value;
  } catch {
    // The page name is only used in path templates.
  }
  return '';
}

/** Puts text on the clipboard, through Logseq's window when the plugin's own can't. */
export async function copyText(text: string): Promise<boolean> {
  for (const clipboard of [hostDocument()?.defaultView?.navigator.clipboard, navigator.clipboard]) {
    try {
      if (clipboard) {
        await clipboard.writeText(text);
        return true;
      }
    } catch {
      // Try the next one.
    }
  }
  return false;
}

/**
 * Lets the user pick files, with a file input in Logseq's window (the
 * plugin's own is hidden). Null when that isn't possible here.
 */
export function pickFilesInHost(): Promise<File[]> | null {
  const doc = hostDocument();
  if (!doc) return null;
  return new Promise((resolve) => {
    const input = doc.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.style.display = 'none';
    const done = (files: File[]) => {
      input.remove();
      resolve(files);
    };
    input.addEventListener('change', () => done(Array.from(input.files ?? [])), { once: true });
    input.addEventListener('cancel', () => done([]), { once: true });
    doc.body.appendChild(input);
    input.click();
  });
}
