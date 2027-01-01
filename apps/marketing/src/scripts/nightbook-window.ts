import { currentTheme, subscribeToTheme } from "../ui/theme";

interface Request {
  id?: number;
  method?: string;
  params?: {
    uri?: string;
    arguments?: { method: string; path: string; body: object | null };
    mode?: "inline" | "fullscreen";
  };
}

/**
 * Nightbook's own window, with a made-up memory that lives in this page. The two talk as the window does with Vixi:
 * JSON-RPC, as MCP Apps say. As a card it leaves the wheel and the finger to the page.
 */
async function showWindow(box: HTMLElement) {
  const { World } = await import("../lib/nightbook-world");
  const world = new World("demo");
  const frame = box.querySelector("iframe")!;
  const post = (message: object) =>
    frame.contentWindow!.postMessage({ jsonrpc: "2.0", ...message }, "*");

  const look = () => {
    frame.style.colorScheme = currentTheme();
    return {
      theme: currentTheme(),
      displayMode: document.fullscreenElement === box ? "fullscreen" : "inline",
      availableDisplayModes: document.fullscreenEnabled ? ["inline", "fullscreen"] : ["inline"],
      nightbook: { write: true },
    };
  };
  const tellLook = () => post({ method: "ui/notifications/host-context-changed", params: look() });

  const ask = (method: string, address: string, body: object) => {
    const { pathname, searchParams } = new URL(address, location.href);
    return world.handle(method, pathname.replace("/api/", ""), searchParams, body);
  };
  const answer = async ({ method, params = {} }: Request) => {
    if (method === "ui/initialize")
      return { hostInfo: { name: "Vixi", version: "1" }, hostContext: look() };
    if (method === "resources/read") {
      const text = JSON.stringify(ask("GET", params.uri!.replace("ui://nightbook", ""), {}));
      return { contents: [{ uri: params.uri, mimeType: "application/json", text }] };
    }
    if (method === "tools/call") {
      const { method: how, path, body } = params.arguments!;
      return { content: [], structuredContent: ask(how, path, body ?? {}) };
    }
    if (method === "ui/request-display-mode") {
      if (params.mode === "fullscreen") await box.requestFullscreen();
      else if (document.fullscreenElement) await document.exitFullscreen();
      return { mode: look().displayMode };
    }
    throw new Error(`Method not found: ${method}`);
  };

  addEventListener("message", async ({ source, data }: MessageEvent<Request>) => {
    if (source !== frame.contentWindow || data.id === undefined || !data.method) return;
    try {
      post({ id: data.id, result: await answer(data) });
    } catch (cause) {
      const { message, help, needs, status } = cause as Error & Record<string, unknown>;
      const code = status === 404 ? -32002 : -32603;
      post({
        id: data.id,
        error: { code, message, data: { error: message, help, needs, status } },
      });
    }
  });
  subscribeToTheme(tellLook);
  box.addEventListener("fullscreenchange", tellLook);
  look();
  frame.src = frame.dataset.src!;
}

const box = document.querySelector<HTMLElement>("[data-nightbook-window]");
if (box) {
  const near = new IntersectionObserver(
    ([entry]) => {
      if (!entry?.isIntersecting) return;
      near.disconnect();
      void showWindow(box);
    },
    { rootMargin: "400px" },
  );
  near.observe(box);
}
