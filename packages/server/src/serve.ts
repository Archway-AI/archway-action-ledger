import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";

export interface HttpServerHandle {
  readonly port: number;
  readonly url: string;
  close(): Promise<void>;
}

function toRequest(req: IncomingMessage, host: string, signal: AbortSignal): Request {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
  }
  const method = req.method ?? "GET";
  const hasBody = method !== "GET" && method !== "HEAD";
  return new Request(`http://${host}${req.url ?? "/"}`, {
    method,
    headers,
    signal,
    ...(hasBody
      ? { body: Readable.toWeb(req) as unknown as ReadableStream, duplex: "half" as const }
      : {}),
  });
}

function nodeHeaders(h: Headers): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of h) {
    if (k !== "set-cookie") out[k] = v;
  }
  const cookies = h.getSetCookie();
  if (cookies.length > 0) out["set-cookie"] = cookies;
  return out;
}

export async function serveHttp(
  app: { fetch(req: Request): Response | Promise<Response> },
  opts: { host?: string; port?: number } = {},
): Promise<HttpServerHandle> {
  const host = opts.host ?? "127.0.0.1";
  const server: Server = createServer((req, res) => {
    void (async () => {
      const abortController = new AbortController();
      const abort = () => {
        if (!abortController.signal.aborted) abortController.abort();
      };
      req.once("aborted", abort);
      res.once("close", abort);
      try {
        const webReq = toRequest(req, req.headers.host ?? host, abortController.signal);
        const out = await app.fetch(webReq);
        const ct = out.headers.get("content-type") ?? "";
        res.writeHead(out.status, nodeHeaders(out.headers));
        if (ct.includes("text/event-stream") && out.body) {
          const reader = out.body.getReader();
          const cancelReader = () => {
            abort();
            void reader.cancel().catch(() => undefined);
          };
          req.once("close", cancelReader);
          res.once("close", cancelReader);
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              res.write(value);
            }
          } finally {
            reader.releaseLock();
          }
          res.end();
        } else {
          const body = Buffer.from(await out.arrayBuffer());
          res.end(body);
        }
      } catch {
        if (!res.headersSent) {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(
            '{"code":"internal_error","message":"Unhandled server error","retryable":true,"next_action":"Retry request."}',
          );
        } else {
          res.destroy();
        }
      }
    })();
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, host, () => resolve());
  });

  const addr = server.address() as AddressInfo;
  return {
    port: addr.port,
    url: `http://${host}:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((e) => (e ? reject(e) : resolve()));
        server.closeAllConnections();
      }),
  };
}
