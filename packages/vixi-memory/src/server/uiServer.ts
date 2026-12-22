// The standalone memory UI: static files from dist-ui plus a guarded JSON API, on 127.0.0.1 only.
// Any web page can send requests to localhost, so every request checks Host (DNS rebinding) and
// Origin, and the API wants the token header or a session cookie from a single-use exchange link.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import type { CliEmbedder } from "../cli/embedder.ts";
import type { EntityPosition } from "../core/graph.ts";
import type { BootstrapResult, CheckupAction } from "../core/inbox.ts";
import type { MemoryPaths } from "../core/paths.ts";
import type { ScopeContext } from "../core/scope.ts";
import { isMemoryKind, MemoryInputError, type MemoryStore } from "../core/store.ts";
import { bootstrapHistory, resolveSources } from "../history/index.ts";
import type { MemorySyncStatus } from "../sync/types.ts";
import type { MemoryAction, MemoryListQuery } from "../ui/client.ts";
import { createCheckup } from "./checkup.ts";

export const DEFAULT_UI_PORT = 19992;
const PORT_ATTEMPTS = 11;
const BODY_LIMIT = 1024 * 1024;
const POLL_MS = 1000;
const PING_MS = 25_000;
const EXCHANGE_TTL_MS = 60_000;
const EXCHANGE_LIMIT = 32;
const CSRF_HEADER = "x-memory-csrf";

export interface UiSync {
  status(): MemorySyncStatus;
  syncNow(): Promise<MemorySyncStatus>;
}

export interface UiServer {
  readonly url: string;
  readonly token: string;
  readonly port: number;
  /**
   * A link that signs one browser in with an HttpOnly session cookie: single-use, valid for
   * 60 seconds, so it is safe to hand to an agent or print where the token must never appear.
   */
  exchangeUrl(): string;
  /** Tells open event streams this process wrote to the store (its own commits don't bump data_version). */
  notify(): void;
  close(): Promise<void>;
}

const ACTIONS: ReadonlyArray<MemoryAction> = [
  "pin",
  "unpin",
  "boost",
  "decay",
  "archive",
  "restore",
  "erase",
];

const READ_ONLY = new Set([
  "list",
  "get",
  "graph",
  "explain",
  "primer",
  "activity",
  "syncStatus",
  "checkup",
]);

/** Read-only methods that also answer GET, with their arguments taken from the query string. */
const GET_ARGS: Record<string, (query: URLSearchParams) => ReadonlyArray<unknown>> = {
  checkup: () => [],
  graph: (query) => {
    const history = query.get("history");
    return history === null ? [] : [{ history: history === "1" }];
  },
};

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** `dist-ui` next to the bundled `dist/cli.mjs`, or at the package root when run from source. */
const defaultUiDir = () => {
  const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
  const candidates = [NodePath.join(here, "../dist-ui"), NodePath.join(here, "../../dist-ui")];
  return (
    candidates.find((dir) => NodeFS.existsSync(NodePath.join(dir, "index.html"))) ?? candidates[0]!
  );
};

const digest = (value: string) => NodeCrypto.createHash("sha256").update(value).digest();
const tokenMatches = (given: string | string[] | undefined, expected: Buffer) =>
  typeof given === "string" && NodeCrypto.timingSafeEqual(digest(given), expected);
const digestKey = (value: string) => digest(value).toString("hex");
const randomSecret = () => NodeCrypto.randomBytes(32).toString("base64url");

const cookieValue = (header: string | undefined, name: string): string | undefined => {
  for (const part of (header ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return undefined;
};

const EXCHANGE_FAILED_PAGE = `<!doctype html>
<meta charset="utf-8">
<title>Link expired</title>
<body style="font: 15px system-ui, sans-serif; max-width: 34rem; margin: 4rem auto; padding: 0 1rem">
<h1 style="font-size: 1.2rem">This memory link expired or was already used</h1>
<p>Links that open the memory map work once and only for a minute. Ask your agent to open the memory UI again, or run the <code>ui</code> command.</p>
</body>`;

const asRecord = (value: unknown, name: string): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new HttpError(400, `${name} must be an object.`);
  }
  return value as Record<string, unknown>;
};
const asString = (value: unknown, name: string): string => {
  if (typeof value !== "string" || value === "") {
    throw new HttpError(400, `${name} must be a non-empty string.`);
  }
  return value;
};
const asNumber = (value: unknown, name: string): number => {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new HttpError(400, `${name} must be a number.`);
  }
  return value;
};
const asStrings = (value: unknown, name: string): ReadonlyArray<string> | undefined => {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new HttpError(400, `${name} must be an array of strings.`);
  }
  return value;
};
const asCheckupAction = (value: unknown): CheckupAction => {
  const action = asRecord(value, "action");
  switch (action.type) {
    case "keep":
    case "forget":
    case "snooze":
      return { type: action.type, id: asString(action.id, "action.id") };
    case "edit":
      return {
        type: "edit",
        id: asString(action.id, "action.id"),
        statement: asString(action.statement, "action.statement"),
      };
    case "undo":
      return { type: "undo", undoToken: asString(action.undoToken, "action.undoToken") };
    default:
      throw new HttpError(400, "Unknown checkup action.");
  }
};
const asPositions = (value: unknown): ReadonlyArray<EntityPosition> => {
  if (!Array.isArray(value)) throw new HttpError(400, "positions must be an array.");
  return value.map((item) => {
    const position = asRecord(item, "position");
    return {
      id: asString(position.id, "position.id"),
      x: asNumber(position.x, "position.x"),
      y: asNumber(position.y, "position.y"),
    };
  });
};

export function startUiServer(options: {
  readonly store: MemoryStore;
  readonly paths: MemoryPaths;
  readonly sync?: UiSync | null | undefined;
  readonly port: number;
  readonly host?: "127.0.0.1";
  /** Scope for primer, explain and new memories. Defaults to the process cwd. */
  readonly context?: ScopeContext;
  readonly uiDir?: string;
  /** Adds vector scores to explain when the local model is present. */
  readonly embedder?: CliEmbedder | undefined;
  /** Where past chats are looked for. Defaults to the user's home. */
  readonly home?: string | undefined;
  readonly now?: (() => number) | undefined;
}): Promise<UiServer> {
  if (options.host !== undefined && options.host !== "127.0.0.1") {
    return Promise.reject(new Error("The memory UI only listens on 127.0.0.1."));
  }
  const { store } = options;
  const context = options.context ?? { cwd: process.cwd() };
  const uiDir = NodePath.resolve(options.uiDir ?? defaultUiDir());
  const now = options.now ?? Date.now;
  const token = randomSecret();
  const tokenDigest = digest(token);
  // Only digests are kept, so a heap dump or log of these maps holds no usable secret.
  const exchangeCodes = new Map<string, number>();
  const sessions = new Set<string>();
  const provenance = { sourceKind: "ui" as const };
  const checkup = createCheckup(store);
  // One scan at a time: they read a lot, and an apply must see what the previous one staged.
  let scanning: Promise<unknown> = Promise.resolve();
  let port = 0;

  const methods: Record<string, (args: ReadonlyArray<unknown>) => unknown> = {
    list: ([input]) => {
      const query = asRecord(input ?? {}, "query") as MemoryListQuery;
      const result = store.list({
        query: typeof query.query === "string" ? query.query : undefined,
        states: asStrings(query.states, "states") as MemoryListQuery["states"],
        kinds: asStrings(query.kinds, "kinds")?.filter(isMemoryKind),
        tiers: asStrings(query.tiers, "tiers") as MemoryListQuery["tiers"],
        limit: typeof query.limit === "number" ? query.limit : undefined,
        offset: typeof query.offset === "number" ? query.offset : undefined,
      });
      return { ...result, stats: store.stats() };
    },
    get: ([id]) => store.get(asString(id, "id")) ?? null,
    graph: ([input]) => {
      const { history } = asRecord(input ?? {}, "options");
      return store.graph({ history: typeof history === "boolean" ? history : undefined });
    },
    explain: async ([input]) => {
      const query = asRecord(input, "query");
      const text = asString(query.query, "query");
      const vector = await options.embedder?.embedQuery(text);
      return store.explain({
        ...vector,
        query: text,
        context,
        budget: typeof query.budget === "number" ? query.budget : undefined,
        whyNot: typeof query.whyNot === "string" ? query.whyNot : undefined,
      });
    },
    primer: () => {
      const primer = store.primer(context);
      return { text: primer.text, ids: primer.ids, tokens: primer.tokens };
    },
    activity: ([limit]) =>
      store.activity(Math.max(1, Math.min(1000, Math.trunc(asNumber(limit ?? 100, "limit"))))),
    remember: ([input]) => {
      const body = asRecord(input, "input");
      const kind = typeof body.kind === "string" && isMemoryKind(body.kind) ? body.kind : undefined;
      return store.remember(
        {
          statement: asString(body.statement, "statement"),
          origin: "user",
          kind,
          pin: body.pin === true ? true : undefined,
        },
        context,
        provenance,
      );
    },
    correct: ([id, statement]) =>
      store.correct(
        asString(id, "id"),
        asString(statement, "statement"),
        context,
        "user",
        provenance,
      ),
    action: ([id, action]) => {
      const target = asString(id, "id");
      if (!ACTIONS.includes(action as MemoryAction)) throw new HttpError(400, "Unknown action.");
      switch (action as MemoryAction) {
        case "pin":
          return store.pin(target, true);
        case "unpin":
          return store.pin(target, false);
        case "boost":
          return store.boost(target, provenance);
        case "decay":
          return store.decay(target);
        case "archive":
          return store.archive(target);
        case "restore":
          return store.restore(target);
        case "erase":
          store.erase(target);
          return null;
      }
    },
    moveEntity: ([id, x, y]) => {
      store.placeEntities([{ id: asString(id, "id"), x: asNumber(x, "x"), y: asNumber(y, "y") }]);
      return null;
    },
    placeEntities: ([positions]) => {
      store.placeEntities(asPositions(positions));
      return null;
    },
    connect: ([input]) => {
      const body = asRecord(input, "input");
      store.connect(
        {
          from: asString(body.from, "from"),
          to: asString(body.to, "to"),
          predicate: asString(body.predicate, "predicate"),
        },
        provenance,
      );
      return null;
    },
    checkup: () => checkup.checkup(),
    "checkup/resolve": ([action]) => checkup.resolveCheckup(asCheckupAction(action)),
    bootstrap: ([input]) => {
      const body = asRecord(input ?? {}, "options");
      const names = asStrings(body.sources, "sources");
      const sources = resolveSources(names);
      if (sources === null) throw new HttpError(400, "Unknown source.");
      const scan = scanning.then((): Promise<BootstrapResult> =>
        bootstrapHistory({ store, home: options.home, sources, apply: body.apply === true }),
      );
      scanning = scan.catch(() => {});
      return scan;
    },
    layout: ([positions]) => {
      checkup.saveLocalLayout(asPositions(positions));
      return null;
    },
    "layout/reset": () => {
      checkup.resetLocalLayout();
      return null;
    },
    syncStatus: () => options.sync?.status() ?? null,
    syncNow: async () => (options.sync ? await options.sync.syncNow() : null),
  };

  const streams = new Set<NodeHttp.ServerResponse>();
  let dirty = false;
  let lastData = -1;
  let lastSignature = "";
  let poll: ReturnType<typeof setInterval> | undefined;
  let ping: ReturnType<typeof setInterval> | undefined;

  /** Ops, plus the local inbox: checkup candidates arrive without one. */
  const signature = () => {
    const inbox = store.db
      .prepare(
        "SELECT COUNT(*) AS n, TOTAL(at) AS at, GROUP_CONCAT(DISTINCT state) AS s FROM inbox",
      )
      .get();
    return `${store.opCount()}:${String(inbox?.n)}:${String(inbox?.at)}:${String(inbox?.s)}`;
  };

  const check = () => {
    const data = store.dataVersion();
    if (data === lastData && !dirty) return;
    lastData = data;
    dirty = false;
    const current = signature();
    if (current === lastSignature) return;
    lastSignature = current;
    const frame = `event: change\ndata: ${JSON.stringify({ revision: store.opCount() })}\n\n`;
    for (const stream of streams) stream.write(frame);
  };

  const watch = (res: NodeHttp.ServerResponse) => {
    if (streams.size === 0) {
      lastData = store.dataVersion();
      lastSignature = signature();
      dirty = false;
      poll = setInterval(() => {
        try {
          check();
        } catch {}
      }, POLL_MS);
      ping = setInterval(() => {
        for (const stream of streams) stream.write(": ping\n\n");
      }, PING_MS);
    }
    streams.add(res);
    res.on("close", () => {
      streams.delete(res);
      if (streams.size === 0) {
        clearInterval(poll);
        clearInterval(ping);
      }
    });
  };

  const sessionCookie = () => `memory_session_${port}`;

  const mintExchangeCode = () => {
    const at = now();
    for (const [code, expires] of exchangeCodes) if (expires <= at) exchangeCodes.delete(code);
    while (exchangeCodes.size >= EXCHANGE_LIMIT) {
      exchangeCodes.delete(exchangeCodes.keys().next().value!);
    }
    const code = randomSecret();
    exchangeCodes.set(digestKey(code), at + EXCHANGE_TTL_MS);
    return code;
  };

  const exchange = (res: NodeHttp.ServerResponse, code: string | null) => {
    const key = code === null || code === "" ? null : digestKey(code);
    const expires = key === null ? undefined : exchangeCodes.get(key);
    if (key !== null) exchangeCodes.delete(key);
    if (expires === undefined || expires <= now()) {
      res.writeHead(403, {
        ...baseHeaders,
        "cache-control": "no-store",
        "content-type": "text/html; charset=utf-8",
      });
      res.end(EXCHANGE_FAILED_PAGE);
      return;
    }
    const session = randomSecret();
    sessions.add(digestKey(session));
    res.writeHead(303, {
      ...baseHeaders,
      "cache-control": "no-store",
      "set-cookie": `${sessionCookie()}=${session}; HttpOnly; SameSite=Strict; Path=/`,
      // Tells the page to use its cookie; carries nothing secret.
      location: "/#session=cookie",
    });
    res.end();
  };

  const authenticate = (req: NodeHttp.IncomingMessage): "token" | "cookie" | null => {
    if (tokenMatches(req.headers["x-memory-token"], tokenDigest)) return "token";
    const session = cookieValue(req.headers.cookie, sessionCookie());
    return session !== undefined && sessions.has(digestKey(session)) ? "cookie" : null;
  };

  const allowedHosts = () => new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const allowedOrigins = () => new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);

  const baseHeaders = {
    "content-security-policy": CSP,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-frame-options": "DENY",
    "cross-origin-resource-policy": "same-origin",
  };

  const sendJson = (res: NodeHttp.ServerResponse, status: number, body: unknown) => {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      ...baseHeaders,
      "cache-control": "no-store",
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(text),
    });
    res.end(text);
  };

  const fail = (res: NodeHttp.ServerResponse, status: number, error: string) =>
    sendJson(res, status, { ok: false, error });

  const readBody = (req: NodeHttp.IncomingMessage) =>
    new Promise<string>((resolve, reject) => {
      const declared = Number(req.headers["content-length"] ?? "0");
      if (declared > BODY_LIMIT) {
        // Drain before answering: replying mid-upload resets the socket and the client never sees 413.
        req.resume();
        req.on("end", () => reject(new HttpError(413, "Request body too large.")));
        req.on("error", reject);
        return;
      }
      const chunks: Array<Buffer> = [];
      let size = 0;
      let over = false;
      req.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > BODY_LIMIT) over = true;
        if (!over) chunks.push(chunk);
      });
      req.on("end", () =>
        over
          ? reject(new HttpError(413, "Request body too large."))
          : resolve(Buffer.concat(chunks).toString("utf8")),
      );
      req.on("error", reject);
    });

  const readArgs = async (req: NodeHttp.IncomingMessage): Promise<ReadonlyArray<unknown>> => {
    const raw = await readBody(req);
    let body: unknown;
    try {
      body = raw === "" ? {} : JSON.parse(raw);
    } catch {
      throw new HttpError(400, "Body must be JSON.");
    }
    const args = asRecord(body, "body").args ?? [];
    if (!Array.isArray(args)) throw new HttpError(400, "args must be an array.");
    return args;
  };

  const serveStatic = (res: NodeHttp.ServerResponse, pathname: string) => {
    const relative =
      pathname === "/" || pathname === "/index.html"
        ? "index.html"
        : pathname.startsWith("/assets/")
          ? decodeURIComponent(pathname.slice(1))
          : null;
    const file = relative === null ? null : NodePath.resolve(uiDir, relative);
    if (
      file === null ||
      relative!.includes("\0") ||
      !file.startsWith(uiDir + NodePath.sep) ||
      !NodeFS.statSync(file, { throwIfNoEntry: false })?.isFile()
    ) {
      res.writeHead(404, { ...baseHeaders, "content-type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    const body = NodeFS.readFileSync(file);
    res.writeHead(200, {
      ...baseHeaders,
      "content-type":
        CONTENT_TYPES[NodePath.extname(file).toLowerCase()] ?? "application/octet-stream",
      "content-length": body.length,
      "cache-control": relative === "index.html" ? "no-store" : "no-cache",
    });
    res.end(body);
  };

  const handle = async (req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse) => {
    const origin = req.headers.origin;
    if (!allowedHosts().has(req.headers.host ?? "")) return fail(res, 403, "Forbidden host.");
    if (origin !== undefined && !allowedOrigins().has(origin)) {
      return fail(res, 403, "Forbidden origin.");
    }
    let pathname: string;
    let query: URLSearchParams;
    try {
      ({ pathname, searchParams: query } = new URL(req.url ?? "/", "http://127.0.0.1"));
    } catch {
      return fail(res, 400, "Bad request.");
    }
    if (pathname === "/auth/exchange") {
      if (req.method !== "GET") return fail(res, 405, "Method not allowed.");
      return exchange(res, query.get("code"));
    }
    if (!pathname.startsWith("/api/")) {
      if (req.method !== "GET" && req.method !== "HEAD")
        return fail(res, 405, "Method not allowed.");
      try {
        return serveStatic(res, pathname);
      } catch {
        return fail(res, 404, "Not found.");
      }
    }
    const auth = authenticate(req);
    if (auth === null) return fail(res, 403, "Missing or wrong token.");
    // A cookie rides along on any same-site request; a custom header needs a same-origin script.
    if (auth === "cookie" && req.method !== "GET" && req.headers[CSRF_HEADER] !== "1") {
      return fail(res, 403, "Missing CSRF header.");
    }
    if (pathname === "/api/events") {
      if (req.method !== "GET") return fail(res, 405, "Method not allowed.");
      res.writeHead(200, {
        ...baseHeaders,
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive",
      });
      res.write(": connected\n\n");
      watch(res);
      return;
    }
    const name = pathname.slice("/api/".length);
    if (!Object.hasOwn(methods, name)) return fail(res, 404, "Unknown method.");
    const method = methods[name]!;
    const fromQuery =
      req.method === "GET" && Object.hasOwn(GET_ARGS, name) ? GET_ARGS[name] : undefined;
    if (req.method !== "POST" && fromQuery === undefined) {
      return fail(res, 405, "Method not allowed.");
    }
    try {
      const value = await method(fromQuery?.(query) ?? (await readArgs(req)));
      sendJson(res, 200, { ok: true, value: value ?? null });
      if (!READ_ONLY.has(name)) dirty = true;
    } catch (error) {
      if (error instanceof HttpError) return fail(res, error.status, error.message);
      if (error instanceof MemoryInputError) {
        return fail(res, error.reason === "not_found" ? 404 : 400, error.message);
      }
      return fail(res, 500, error instanceof Error ? error.message : String(error));
    }
  };

  const server = NodeHttp.createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) fail(res, 500, "Internal error.");
      else res.end();
    });
  });
  server.requestTimeout = 30_000;

  const listen = (candidate: number) =>
    new Promise<number>((resolve, reject) => {
      const onError = (error: NodeJS.ErrnoException) => {
        server.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        server.off("error", onError);
        const address = server.address();
        resolve(typeof address === "object" && address !== null ? address.port : candidate);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(candidate, "127.0.0.1");
    });

  const start = async (): Promise<UiServer> => {
    const attempts = options.port === 0 ? 1 : PORT_ATTEMPTS;
    for (let index = 0; index < attempts; index += 1) {
      try {
        port = await listen(options.port === 0 ? 0 : options.port + index);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || index === attempts - 1) {
          throw error;
        }
      }
    }
    return {
      url: `http://127.0.0.1:${port}/`,
      token,
      port,
      exchangeUrl: () => `http://127.0.0.1:${port}/auth/exchange?code=${mintExchangeCode()}`,
      notify: () => {
        dirty = true;
      },
      close: () =>
        new Promise<void>((resolve) => {
          clearInterval(poll);
          clearInterval(ping);
          for (const stream of streams) stream.end();
          streams.clear();
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    };
  };
  return start();
}
