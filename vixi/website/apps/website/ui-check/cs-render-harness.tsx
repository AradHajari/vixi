// cs-render harness page: /cs.html?fx=code|table|callouts|misc|mermaid|chart|partial&theme=light|dark&dir=ltr|rtl&stream=1
// stream=1 feeds the fixture in small chunks (like a streaming reply). Never shipped.
import "../../shell/src/shell.css";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "@vixi/ui/components/i18n/provider";
import type { Messages } from "@vixi/ui/lib/i18n/format";
import { Markdown } from "@vixi/ui/components/app/markdown";
import { createTeamApp, TeamAppProvider } from "./team-app";
import type { HermesClient } from "@hermes/client";
import en from "../messages/app/en.json";
import { FX } from "./cs-render-fixtures";

const q = new URLSearchParams(location.search);
const theme = q.get("theme") === "dark" ? "dark" : "light";
const dir = q.get("dir") === "rtl" ? "rtl" : "ltr";
const html = document.documentElement;
html.dataset.theme = theme; html.dir = dir; html.classList.add("js"); html.style.colorScheme = theme;
document.body.style.background = "var(--bg)"; document.body.style.margin = "0";

const fx = q.get("fx") ?? "code";
const full = (window as unknown as { __CS_MD?: string }).__CS_MD ?? (fx === "all" ? Object.values(FX).join("\n\n") : FX[fx] ?? "");
const stream = q.get("stream") === "1";
const app = createTeamApp(new Proxy({ signedIn: true } as unknown as HermesClient, { get: (t, k) => (k in t ? (t as never)[k] : () => Promise.resolve(null)) }));

function Page() {
  const [n, setN] = useState(stream ? 0 : full.length);
  useEffect(() => {
    if (!stream) return;
    const stop = Number(q.get("at") ?? full.length);
    const id = setInterval(() => setN((v) => { if (v >= stop) { clearInterval(id); return v; } return Math.min(stop, v + Number(q.get("step") ?? 7)); }), 30);
    return () => clearInterval(id);
  }, []);
  const done = n >= full.length;
  return (
    <div style={{ maxWidth: 720, margin: "0 auto", padding: 16 }} data-testid="page" data-done={done || undefined}>
      <Markdown text={full.slice(0, n)} blocks streaming={stream && !done} />
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <I18nProvider locale="en" messages={en as unknown as Messages}><TeamAppProvider value={app.value}><Page /></TeamAppProvider></I18nProvider>,
);
