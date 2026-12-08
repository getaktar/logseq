import { createServer as createHttpServer, type IncomingMessage, type Server } from 'node:http';
import { createServer } from 'node:net';

import { helloProof, tokenId } from '../src/bridge/appClient.ts';
import type { NetLike } from '../src/http.ts';
import type { StoreBackend } from '../src/store/destinations.ts';

/** A store backend in memory, with what was written open for checks. */
export function memoryBackend(): StoreBackend & { plain: Map<string, string>; secrets: Map<string, string> } {
  const plain = new Map<string, string>();
  const secrets = new Map<string, string>();
  const put = (map: Map<string, string>) => async (name: string, value: string | null) => void (value === null ? map.delete(name) : map.set(name, value));
  return {
    plain,
    secrets,
    read: async (name) => plain.get(name) ?? null,
    write: put(plain),
    readSecret: async (name) => secrets.get(name) ?? null,
    writeSecret: put(secrets),
  };
}

/**
 * `logseq.Net` as Logseq 2.0's main process runs it: node-fetch, the body
 * passed as bytes, no body for HEAD, and the response with its status and
 * headers.
 */
export const fakeNet: NetLike = {
  request: async ({ url, method = 'GET', headers, body }) => {
    const response = await fetch(url, { method, headers, body: method === 'GET' || method === 'HEAD' ? undefined : body });
    const out: Record<string, string> = {};
    response.headers.forEach((value, key) => (out[key] = value));
    return { status: response.status, headers: out, body: method === 'HEAD' ? null : await response.arrayBuffer() };
  },
};

export function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer();
    server.listen(0, () => {
      const port = (server.address() as { port: number }).port;
      server.close(() => resolve(port));
    });
  });
}

function readBody(request: IncomingMessage): Promise<Uint8Array> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))));
  });
}

export interface FakeApp {
  server: Server;
  port: number;
  uploads: { destinationId: string; filename: string; body: Uint8Array }[];
  /** Requests that carried the token. */
  authorized: number;
  /** Requests that carried an Origin header (the real app refuses them). */
  withOrigin: number;
  close(): Promise<void>;
}

/** The Aktar app's local API, as far as the plugins use it. `impostor` answers hello without knowing the token. */
export async function startFakeApp(token: string, options: { impostor?: boolean } = {}): Promise<FakeApp> {
  const app: FakeApp = { server: null as unknown as Server, port: 0, uploads: [], authorized: 0, withOrigin: 0, close: async () => undefined };
  const destinations = [
    { id: 'd1', name: 'Screenshots', provider: 'cloudflareR2', providerName: 'Cloudflare R2', bucket: 'shots', publicBaseURL: 'https://shots.example.com', isDefault: false },
    { id: 'D2', name: 'Files', provider: 'somethingNew', providerName: 'New', bucket: 'files', publicBaseURL: 'https://files.example.com', isDefault: true },
    { id: 'D3', name: 'Uploader', kind: 'http', provider: 'customHTTP', providerName: 'Custom Uploader', bucket: '', publicBaseURL: '', isDefault: false },
    // Mac 0.28.0 / desktop 0.22.0: Nextcloud is a WebDAV kind, named by its preset.
    { id: 'D4', name: 'Cloud', kind: 'webdav', provider: 'nextcloud', providerName: 'Nextcloud', bucket: '', publicBaseURL: '', isDefault: false },
  ];
  app.server = createHttpServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (request.headers.origin) {
      app.withOrigin++;
      return send(403, { error: 'Web pages may not use the local API.' });
    }
    if (url.pathname === '/v1/hello') {
      const nonce = url.searchParams.get('nonce') ?? '';
      // Like an app with a token per client: without the token's id (`client`), it proves itself with another token, its Default one.
      const proofToken = options.impostor ? '0'.repeat(32) : url.searchParams.get('client') === tokenId(token) ? token : 'default-token';
      return send(200, { app: 'Aktar', proof: helloProof(proofToken, nonce) });
    }
    if (request.headers.authorization !== `Bearer ${token}`) return send(401, { error: 'Wrong token.' });
    app.authorized++;
    if (url.pathname === '/v1/status') return send(200, { app: 'Aktar', version: '0.22.0', apiVersion: 1, defaultDestinationId: 'D2' });
    if (url.pathname === '/v1/destinations') return send(200, { destinations });
    if (url.pathname === '/v1/uploads' && request.method === 'POST') {
      const body = await readBody(request);
      const destinationId = url.searchParams.get('destinationId') ?? '';
      const filename = url.searchParams.get('filename') ?? '';
      app.uploads.push({ destinationId, filename, body });
      const key = `2026/11/${filename}`;
      return send(200, { upload: { id: 'u1', filename, objectKey: key, url: `https://shots.example.com/${key}`, destinationId, size: body.length } });
    }
    return send(404, { error: 'Not found.' });
  });
  app.port = await freePort();
  await new Promise<void>((resolve) => app.server.listen(app.port, '127.0.0.1', resolve));
  app.close = () => new Promise((resolve) => app.server.close(() => resolve()));
  return app;
}
