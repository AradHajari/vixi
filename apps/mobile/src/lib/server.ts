// Which server this phone signs in to: Vixi Cloud (the build's own) or a self-hosted one confirmed on the sign-in screen.
// Read once at start, before any token is read: secrets wait for `serverReady` (lib/hermes.ts), and changing the server
// restarts the app. Each server's tokens and device key have their own names in the keychain (client `scopedStore`).
// It can only be changed while signed out, when this phone holds no chats, drafts or queue of any account (wipe.ts).
import AsyncStorage from "@react-native-async-storage/async-storage";
import { restoreServerChoice, type DiscoveredServer, type ServerChoice } from "@hermes/client";
import { reloadAppAsync } from "expo";
import { PLAIN_HTTP, setEndpoints } from "./config";
import { SERVER_KEY } from "./devicePrefKeys";

let current: ServerChoice | null = null;
let selfHosted = false;

export const currentServer = () => current;
/** Plans, billing and upgrades exist only on Vixi Cloud. */
export const isSelfHosted = () => selfHosted;

/** Never rejects: an unreadable or no longer allowed choice means Vixi Cloud. */
export const serverReady: Promise<void> = AsyncStorage.getItem(SERVER_KEY).then((raw) => {
  const saved = raw ? (JSON.parse(raw) as { server?: unknown; edition?: unknown }) : null;
  const server = restoreServerChoice(saved?.server ?? null);
  if (!server || (server.origin.startsWith("http://") && !PLAIN_HTTP)) return;
  current = server;
  selfHosted = saved?.edition === "self-hosted";
  setEndpoints(server.apiUrl, server.edgeUrl);
}).catch(() => undefined);

/** Saves the confirmed server (null: Vixi Cloud) and restarts the app on it. */
export async function chooseServer(found: DiscoveredServer | null): Promise<void> {
  if (found) {
    const { origin, apiUrl, edgeUrl, webUrl, edition } = found;
    await AsyncStorage.setItem(SERVER_KEY, JSON.stringify({ server: { origin, apiUrl, edgeUrl, webUrl }, edition }));
  } else {
    await AsyncStorage.removeItem(SERVER_KEY);
  }
  await reloadAppAsync("server changed");
}
