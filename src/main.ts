import '@logseq/libs';

import { AppBridge } from './bridge/bridge.ts';
import { t } from './core/i18n.ts';
import { errorMessage } from './core/types.ts';
import { BlockMarkerEditor, blockUuidAt, copyText, editingBlock, editorTextarea, hostDocument, pageNameOf, pickFilesInHost } from './editor/blocks.ts';
import { FailedUploads, type KeyValue } from './editor/failed.ts';
import { uploadIntoEditor, type FlowHandlers, type IncomingFile } from './editor/flow.ts';
import { tolerantStorage } from './fileStorage.ts';
import { fetchHttp, hasRequestProxy, netHttp, type NetLike } from './http.ts';
import { marker, markdownLink, pastedName } from './links.ts';
import { setLanguage } from './locales/language.ts';
import type { HttpClient } from './s3/client.ts';
import { DestinationStore, type StoreBackend } from './store/destinations.ts';
import { Panel } from './ui/panel.ts';
import { Uploads } from './uploads.ts';

interface PluginSettings {
  pasteUpload: boolean;
  dropUpload: boolean;
  pathTemplate: string;
  removeLocation: boolean;
}

function settings(): PluginSettings {
  const s = (logseq.settings ?? {}) as Partial<PluginSettings>;
  return {
    pasteUpload: s.pasteUpload !== false,
    dropUpload: s.dropUpload !== false,
    pathTemplate: typeof s.pathTemplate === 'string' ? s.pathTemplate : '',
    removeLocation: s.removeLocation !== false,
  };
}

/**
 * Destinations and keys live in the plugin's file storage
 * (`~/.logseq/storages/aktar/` on desktop): on this computer only, not in
 * the graph and not in Logseq's settings. Logseq has no secret store for
 * plugins, so keys are plain files there, readable by programs running as
 * the same user.
 */
function fileStorageBackend(storage: KeyValue): StoreBackend {
  const read = async (name: string) => {
    const value = await storage.getItem(name);
    return typeof value === 'string' && value !== '' ? value : null;
  };
  const write = async (name: string, value: string | null) => {
    if (value === null) await storage.removeItem(name);
    else await storage.setItem(name, value);
  };
  return { read, write, readSecret: read, writeSecret: write };
}

const ICON =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4"/><path d="m6 10 6-6 6 6"/><path d="M4 20h16"/></svg>';

async function main(): Promise<void> {
  try {
    const configs = await logseq.App.getUserConfigs();
    setLanguage(configs.preferredLanguage ?? '');
  } catch {
    setLanguage('');
  }

  logseq.useSettingsSchema([
    { key: 'pasteUpload', type: 'boolean', default: true, title: t('Upload pasted files'), description: t('Files pasted into a block go to your bucket and become links. Off: Logseq keeps them in the graph as usual.') },
    { key: 'dropUpload', type: 'boolean', default: true, title: t('Upload dropped files'), description: t('Files dropped on a block go to your bucket and become links.') },
    {
      key: 'pathTemplate',
      type: 'string',
      default: '',
      title: t('Path template'),
      description: t('Where uploads with keys on this computer go, for example logseq/{graph}/{year}/{short}.{ext}. Empty uses the destination’s own path. Variables: {graph} {page} {year} {month} {day} {date} {time} {short} {filename} {ext} {uuid} {random} {sha256}.'),
    },
    { key: 'removeLocation', type: 'boolean', default: true, title: t('Remove location from photos'), description: t('Takes the GPS position out of photos before they leave this computer.') },
  ]);

  const appInfo = (await logseq.App.getInfo().catch(() => null)) as { version?: string } | null;
  const net = (logseq as unknown as { Net?: NetLike }).Net;
  const proxied = Boolean(net) && hasRequestProxy(appInfo?.version);
  const http: HttpClient = proxied && net ? netHttp(net) : fetchHttp;

  const fileStorage = tolerantStorage(logseq.FileStorage);
  const backend = fileStorageBackend(fileStorage);
  const store = new DestinationStore(backend);
  await store.load();
  const bridge = new AppBridge(backend, store, http);
  const uploads = new Uploads(store, bridge, () => settings(), http);
  const failed = new FailedUploads(fileStorage);

  const appRoot = document.getElementById('app');
  if (!appRoot) throw new Error('Aktar: #app is missing from index.html');
  const panel = new Panel(
    {
      store,
      bridge,
      uploads,
      canReachApp: proxied,
      failedCount: async () => (await failed.list()).length,
      retryFailed: () => retryFailed(),
    },
    appRoot,
  );

  const applyTheme = (mode: string | undefined) => document.documentElement.setAttribute('data-theme', mode === 'dark' ? 'dark' : 'light');
  logseq.App.getUserConfigs()
    .then((c) => applyTheme(c.preferredThemeMode))
    .catch(() => undefined);
  logseq.App.onThemeModeChanged(({ mode }) => applyTheme(mode));

  if (proxied) void bridge.refresh();

  // MARK: Uploading

  async function graphContext(blockUuid: string | null) {
    const graph = await logseq.App.getCurrentGraph().catch(() => null);
    return { graph: graph?.name ?? '', page: await pageNameOf(blockUuid) };
  }

  function handlers(blockUuid: string | null): FlowHandlers {
    const destination = store.defaultDestination();
    const context = graphContext(blockUuid);
    return {
      upload: async (file, data) => {
        if (!destination) throw new Error(t('Add a destination in Aktar’s settings first.'));
        const uploaded = await uploads.upload(data, file.filename, destination, await context);
        return markdownLink(uploaded.url, file.filename);
      },
      failed: async (file, data, error) => {
        const reason = errorMessage(error);
        console.error('Aktar: upload failed', error);
        if (!data) {
          void logseq.UI.showMsg(t('Couldn’t read {0}.', file.filename), 'error');
          return marker(file.id, t('Couldn’t read {0}.', file.filename));
        }
        await failed.keep({ id: file.id, filename: file.filename, blockUuid, failedAt: Date.now(), error: reason }, data);
        void logseq.UI.showMsg(t('Couldn’t upload {0}: {1} The file is kept; run “Aktar: Retry failed uploads” to send it again.', file.filename, reason), 'error', { timeout: 10000 });
        return marker(file.id, t('Upload failed: {0}. Run “Aktar: Retry failed uploads”.', file.filename));
      },
      gone: async (file, text, uploaded) => {
        if (!uploaded) return;
        const copied = await copyText(text);
        void logseq.UI.showMsg(
          copied ? t('{0} is uploaded, but its placeholder was gone from the block. The link is on the clipboard.', file.filename) : t('{0} is uploaded, but its placeholder was gone from the block: {1}', file.filename, text),
          'warning',
          { timeout: 10000 },
        );
      },
    };
  }

  function incoming(files: File[]): IncomingFile[] {
    return files.map((file) => ({ filename: pastedName(file.name, file.type), read: async () => new Uint8Array(await file.arrayBuffer()) }));
  }

  async function uploadInto(files: File[], blockUuid: string, mode: 'cursor' | 'append'): Promise<void> {
    const result = await uploadIntoEditor(incoming(files), new BlockMarkerEditor(blockUuid, mode), handlers(blockUuid));
    if (result.uploaded > 1 && result.failed === 0) void logseq.UI.showMsg(t('{0} files are uploaded.', result.uploaded), 'success');
  }

  let warnedNotReady = false;
  /** The default destination when an upload can be tried now; otherwise null, and the user is told once why. */
  function readyDestination() {
    const destination = store.defaultDestination();
    if (destination && uploads.canUpload(destination)) return destination;
    if (!warnedNotReady && destination) {
      warnedNotReady = true;
      void logseq.UI.showMsg(t('The keys for “{0}” aren’t on this computer, so Logseq keeps this file as usual. Add them in Aktar’s settings.', destination.name), 'warning', { timeout: 8000 });
    }
    return null;
  }

  async function retryFailed(): Promise<void> {
    const entries = await failed.list();
    if (entries.length === 0) {
      void logseq.UI.showMsg(t('No failed uploads to retry.'));
      return;
    }
    const destination = readyDestination();
    if (!destination) return;
    let done = 0;
    for (const entry of entries) {
      const kept = await failed.read(entry.id);
      if (!kept) continue;
      try {
        const uploaded = await uploads.upload(kept.data, entry.filename, destination, await graphContext(entry.blockUuid));
        const link = markdownLink(uploaded.url, entry.filename);
        const replaced = entry.blockUuid ? await new BlockMarkerEditor(entry.blockUuid, 'append').replace(entry.id, link).catch(() => false) : false;
        if (!replaced) {
          await copyText(link);
          void logseq.UI.showMsg(t('{0} is uploaded, but its placeholder was gone from the block. The link is on the clipboard.', entry.filename), 'warning', { timeout: 10000 });
        }
        await failed.remove(entry.id);
        done++;
      } catch (error) {
        void logseq.UI.showMsg(t('Couldn’t upload {0}: {1}', entry.filename, errorMessage(error)), 'error', { timeout: 10000 });
      }
    }
    if (done > 0) void logseq.UI.showMsg(done === 1 ? t('1 file is uploaded.') : t('{0} files are uploaded.', done), 'success');
  }

  async function uploadFromDisk(): Promise<void> {
    const blockUuid = (await editingBlock()) ?? (await logseq.Editor.getCurrentBlock().catch(() => null))?.uuid ?? null;
    if (!blockUuid) {
      void logseq.UI.showMsg(t('Click into a block first, then upload.'), 'warning');
      return;
    }
    if (!store.defaultDestination()) {
      panel.open('home', t('Add a destination first.'));
      return;
    }
    if (!readyDestination()) return;
    const position = (await logseq.Editor.getEditingCursorPosition().catch(() => null))?.pos;
    const files = await (pickFilesInHost() ?? panel.pickFiles());
    if (files.length === 0) return;
    const editing = await editingBlock();
    if (editing !== blockUuid) await logseq.Editor.editBlock(blockUuid, position === undefined ? undefined : { pos: position }).catch(() => undefined);
    await uploadInto(files, blockUuid, 'cursor');
  }

  // MARK: Paste and drop

  const host = hostDocument();
  if (host) {
    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || !settings().pasteUpload) return;
      if (!editorTextarea(event.target)) return;
      const files = Array.from(event.clipboardData?.files ?? []);
      if (files.length === 0 || !store.defaultDestination() || !readyDestination()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void (async () => {
        const blockUuid = await editingBlock();
        if (!blockUuid) {
          void logseq.UI.showMsg(t('Click into a block first, then upload.'), 'warning');
          return;
        }
        await uploadInto(files, blockUuid, 'cursor');
      })().catch((error) => void logseq.UI.showMsg(errorMessage(error), 'error'));
    };
    const onDrop = (event: DragEvent) => {
      if (event.defaultPrevented || !settings().dropUpload) return;
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      const inEditor = Boolean(editorTextarea(event.target));
      const targetBlock = blockUuidAt(event.target);
      if (!inEditor && !targetBlock) return;
      if (!store.defaultDestination() || !readyDestination()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void (async () => {
        const editing = inEditor ? await editingBlock() : null;
        const blockUuid = editing ?? targetBlock;
        if (!blockUuid) return;
        await uploadInto(files, blockUuid, editing ? 'cursor' : 'append');
      })().catch((error) => void logseq.UI.showMsg(errorMessage(error), 'error'));
    };
    host.addEventListener('paste', onPaste, true);
    host.addEventListener('drop', onDrop, true);
    // Logseq's window outlives the plugin: without this, a plugin that was
    // updated, reloaded or turned off would still take pastes and drop them.
    logseq.beforeunload(async () => {
      host.removeEventListener('paste', onPaste, true);
      host.removeEventListener('drop', onDrop, true);
    });
  } else {
    console.info('Aktar: Logseq’s window isn’t reachable here, so paste and drop are left to Logseq. “Upload a file with Aktar” still works.');
  }

  // MARK: Commands

  logseq.provideModel({
    openPanel: () => panel.open(),
  });
  logseq.App.registerUIItem('toolbar', {
    key: 'aktar',
    template: `<a class="button" data-on-click="openPanel" title="Aktar">${ICON}</a>`,
  });
  logseq.Editor.registerSlashCommand(t('Upload a file with Aktar'), async () => {
    await uploadFromDisk().catch((error) => void logseq.UI.showMsg(errorMessage(error), 'error'));
  });
  logseq.App.registerCommandPalette({ key: 'aktar-upload-file', label: t('Aktar: Upload a file') }, () => void uploadFromDisk().catch((error) => void logseq.UI.showMsg(errorMessage(error), 'error')));
  logseq.App.registerCommandPalette({ key: 'aktar-open-settings', label: t('Aktar: Destinations and settings') }, () => panel.open());
  logseq.App.registerCommandPalette({ key: 'aktar-retry-failed', label: t('Aktar: Retry failed uploads') }, () => void retryFailed());

}

logseq.ready(main).catch((error) => console.error('Aktar failed to start', error));
