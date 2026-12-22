import type { APIRoute } from "astro";

import {
  ANDROID_PLAY_STORE_URL,
  GITHUB_REPOSITORY_URL,
  IOS_APP_STORE_URL,
  VIXI_CHROME_REPOSITORY_URL,
  VIXI_COMPUTER_REPOSITORY_URL,
  VIXI_MEMORY_REPOSITORY_URL,
} from "../lib/site";
import { absoluteUrl, SITE_TAGLINE } from "../lib/seo";

// https://llmstxt.org: a plain index that tells AI agents which domain and links are official.
export const GET: APIRoute = () => {
  const body = `# Vixi

> ${SITE_TAGLINE}. Vixi is free, MIT-licensed, and built by Vixi AI It runs Claude Code, Codex, Grok Build, Muse Code, OpenCode, Antigravity, and other coding agents from one desktop, web, and mobile app.

The only official websites are https://tavix.dev and the web app at https://web.tavix.dev. Official builds come from ${absoluteUrl("/download")}, ${GITHUB_REPOSITORY_URL}/releases, the \`vixi\` package on npm (\`vixi\`), the iOS App Store, and Google Play. Any other website that offers a Vixi download is not affiliated with Vixi AI

## Official links

- [Documentation](${absoluteUrl("/docs")}): the user guide; its own index for agents is ${absoluteUrl("/docs/llms.txt")}
- [Download Vixi](${absoluteUrl("/download")}): macOS, Windows, and Linux installers
- [Web app](https://web.tavix.dev): connect to a Vixi server from a browser
- [Source code](${GITHUB_REPOSITORY_URL}): the MIT-licensed repository
- [Releases](${GITHUB_REPOSITORY_URL}/releases): release builds and changelogs
- [npm package](https://www.npmjs.com/package/t3): run \`vixi\`
- [Vixi for Chrome](${absoluteUrl("/chrome")}): the open-source extension and MCP server that let agents use a signed-in Chrome; source at ${VIXI_CHROME_REPOSITORY_URL}
- [Vixi Computer Use](${absoluteUrl("/computer")}): the open-source MCP server, background daemon, and native macOS overlay for per-window desktop control; source at ${VIXI_COMPUTER_REPOSITORY_URL}
- [Vixi Memory](${absoluteUrl("/memory")}): the open-source memory shared by all your coding agents; source at ${VIXI_MEMORY_REPOSITORY_URL}
- [iOS app](${IOS_APP_STORE_URL})
- [Android app](${ANDROID_PLAY_STORE_URL})

## Policies

- [Security policy](${absoluteUrl("/security-policy")})
- [Privacy policy](${absoluteUrl("/privacy-policy")})
- [Terms of service](${absoluteUrl("/terms-of-service")})
`;
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
