/** Public addresses of the open-source release. Every page reads them from here. */
export const REPO_URL = "https://github.com/AradHajari/vixi";
export const RELEASES_URL = `${REPO_URL}/releases`;
export const repoFile = (path: string) => `${REPO_URL}/blob/main/${path}`;
export const repoDir = (path: string) => `${REPO_URL}/tree/main/${path}`;

export const IMAGE_PREFIX = "ghcr.io/aradhajari/vixi-";
export const IMAGE_TAG = "latest";
export const IMAGES: ReadonlyArray<readonly [name: string, what: string]> = [
  ["accounts", "Sign-in, accounts, the Vixi API, and the provisioner that starts one agent container per person"],
  ["agent", "One person's Vixi: Hermes Agent with its web app and the Vixi plugins"],
  ["agent-firewall", "Keeps agents from reaching each other, the server or its internal services"],
];

/** Where a local install answers when no domain is set. */
export const LOCAL_URL = "http://localhost:8080";
/** The one-line install. */
export const INSTALL_COMMAND = `curl -fsSL ${RELEASES_URL}/latest/download/install.sh | sh`;
