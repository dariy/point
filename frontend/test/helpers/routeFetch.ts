/**
 * A router-shaped fake `fetch` for tests that mount a page.
 *
 * A page talks to the server only through `fetch`. One fake that answers by
 * method and path prefix covers all of its calls, and the request log is the
 * assertion surface for "what did the page send".
 */

import { mock } from './mock.ts';

/** One request the fake fetch saw, with the JSON body parsed. */
export interface SentRequest {
  url: string;
  path: string;
  method: string;
  body: Record<string, unknown>;
}

/** A route handler: its return value is the JSON payload, `fail()`, or an Error to throw. */
export type Route = (req: SentRequest) => unknown;

interface Failure { __response: true; status: number; payload: unknown }

/** Mark a route's return value as a non-2xx response with `{ message }`. */
export function fail(status: number, message: string): Failure {
  return { __response: true, status, payload: { message } };
}

function isFailure(r: unknown): r is Failure {
  return typeof r === 'object' && r !== null && '__response' in r;
}

/**
 * Install a fake fetch. Keys of `routes` are `"<METHOD> <path prefix>"`; the
 * longest matching key wins. A request with no route gets `{}`.
 * Returns the request log and a `restore()` that puts the old fetch back.
 */
export function routeFetch(routes: Record<string, Route>) {
  const requests: SentRequest[] = [];
  const saved = globalThis.fetch;
  globalThis.fetch = async (url: RequestInfo | URL, opts: RequestInit = {}) => {
    const method = opts.method || 'GET';
    const path = String(url).split('?')[0];
    let body: Record<string, unknown>;
    if (typeof opts.body === 'string') {
      try { body = JSON.parse(opts.body); } catch { body = { raw: opts.body }; }
    } else body = { raw: opts.body };
    const req = { url: String(url), path, method, body };
    requests.push(req);

    const key = Object.keys(routes)
      .filter(k => {
        const [m, p] = k.split(' ');
        return m === method && path.startsWith(p);
      })
      .sort((a, b) => b.length - a.length)[0];
    const handler = key ? routes[key] : null;
    const result = handler ? await handler(req) : {};
    if (result instanceof Error) throw result;
    const { status, payload } = isFailure(result) ? result : { status: 200, payload: result };
    return mock<Response>({
      ok: status < 400,
      status,
      headers: mock<Headers>({ get: () => 'application/json' }),
      json: async () => payload,
      text: async () => JSON.stringify(payload),
    });
  };
  return {
    requests,
    /** The requests that match `method` and a path that starts with `prefix`. */
    sent(method: string, prefix: string) {
      return requests.filter(r => r.method === method && r.path.startsWith(prefix));
    },
    restore() { globalThis.fetch = saved; },
  };
}

/** Let pending promise callbacks and timers of 0 ms run. */
export const settle = () => new Promise(r => setImmediate(r));

/** Settle `n` times, for a chain of awaits. */
export async function settleAll(n = 5) {
  for (let i = 0; i < n; i++) await settle();
}
