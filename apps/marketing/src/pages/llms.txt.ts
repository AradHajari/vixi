import type { APIRoute } from "astro";

import {
  GITHUB_REPOSITORY_URL,
  VIXI_CHROME_REPOSITORY_URL,
  VIXI_COMPUTER_REPOSITORY_URL,
  VIXI_MEMORY_REPOSITORY_URL,
  WEB_APP_URL,
} from "../lib/site";
import { absoluteUrl, SITE_TAGLINE } from "../lib/seo";

// https://llmstxt.org: a plain index that tells AI agents which domain and links are official.
export const GET: APIRoute = () => {
  const body = `# Vixi

> ${SITE_TAGLINE}. Vixi is free, MIT-licensed, and made by Vixi AI. It runs Claude Code, Codex, OpenCode, Antigravity, Grok Build, Muse Code and other coding agents on your own computer, with your own accounts and one shared memory.

The only official websites are https://tavix.dev and the web app at ${WEB_APP_URL}. Official builds come from ${absoluteUrl("/download")} and ${GITHUB_REPOSITORY_URL}/releases. Any other website that offers a Vixi download is not affiliated with Vixi AI.

## Official links

- [Documentation](${absoluteUrl("/docs")}): the user guide; its own index for agents is ${absoluteUrl("/docs/llms.txt")}
- [Download](${absoluteUrl("/download")}): Mac, Windows, Linux and Android, and the terminal install commands
- [Web app](${WEB_APP_URL}): reach your computers from a browser
- [Integrations](${absoluteUrl("/integrations")}): the agents, code hosts, issue trackers and tools that work with Vixi
- [Security](${absoluteUrl("/security")}): permission modes, approvals, secrets and what leaves your computer
- [Pricing](${absoluteUrl("/pricing")}): Vixi is free; agents run on your own plans
- [Source code](${GITHUB_REPOSITORY_URL}): the MIT-licensed repository
- [Vixi Memory](${absoluteUrl("/memory")}): open-source memory, shared across your AI providers and devices; one map of what your AI knows about you, which your AI keeps in order by itself, and where you can read, change and undo anything; finds what matters, also if you don’t name it; works with the desktop apps of ChatGPT and Claude, with Codex, Claude Code, Gemini CLI, Cursor, T3 Code, Vixi and others, on computers with macOS, Windows or Linux; source at ${VIXI_MEMORY_REPOSITORY_URL}
- [Vixi for Chrome](${absoluteUrl("/chrome")}): the open-source extension and MCP server that let agents use a signed-in Chrome; source at ${VIXI_CHROME_REPOSITORY_URL}
- [Vixi Computer Use](${absoluteUrl("/computer")}): the open-source MCP server for controlling desktop apps in the background on macOS 14+, Windows 10/11 and Linux (X11 and Wayland/XWayland); source at ${VIXI_COMPUTER_REPOSITORY_URL}
- [Support](${absoluteUrl("/support")}): how to get help and report a bug

## Policies

- [Security policy](${absoluteUrl("/security-policy")})
- [Privacy policy](${absoluteUrl("/privacy-policy")})
- [Terms of service](${absoluteUrl("/terms-of-service")})
`;
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
