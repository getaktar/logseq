import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FailedUploads, base64ToBytes, bytesToBase64, type KeyValue } from '../src/editor/failed.ts';
import { uploadIntoEditor, type MarkerEditor } from '../src/editor/flow.ts';
import { tolerantStorage } from '../src/fileStorage.ts';
import { hasRequestProxy, netHttp, type NetLike } from '../src/http.ts';
import { spacedAfter } from '../src/links.ts';
import { findMarker, marker, markdownLabel, markdownLink, markdownTarget, pastedName, replaceMarker } from '../src/links.ts';
import { addFromTransfer, checkDestination, manualDestination, transferErrorMessage } from '../src/setup.ts';
import { DestinationStore, secretName } from '../src/store/destinations.ts';
import { memoryBackend } from './helpers.ts';
import { openTransfer } from '../src/core/transfer.ts';
import { CODE, FULL } from './transferVectors.ts';

function memoryKV(): KeyValue & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: async (key) => map.get(key),
    setItem: async (key, value) => void map.set(key, value),
    removeItem: async (key) => void map.delete(key),
    allKeys: async () => [...map.keys()],
  };
}

/** A note as one string, with a cursor at its end. */
function textEditor(initial = ''): MarkerEditor & { text: string } {
  const editor = {
    text: initial,
    insert: async (text: string) => void (editor.text += text),
    replace: async (id: string, text: string) => {
      const next = replaceMarker(editor.text, id, text);
      if (next === null) return false;
      editor.text = next;
      return true;
    },
  };
  return editor;
}

const file = (filename: string, content = 'x') => ({ filename, read: async () => new TextEncoder().encode(content) });

// MARK: Links

test('markdown links embed images and name other files', () => {
  assert.equal(markdownLink('https://f.example.com/a.png', 'Shot 1.png'), '![Shot 1](https://f.example.com/a.png)');
  assert.equal(markdownLink('https://f.example.com/r.pdf', 'report [v2].pdf'), '[report \\[v2\\].pdf](https://f.example.com/r.pdf)');
  assert.equal(markdownTarget('https://f.example.com/a b.png'), '<https://f.example.com/a b.png>');
  assert.equal(markdownLabel('two\nlines'), 'two lines');
});

test('pasted screenshots get a dated name, named files keep theirs', () => {
  const date = new Date(2026, 10, 26, 14, 30, 12);
  assert.equal(pastedName('image.png', 'image/png', date), 'Pasted image 2026-11-26 143012.png');
  assert.equal(pastedName('', 'image/jpeg', date), 'Pasted image 2026-11-26 143012.jpg');
  assert.equal(pastedName('blob', '', date), 'Pasted image 2026-11-26 143012.png');
  assert.equal(pastedName('diagram.png', 'image/png', date), 'diagram.png');
  assert.equal(pastedName('notes', 'text/plain', date), 'notes.txt');
});

test('markers are found by ID and keep the text around them', () => {
  const m = marker('0a1b2c3d', 'Uploading `x`.png…');
  assert.equal(m, '`Uploading x .png… [aktar:0a1b2c3d]`');
  const text = `before ${m} after`;
  assert.deepEqual(findMarker(text, '0a1b2c3d'), { start: 7, end: 7 + m.length });
  assert.equal(replaceMarker(text, '0a1b2c3d', '![x](u)'), 'before ![x](u) after');
  assert.equal(replaceMarker(text, 'ffffffff', 'y'), null);
  assert.equal(findMarker(text, '.*'), null, 'IDs are never patterns');
});

// MARK: Flow

test('pasted files become links in order, failures are kept and marked', async () => {
  const editor = textEditor('Note: ');
  const kept: string[] = [];
  const result = await uploadIntoEditor([file('a.png'), file('b.txt'), file('c.png')], editor, {
    upload: async (f) => {
      if (f.filename === 'a.png') assert.match(editor.text, /Uploading c\.png…/, 'every marker is in before the first upload');
      if (f.filename === 'b.txt') throw new Error('offline');
      return markdownLink(`https://f.example.com/${f.filename}`, f.filename);
    },
    failed: async (f, data) => {
      kept.push(`${f.filename}:${data?.byteLength}`);
      return marker(f.id, `Upload failed: ${f.filename}`);
    },
    gone: async () => assert.fail('no marker was deleted'),
  });
  assert.deepEqual(result, { uploaded: 2, failed: 1 });
  assert.deepEqual(kept, ['b.txt:1']);
  assert.match(editor.text, /^Note: !\[a\]\(https:\/\/f\.example\.com\/a\.png\)\n`Upload failed: b\.txt \[aktar:[0-9a-f]{8}\]`\n!\[c\]\(https:\/\/f\.example\.com\/c\.png\)$/);
});

test('a few files go up at once, and the note is changed one link at a time', async () => {
  // Reads, waits and writes back, as a real note does: changes that overlap would lose links.
  let text = '';
  const editor: MarkerEditor = {
    insert: async (added) => void (text += added),
    replace: async (id, link) => {
      const read = text;
      await new Promise((resolve) => setTimeout(resolve, 3));
      const next = replaceMarker(read, id, link);
      if (next !== null) text = next;
      return next !== null;
    },
  };
  let running = 0;
  let most = 0;
  const names = ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt', 'f.txt'];
  const result = await uploadIntoEditor(names.map((name) => file(name)), editor, {
    upload: async (f) => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 2));
      running--;
      return f.filename;
    },
    failed: async () => assert.fail('nothing failed'),
    gone: async () => assert.fail('no marker was deleted'),
  });
  assert.deepEqual(result, { uploaded: 6, failed: 0 });
  assert.equal(most, 3);
  assert.equal(text, names.join('\n'));
});

test('a deleted marker hands the link over instead of losing it', async () => {
  const editor = textEditor();
  const handed: string[] = [];
  await uploadIntoEditor([file('a.png')], editor, {
    upload: async () => {
      editor.text = '';
      return '![a](u)';
    },
    failed: async () => assert.fail('nothing failed'),
    gone: async (_f, text, uploaded) => void handed.push(`${uploaded}:${text}`),
  });
  assert.deepEqual(handed, ['true:![a](u)']);
});

test('failed uploads keep their bytes and come back', async () => {
  const kv = memoryKV();
  const failed = new FailedUploads(kv);
  const bytes = new Uint8Array(70_000).map((_, i) => (i * 7) & 0xff);
  await failed.keep({ id: '0a1b2c3d', filename: 'a.png', blockUuid: 'u1', failedAt: 2, error: 'offline' }, bytes);
  await failed.keep({ id: '1a1b2c3d', filename: 'b.png', blockUuid: null, failedAt: 1, error: 'offline' }, new Uint8Array([1]));
  kv.map.set('unrelated', 'x');
  assert.deepEqual((await failed.list()).map((e) => e.filename), ['b.png', 'a.png']);
  const back = await failed.read('0a1b2c3d');
  assert.deepEqual(back?.data, bytes);
  assert.equal(back?.entry.blockUuid, 'u1');
  await failed.remove('0a1b2c3d');
  assert.equal(await failed.read('0a1b2c3d'), null);
  assert.deepEqual(base64ToBytes(bytesToBase64(new Uint8Array([0, 255, 128]))), new Uint8Array([0, 255, 128]));
});

// MARK: Destinations

test('destinations keep keys apart and know which have them', async () => {
  const backend = memoryBackend();
  const store = new DestinationStore(backend);
  const destination = await addFromTransfer(store, FULL, CODE);
  assert.equal(store.defaultDestination()?.id, destination.id);
  assert.equal(store.hasKeys(destination.id), true);
  assert.ok(!backend.plain.get('destinations')?.includes('example-secret'), 'no keys among the destinations');
  assert.ok(backend.secrets.get(secretName(destination.id))?.includes('example-secret'));

  const reloaded = new DestinationStore(backend);
  await reloaded.load();
  assert.equal(reloaded.hasKeys(destination.id.toLowerCase()), true);
  assert.equal((await reloaded.credentials(destination.id))?.accessKeyId, 'EXAMPLEACCESSKEYID000');

  await reloaded.remove(destination.id);
  assert.equal(reloaded.all().length, 0);
  assert.equal(reloaded.hasKeys(destination.id), false);
  assert.equal(backend.secrets.size, 0);
});

test('a wrong transfer code says so', async () => {
  const store = new DestinationStore(memoryBackend());
  await assert.rejects(addFromTransfer(store, FULL, 'K7P2QX9M4TRX'), (error) => transferErrorMessage(error).includes('doesn’t open this link'));
  assert.equal(store.all().length, 0);
  assert.ok(await openTransfer(FULL, CODE));
});

test('manual destinations: R2 from an account ID, errors per field', () => {
  const r2 = manualDestination(
    { preset: 'cloudflareR2', accountID: '0123456789abcdef0123456789abcdef', endpoint: '', region: '', bucket: ' shots ', publicBaseURL: 'https://files.example.com/', accessKeyId: 'AK', secretAccessKey: 'SK' },
    'ID1',
  );
  assert.ok('destination' in r2);
  assert.equal(r2.destination.endpoint, 'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com');
  assert.equal(r2.destination.region, 'auto');
  assert.equal(r2.destination.bucket, 'shots');
  assert.equal(r2.destination.publicBaseURL, 'https://files.example.com');
  assert.deepEqual(r2.credentials, { accessKeyId: 'AK', secretAccessKey: 'SK' });

  const bad = manualDestination({ preset: 'minIO', accountID: '', endpoint: 'minio.local', region: '', bucket: '', publicBaseURL: 'x', accessKeyId: '', secretAccessKey: '' });
  assert.ok('errors' in bad);
  assert.deepEqual(Object.keys(bad.errors).sort(), ['accessKeyId', 'bucket', 'endpoint', 'publicBaseURL', 'region', 'secretAccessKey']);
});

test('the test upload decides what saving asks', async () => {
  assert.deepEqual(await checkDestination(async () => ({ bucketReachable: true, writable: true, publicLink: { kind: 'reachable' } })), { kind: 'ok' });
  assert.equal((await checkDestination(async () => ({ bucketReachable: true, writable: false, publicLink: null }))).kind, 'notWritable');
  assert.equal((await checkDestination(async () => ({ bucketReachable: true, writable: true, publicLink: { kind: 'status', status: 403 } }))).kind, 'publicUnreachable');
  assert.equal((await checkDestination(async () => Promise.reject(new Error('nope')))).kind, 'failed');
});

// MARK: HTTP through Logseq

test('requests through Logseq’s proxy keep bytes, status and headers', async () => {
  const seen: unknown[] = [];
  const net: NetLike = {
    request: async (options) => {
      seen.push(options);
      return { status: 404, headers: { 'Content-Type': 'application/xml' }, body: new TextEncoder().encode('<Error/>').buffer };
    },
  };
  const response = await netHttp(net)({ url: 'https://s3.example.com/b/k', method: 'PUT', headers: { 'x-amz-date': 'd' }, body: new Uint8Array([1, 2]).buffer });
  assert.equal(response.status, 404);
  assert.equal(response.headers['content-type'], 'application/xml');
  assert.equal(response.text, '<Error/>');
  assert.deepEqual(seen, [{ url: 'https://s3.example.com/b/k', method: 'PUT', headers: { 'x-amz-date': 'd' }, body: new Uint8Array([1, 2]).buffer, responseType: 'arraybuffer' }]);

  const failing: NetLike = { request: async () => ({ _payload: { message: 'getaddrinfo ENOTFOUND' } }) as never };
  await assert.rejects(netHttp(failing)({ url: 'https://x', method: 'GET', headers: {} }), /ENOTFOUND/);
});

test('only Logseq 2.0 and later have the request proxy', () => {
  assert.equal(hasRequestProxy('2.0.2'), true);
  assert.equal(hasRequestProxy('10.0.0'), true);
  assert.equal(hasRequestProxy('0.10.15'), false);
  assert.equal(hasRequestProxy(undefined), false);
});

test('a file that isn\'t there yet reads as empty, other errors still throw (Logseq 2 rejects missing files)', async () => {
  const missing = () => Promise.reject(new Error('file not existed'));
  const storage = tolerantStorage({ getItem: missing, setItem: async () => {}, removeItem: missing, allKeys: missing });
  assert.equal(await storage.getItem('destinations'), null);
  await storage.removeItem('destinations');
  assert.deepEqual(await storage.allKeys(), []);
  const broken = tolerantStorage({ getItem: () => Promise.reject(new Error('EACCES')), setItem: async () => {}, removeItem: async () => {}, allKeys: async () => [] });
  await assert.rejects(broken.getItem('destinations'), /EACCES/);
  const store = new DestinationStore({
    read: async (name) => (await storage.getItem(name)) || null,
    write: async () => {},
    readSecret: async () => null,
    writeSecret: async () => {},
  });
  await store.load();
  assert.ok(!store.defaultDestination());
});

test('a link pasted right after a word gets a space, so Logseq shows the image', () => {
  assert.equal(spacedAfter('Hero image:', '![a](https://x/a.png)'), ' ![a](https://x/a.png)');
  assert.equal(spacedAfter('Hero image: ', '![a](https://x/a.png)'), '![a](https://x/a.png)');
  assert.equal(spacedAfter('line\n', 'x'), 'x');
  assert.equal(spacedAfter('', 'x'), 'x');
});
