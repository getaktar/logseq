import type { HttpClient, HttpResponse } from './s3/client.ts';

/** The part of `logseq.Net` the plugin uses (Logseq 2.0 and later). */
export interface NetLike {
  request(options: {
    url: string;
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';
    headers?: Record<string, string>;
    body?: string | ArrayBuffer;
    responseType?: 'arraybuffer';
  }): Promise<{ status: number; headers: Record<string, string>; body: unknown }>;
}

function bytesOf(body: unknown): ArrayBuffer {
  if (body instanceof ArrayBuffer) return body;
  if (ArrayBuffer.isView(body)) return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer;
  // Some hosts hand binary bodies over as plain arrays or objects of bytes.
  if (Array.isArray(body)) return new Uint8Array(body as number[]).buffer;
  if (typeof body === 'string') return new TextEncoder().encode(body).buffer as ArrayBuffer;
  return new ArrayBuffer(0);
}

function lowercaseHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) out[name.toLowerCase()] = String(value);
  return out;
}

/**
 * HTTP through Logseq's own request proxy: on desktop the app sends it from
 * its main process, so the bucket needs no CORS rule and the Aktar app's
 * local API sees a program, not a web page. The proxy answers errors with
 * an object instead of a response; that becomes a network error here.
 */
export function netHttp(net: NetLike): HttpClient {
  const methods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']);
  return async (request) => {
    const method = request.method.toUpperCase();
    if (!methods.has(method)) throw new Error(`Unsupported method ${method}`);
    const response = await net.request({
      url: request.url,
      method: method as 'GET',
      headers: request.headers,
      body: request.body,
      responseType: 'arraybuffer',
    });
    if (typeof response?.status !== 'number') {
      const failure = response as unknown as { _payload?: { message?: unknown }; message?: unknown } | undefined;
      const message = failure?._payload?.message ?? failure?.message;
      throw new Error(typeof message === 'string' ? message : 'The request didn’t get an answer.');
    }
    const arrayBuffer = bytesOf(response.body);
    const result: HttpResponse = { status: response.status, headers: lowercaseHeaders(response.headers), text: new TextDecoder().decode(arrayBuffer), arrayBuffer };
    return result;
  };
}

/**
 * HTTP through the plugin window's own `fetch`. Bound by CORS: the bucket
 * has to allow the plugin, and the Aktar app's local API refuses it. Used
 * on Logseq versions without the request proxy (0.10 and older).
 */
export const fetchHttp: HttpClient = async (request) => {
  const response = await fetch(request.url, { method: request.method, headers: request.headers, body: request.body });
  const arrayBuffer = await response.arrayBuffer();
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => (headers[key] = value));
  return { status: response.status, headers, text: new TextDecoder().decode(arrayBuffer), arrayBuffer };
};

/** Logseq 2.0 and later send plugin requests from the app itself (`logseq.Net`). */
export function hasRequestProxy(appVersion: string | null | undefined): boolean {
  const major = Number(/^(\d+)\./.exec(appVersion ?? '')?.[1]);
  return Number.isFinite(major) && major >= 2;
}
