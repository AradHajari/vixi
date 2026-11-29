import "./fonts";
import "./shell.css";
import { createRoot } from "react-dom/client";
import { VixiShell } from "@vixi/ui/shell/shell";
import { ScreenBoundary } from "@vixi/ui/components/screen-boundary";
import { browserHost } from "./host";
import { loadMessages } from "./messages";

// Each route has its own crash screen (VixiShell); this one catches the rest, so no render error ever leaves a blank page.
void browserHost().then((host) => {
  createRoot(document.getElementById("root")!).render(<ScreenBoundary name="app" variant="app"><VixiShell host={host} loadMessages={loadMessages} /></ScreenBoundary>);
});
