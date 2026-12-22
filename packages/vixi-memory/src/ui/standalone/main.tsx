import { initializeGT, msg, mSource } from "gt-i18n";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import { MemoryApp } from "../MemoryApp.tsx";
import { createHttpClient } from "./httpClient.ts";
import { takeToken, TOKEN_STORAGE_KEY } from "./token.ts";

const DARK_QUERY = "(prefers-color-scheme: dark)";

function useSystemTheme(): "light" | "dark" {
  const [dark, setDark] = useState(() => window.matchMedia(DARK_QUERY).matches);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the OS color scheme media query
  useEffect(() => {
    const media = window.matchMedia(DARK_QUERY);
    const onChange = () => setDark(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  return dark ? "dark" : "light";
}

function Standalone({ token }: { readonly token: string | null }) {
  const theme = useSystemTheme();
  const [client] = useState(() =>
    token === null
      ? null
      : createHttpClient({
          token,
          onUnauthorized: () => sessionStorage.removeItem(TOKEN_STORAGE_KEY),
        }),
  );
  if (client === null) {
    return (
      <div className="vm-app vm-standalone-message" data-theme={theme}>
        <p className="vm-card">
          {mSource(
            msg(
              "This page needs the access link from the memory command. Run `memory ui` again to open it.",
            ),
          )}
        </p>
      </div>
    );
  }
  return <MemoryApp client={client} theme={theme} t={mSource} className="vm-standalone" />;
}

const token = takeToken({
  hash: window.location.hash,
  storage: sessionStorage,
  clearHash: () =>
    history.replaceState(null, "", `${window.location.pathname}${window.location.search}`),
});

// Standalone has no translations: GT only formats source English (plurals, values).
await initializeGT({ defaultLocale: "en", locales: ["en"] });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Standalone token={token} />
  </StrictMode>,
);
