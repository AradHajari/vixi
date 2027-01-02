import {
  type VixiMemoryAnswer,
  type VixiMemoryBringOldNotesInput,
  type VixiMemoryCardInput,
  type VixiMemoryCardOwner,
  VixiMemoryError,
  type VixiMemoryPage,
  type VixiMemoryRequest,
  type VixiMemoryRequestInput,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { injectMcpAppCsp } from "@t3tools/shared/mcpApp";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { resolveCommandPath, resolveCommandPaths } from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Hex from "effect/encoding/Hex";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { resolveAttachmentPathById } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import { readOldNotes } from "./oldMemory.ts";

/** What Vixi Memory's background process writes about itself when it starts. */
const Address = Schema.Struct({
  port: Schema.Number,
  token: Schema.String,
  version: Schema.String,
});
type Address = typeof Address.Type;

/** A running process, and the version and folder by which its pages are known. */
interface Running extends Address {
  readonly id: string;
}

const decodeAddress = Schema.decodeEffect(Schema.fromJsonString(Address));
const decodeHello = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ proof: Schema.String })),
);
const decodeAnswer = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeRefusal = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      error: Schema.String,
      help: Schema.optionalKey(Schema.NullOr(Schema.String)),
      needs: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
);

/**
 * The first version called Vixi Memory. Before, it was Nightbook, with a command, a folder and a
 * page of that name, and that one works here until the person updates it.
 */
const RENAMED = "0.3.0";

const isNightbook = (version: string) => compareSemverVersions(version, RENAMED) < 0;

/** What a version calls its command and its page. */
const namesOf = (version: string) =>
  isNightbook(version)
    ? { command: "nightbook", title: "<title>Nightbook</title>" }
    : { command: "vixi-memory", title: "<title>Vixi Memory</title>" };

const noAnswerFrom = ({ version }: Address) => {
  const { command } = namesOf(version);
  return () =>
    new VixiMemoryError({
      message: "Vixi Memory does not answer.",
      help: `Try again. If that does not help, run ${command} stop in a terminal.`,
      needs: null,
    });
};

// These hand out the token, end the process, or never finish.
const CLOSED = new Set(["ticket", "session", "stop", "changes"]);

/** How Vixi Memory begins its page when it belongs to one call of an agent. */
const CARD = "<html data-call";

/** The first version whose page shows what older ones stored in a chat, and not only its own. */
const READS_OLDER = "0.2.0";

/** Whether a version's page reads what is stored with a card, which a later version may have made. */
const canShow = (version: string, card: string) =>
  compareSemverVersions(version, READS_OLDER) >= 0 &&
  (card.includes(namesOf(version).title) || card.includes(namesOf(READS_OLDER).title));

const PAGE: VixiMemoryRequest = { method: "GET", path: "/embedded.html" };

/** A client from before Vixi Memory had its name passes on only what a page asks of Nightbook. */
const forEveryClient = (page: string) => page.replaceAll("ui://vixi-memory", "ui://nightbook");

/** The path as Vixi Memory will read it, or null when it is not one the window may ask for. */
function openPath(path: string): string | null {
  const url = URL.parse(path, "http://vixi-memory");
  // Plain letters only, so an encoded name cannot pass for another one.
  const name =
    url?.host === "vixi-memory" ? /^\/api\/([a-z]+)(?:\/|$)/.exec(url.pathname)?.[1] : null;
  return url && name && !CLOSED.has(name) ? url.pathname + url.search : null;
}

/** Passes requests on to Vixi Memory, a separate program that keeps what the person's agents remember. */
export class VixiMemoryService extends Context.Service<
  VixiMemoryService,
  {
    readonly page: () => Effect.Effect<VixiMemoryPage, VixiMemoryError>;
    readonly request: (
      input: VixiMemoryRequestInput,
    ) => Effect.Effect<VixiMemoryAnswer, VixiMemoryError>;
    readonly card: (
      input: VixiMemoryCardInput,
    ) => Effect.Effect<VixiMemoryCardOwner, VixiMemoryError>;
    /** Brings over the notes of an older Vixi Memory. Twice is the same as once. */
    readonly bringOldNotes: (
      input: VixiMemoryBringOldNotesInput,
    ) => Effect.Effect<void, VixiMemoryError>;
  }
>()("t3/vixiMemory/VixiMemoryService") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const http = yield* HttpClient.HttpClient;
  const runner = yield* ProcessRunner.ProcessRunner;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const starting = yield* Semaphore.make(1);
  // As Vixi Memory itself reads them: an empty first one still hides the second.
  const chosen = env.VIXI_MEMORY_HOME ?? env.NIGHTBOOK_HOME;
  // An update from Nightbook brings the memory to the first folder, where the computer can do that.
  const folders = chosen
    ? [chosen]
    : [path.join(home, ".vixi", "memory"), path.join(home, ".nightbook")];
  const nightbookFolder = env.NIGHTBOOK_HOME || path.join(home, ".nightbook");

  const notStarted = (program: string) =>
    new VixiMemoryError({
      message: "Vixi Memory did not start.",
      help: `Run ${path.basename(program, ".exe")} status in a terminal to see why.`,
      needs: null,
    });

  /**
   * The process that works in this folder. The file of one that crashed stays, and another program
   * can get its port, so it has to show that it knows the token before it is sent anything.
   */
  const runningIn = Effect.fn("VixiMemoryService.runningIn")(
    function* (folder: string) {
      const file = yield* fileSystem.readFileString(path.join(folder, "process.json"));
      const address = yield* decodeAddress(file);
      const nonce = Hex.encode(yield* random.randomBytes(16));
      const hello = yield* http.get(`http://127.0.0.1:${address.port}/api/hello?nonce=${nonce}`);
      const { proof } = yield* decodeHello(yield* hello.text);
      // The first word has stayed the same under the new name.
      const secret = new TextEncoder().encode(`nightbook ${address.token} ${nonce}`);
      if (proof !== Hex.encode(yield* digest.digest(Digest.sha256, secret))) return null;
      // After the update from Nightbook two names lead to one folder.
      const id = `${address.version} ${yield* fileSystem.realPath(folder)}`;
      return { ...address, id } satisfies Running;
    },
    Effect.timeout("5 seconds"),
    Effect.orElseSucceed(() => null),
  );

  /**
   * What Vixi Memory or Nightbook says of its version. Null for another program of that name. One
   * that does not answer may be the right one, so nothing else is started or asked in its place.
   */
  const versionOf = Effect.fn("VixiMemoryService.versionOf")(function* (program: string) {
    const { stdout } = yield* runner
      .run({
        command: program,
        args: ["--version"],
        env,
        timeout: "10 seconds",
        outputMode: "truncate",
      })
      .pipe(Effect.mapError(() => notStarted(program)));
    const [, name, version] = /^(\S+) (\d\S*)$/.exec(stdout.trim()) ?? [];
    return version !== undefined && name === namesOf(version).command ? version : null;
  });

  /**
   * The program to start: Vixi Memory before Nightbook, and where the installers put it before the
   * `PATH`, in which another program of that name may come first.
   */
  const findProgram = Effect.fn("VixiMemoryService.findProgram")(
    function* () {
      const isWindows = platform === "win32";
      const installed = (command: string, windowsFolder: string) => {
        const usual = isWindows
          ? path.join(env.LOCALAPPDATA ?? "", "Programs", windowsFolder)
          : path.join(home, ".local", "bin");
        return [env.VIXI_MEMORY_FOLDER, env.NIGHTBOOK_FOLDER, usual].flatMap((folder) =>
          folder ? [path.join(folder, isWindows ? `${command}.exe` : command)] : [],
        );
      };
      const onPath = (command: string) => resolveCommandPaths(command, { env, until: () => false });
      for (const candidate of new Set([
        env.VIXI_MEMORY_BIN,
        env.NIGHTBOOK_BIN,
        ...installed("vixi-memory", "vixi-memory"),
        ...(yield* onPath("vixi-memory")),
        ...installed("nightbook", "Nightbook"),
        ...(yield* onPath("nightbook")),
      ])) {
        const program = candidate ? yield* resolveCommandPath(candidate, { env }) : null;
        const version = program === null ? null : yield* versionOf(program);
        if (program !== null && version !== null) {
          return { path: program, isNightbook: isNightbook(version) };
        }
      }
      return null;
    },
    Effect.provideService(FileSystem.FileSystem, fileSystem),
    Effect.provideService(Path.Path, path),
  );

  /**
   * The process to ask, for the page with this id if one asks. The same version in another folder is
   * another memory, and not an update for which the page would be loaded anew. So it is not asked.
   */
  const running = Effect.fn("VixiMemoryService.running")(function* (page = "") {
    const mayAnswer = ({ id, version }: Running) => id === page || !page.startsWith(`${version} `);
    for (const folder of folders) {
      const found = yield* runningIn(folder);
      if (found !== null && mayAnswer(found)) return found;
    }
    if (folders.includes(nightbookFolder)) return null;
    // Nightbook does not know the folder that was chosen for Vixi Memory, and works in its own.
    const found = yield* runningIn(nightbookFolder);
    if (found === null || !mayAnswer(found)) return null;
    return found.id === page || (yield* findProgram())?.isNightbook === true ? found : null;
  });

  /** An update ends the old process before the new one starts, and that moment is not a stop. */
  const stillRunning = (page: string) =>
    running(page).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("500 millis"),
        times: 10,
        until: (found) => found !== null,
      }),
      Effect.orElseSucceed(() => null),
    );

  /** `vixi-memory status` starts the background process and returns once it answers. */
  const start = Effect.fn("VixiMemoryService.start")(function* (program: string, page?: string) {
    // The window asks for several things at once, and the first of them may have started it.
    const already = yield* running(page);
    if (already !== null) return already;
    yield* runner
      .run({
        command: program,
        args: ["status"],
        env,
        timeout: "30 seconds",
        outputMode: "truncate",
      })
      .pipe(Effect.ignore({ log: true }));
    return yield* running(page);
  }, starting.withPermit);

  const send = Effect.fn("VixiMemoryService.send")(function* (
    address: Address,
    { method, path: target, body }: VixiMemoryRequest,
  ) {
    const noAnswer = noAnswerFrom(address);
    const request = HttpClientRequest.make(method)(
      `http://127.0.0.1:${address.port}${target}`,
    ).pipe(
      HttpClientRequest.bearerToken(address.token),
      body === undefined ? (same) => same : HttpClientRequest.bodyJsonUnsafe(body),
    );
    const { status, text } = yield* http.execute(request).pipe(
      Effect.flatMap((answer) =>
        Effect.map(answer.text, (text) => ({ status: answer.status, text })),
      ),
      Effect.timeout("2 minutes"),
      Effect.mapError(noAnswer),
    );
    if (status < 400) return text;
    const {
      error,
      help = null,
      needs = null,
    } = yield* decodeRefusal(text).pipe(Effect.mapError(noAnswer));
    return yield* new VixiMemoryError({ message: error, help, needs, isNotFound: status === 404 });
  });

  const oldNotes = readOldNotes(env.VIXI_MEMORY_DIR || path.join(home, ".vixi-memory")).pipe(
    Effect.provideService(FileSystem.FileSystem, fileSystem),
    Effect.provideService(Path.Path, path),
    Effect.tapError((cause) => Effect.logWarning("The old memory cannot be read", cause)),
    Effect.mapError(
      () =>
        new VixiMemoryError({ message: "The old memory cannot be read.", help: null, needs: null }),
    ),
  );

  /** The running process, started if need be. Null when Vixi Memory is not installed. */
  const reach = Effect.fn("VixiMemoryService.reach")(function* (page?: string) {
    const found = yield* running(page);
    if (found !== null) return found;
    const program = yield* findProgram();
    if (program === null) return null;
    const started = yield* start(program.path, page);
    if (started !== null) return started;
    return yield* notStarted(program.path);
  });

  return VixiMemoryService.of({
    page: Effect.fn("VixiMemoryService.page")(function* () {
      const found = yield* reach();
      if (found === null) return { installed: false };
      const html = yield* send(found, PAGE);
      const notes = yield* oldNotes.pipe(Effect.orElseSucceed(() => []));
      return {
        installed: true,
        version: found.id,
        html: forEveryClient(html),
        isNightbook: isNightbook(found.version),
        hasOldNotes: notes.length > 0,
      };
    }),
    request: Effect.fn("VixiMemoryService.request")(function* ({
      start: mayStart,
      version,
      ...input
    }) {
      const target = openPath(input.path);
      if (target === null) {
        return yield* new VixiMemoryError({
          message: "Vixi Memory's window may not ask for this.",
          help: null,
          needs: null,
        });
      }
      const found = yield* mayStart ? reach(version) : stillRunning(version);
      if (found === null) {
        return mayStart ? { installed: false } : { installed: true, running: false };
      }
      if (found.id !== version) return { installed: true, running: "another version" };
      const text = yield* send(found, { ...input, path: target });
      const answer = yield* decodeAnswer(text).pipe(Effect.mapError(noAnswerFrom(found)));
      return { installed: true, running: true, answer };
    }),
    card: Effect.fn("VixiMemoryService.card")(function* ({
      attachmentId,
      start: mayStart,
      knowsVixiMemory = false,
    }) {
      const found = yield* mayStart ? reach() : Effect.orElseSucceed(running(), () => null);
      if (found === null) return mayStart ? "other" : "stopped";
      const page = yield* send(found, PAGE);
      const file = resolveAttachmentPathById({ attachmentsDir, attachmentId });
      if (file === null) return "other";
      const card = yield* fileSystem.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
      // Vixi Memory marks its page as a card, and a stored card has our policy in it. A server that
      // asked for a wider policy does not match, as it could send away what the page reads.
      const isOwn = card.replace(CARD, "<html") === injectMcpAppCsp(page, undefined);
      const html = knowsVixiMemory ? page : forEveryClient(page);
      if (isOwn && html === page) return { version: found.id, html: null };
      // A chat keeps the page of its day, which asks for what this version may no longer have. This
      // version's page is its own, whoever says to be Vixi Memory here.
      if (!isOwn && !canShow(found.version, card)) return "other";
      return { version: found.id, html: card.includes(CARD) ? html.replace("<html", CARD) : html };
    }),
    bringOldNotes: Effect.fn("VixiMemoryService.bringOldNotes")(function* ({ version }) {
      const found = yield* reach(version);
      if (found === null) return;
      if (version !== undefined && found.id !== version) {
        return yield* new VixiMemoryError({
          message: "Vixi Memory was updated.",
          help: null,
          needs: null,
        });
      }
      for (const body of yield* oldNotes) {
        yield* send(found, { method: "POST", path: "/api/notes", body });
      }
    }),
  });
});

export const layer = Layer.effect(VixiMemoryService, make);
