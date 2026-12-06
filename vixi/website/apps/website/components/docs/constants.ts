/** Public addresses of the open-source release. Every page reads them from here. */
export const REPO_URL = "https://github.com/AradHajari/vixi";
export const RELEASES_URL = `${REPO_URL}/releases`;
export const repoFile = (path: string) => `${REPO_URL}/blob/main/${path}`;
export const repoDir = (path: string) => `${REPO_URL}/tree/main/${path}`;

export const IMAGE_PREFIX = "ghcr.io/aradhajari/vixi-";
export const IMAGE_TAG = "v0.2.1";
export const IMAGES: ReadonlyArray<readonly [name: string, what: string]> = [
  ["control", "Accounts, devices, approvals, the vault and workspace lifecycle"],
  ["edge", "WebSocket and HTTP gateway for apps, computers and workspaces"],
  ["web", "The Vixi AI web app"],
  ["user", "One person's workspace: Hermes Agent with the Vixi patches and plugins"],
  ["files", "Optional document and media service"],
  ["browser", "Optional read-only browser volume"],
  ["devtools", "Optional read-only coding tools volume"],
];

/** Where a local install answers when no domain is set. */
export const LOCAL_URL = "http://localhost:8080";
/** The one-line install. */
export const INSTALL_COMMAND = `curl -fsSL https://raw.githubusercontent.com/AradHajari/vixi/${IMAGE_TAG}/deploy/install.sh | bash`;
