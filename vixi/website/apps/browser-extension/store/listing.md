# Chrome Web Store listing: Vixi AI for Chrome

Submitted 2026-11-19: version 0.8.2 is in review (status "Pending review", auto-publish after review; Google flagged
`<all_urls>` for an in-depth review). Item ID `pglmjjagngiikclccijlmpebfnapdblj`, publisher "Vixi AI" (contact
support@tavix.dev, verified; trader declaration pending Google's identity check). Everything below was checked
against the code in `apps/browser-extension/src` and the built `dist/manifest.json` of version 0.8.2.

## Upload

| | |
|---|---|
| Package | `dist-zip/vixi-ai-chrome-0.8.2.zip` (`pnpm --filter ./apps/browser-extension zip`, which builds with `build.mjs --store`), 125,453 bytes, 17 files |
| SHA-256 | `d2634024e7c5165945cb7769a687a3e1f80329e4f054397660b11180fc6f7d12` |
| Manifest | MV3, version 0.8.2, minimum Chrome 116, no source maps, no `server.json` (so it uses production) |
| Server | `https://tavix.dev` (default in `src/background/config.ts`; it reads `https://tavix.dev/config.json`, which points at `https://api.tavix.dev` and `https://edge.tavix.dev`). The store build offers only this server: Options has no Server section (`STORE_BUILD`, `test/store-build.test.ts`). Staging and Custom stay in dev builds and the site downloads. |
| Version | 0.8.2 (bumped from 0.8.1 for the `eval()` removal below; the store-build Options change kept 0.8.2 because nothing was uploaded). 0.8.2 is the first upload. When it is published, point the site's "Chrome Web Store listing coming soon" at
https://chromewebstore.google.com/detail/pglmjjagngiikclccijlmpebfnapdblj. Bump `package.json` "version" for every later upload: the store rejects a version it has seen. |

## Store listing tab

**Name** (from the manifest): Vixi AI for Chrome

**Summary** (the manifest `description`, 92 of 132 characters):
Let Vixi AI see and use your Chrome tabs, with your logins. Pause or disconnect it any time.

**Category:** Productivity › Workflow & Planning (Productivity › Tools also fits)

**Language:** English

**Detailed description** (paste as plain text):

```
Vixi AI for Chrome lets Vixi, your personal AI assistant, use your own Chrome when you ask. Vixi opens pages, reads them, fills in forms, clicks and checks the result, on the sites where you're already signed in.

HOW IT WORKS
• Click "Connect to Vixi AI". The Vixi AI app opens and you approve this browser with one click, or approve it on your phone. Your Vixi AI password never goes through the extension.
• Ask Vixi from any device: the web app, your phone or your computer. When a task needs a website, Vixi does it in your Chrome, with your logins.
• Vixi works in its own tabs, in the background, grouped in a red "Vixi" tab group. The tab you're using stays yours.

YOU'RE ALWAYS IN CONTROL
• A red outline and a "Vixi is using this tab" bar mark every tab Vixi is working in.
• Take over: Vixi waits on that tab until you hand it back. Stop: Vixi stops working there.
• Pause Vixi for the whole browser from the toolbar button, or disconnect this browser at any time.
• Vixi can't open or control Vixi AI's own pages, or cloud metadata addresses. This is enforced inside the extension.
• Password fields are never read, cookie values are never read, and sign-in headers and token-like values are removed from the network logs Vixi can see.
• Turn off "Let Vixi run page scripts" in Options and Vixi can't run its own JavaScript on pages.

WHAT VIXI CAN DO IN CHROME
List, open, switch and close tabs and windows; go to a page, back and forward; read page text and structure; take screenshots; click, type, press keys, pick from menus, scroll, hover, and drag and drop; upload a file you gave Vixi; answer page dialogs; read console and network logs to debug a web app; preview a page as a phone or another screen size; save a page as a PDF.

PRIVACY
Vixi uses your Chrome only for tasks you give it. To pick the right tab it reads the titles and addresses of your open tabs. In the tabs it works in, it reads the page text and structure, takes screenshots, and can read the page's console and network logs, site storage, dialogs and downloads. If you type or click in one of those tabs, Vixi is told that you did, not what you typed. What it reads, and this browser's name, go only to your own private Vixi instance and to the AI model provider for your account, so Vixi can do what you asked. It has no access to your browser history and does nothing while paused. We don't sell your data, don't use it for advertising and don't use it to train AI models. Privacy policy: https://tavix.dev/privacy

REQUIREMENTS
A Vixi AI account (https://tavix.dev) and Chrome 116 or newer.
```

**Store assets**

| Asset | File | Size | Checked |
|---|---|---|---|
| Store icon | `store/store-icon-128.png` | 128×128 PNG | alpha is fine for the icon |
| Small promo tile | `store/promo-small-440x280.png` | 440×280 PNG | no alpha |
| Marquee promo tile | `store/promo-marquee-1400x560.png` | 1400×560 PNG | no alpha |
| Screenshot 1 | `store/screenshots/01-uses-your-tabs.png` | 1280×800 PNG, RGB 8-bit | no alpha |
| Screenshot 2 | `store/screenshots/02-connect.png` | 1280×800 PNG, RGB 8-bit | no alpha |
| Screenshot 3 | `store/screenshots/03-in-control.png` | 1280×800 PNG, RGB 8-bit | no alpha |
| Screenshot 4 | `store/screenshots/04-any-device.png` | 1280×800 PNG, RGB 8-bit | no alpha |
| Screenshot 5 | `store/screenshots/05-status.png` | 1280×800 PNG, RGB 8-bit | no alpha |

The screenshots show the real built extension (production settings) driven by Playwright against a local stand-in
for tavix.dev. The demo sites ("Osteria Lumen", "Orbit Air") and the person "Sam Rivera" are made up. To make them
again: `pnpm --filter ./apps/browser-extension build`, then `node store/screenshots/capture.mjs <rawDir>` and
`node store/screenshots/compose.mjs <rawDir>` from `apps/browser-extension` (about 25 s, macOS).

**URLs** (checked with `curl -sIL` on 2026-11-19)

| Field | URL | Status |
|---|---|---|
| Homepage | https://tavix.dev | 200 |
| Support | https://tavix.dev/support | 200 (support@tavix.dev) |
| Privacy policy | https://tavix.dev/privacy | 200. Its "Browser extension" paragraph (`privacy.sections.device.paragraphs[8]`, 23 languages) lists what the extension reads and sends; the data usage answers below match it |

## Privacy practices tab

**Single purpose**

Vixi AI for Chrome connects the user's Chrome to their Vixi AI assistant, so Vixi can see and operate browser tabs
when the user asks it to, with an in-page indicator and controls to take over, stop, pause or disconnect it.

**Permission justifications** (the built manifest has these 6 permissions, 1 host permission and no optional
permissions)

| Permission | Why it's needed | Where |
|---|---|---|
| `tabs` | Vixi lists the open tabs (title and address) to find the one the user means, and opens, switches, reloads, goes back and forward in, and closes tabs. It also watches tab updates and closes to keep its session right. | `src/background/tools/index.ts`, `tools/tabs.ts`, `tools/common.ts`, `tools/manage.ts`, `src/background/index.ts` |
| `tabGroups` | Every tab Vixi is working in goes into a red "Vixi" tab group, so the user can always see which tabs Vixi controls. When Vixi is done, a tab that was the user's own goes back to its old group and place. | `src/background/session.ts`, `tools/manage.ts` |
| `scripting` | Injects the extension's own bundled page agent (`page/agent.js`) to read a page's text and structure and to click and type in it. Also injects the "Vixi is using this tab" indicator (`page/overlay.js`), with `executeScript` and a content script registered only while Vixi is working. | `src/background/tools/page.ts`, `src/background/session.ts` |
| `debugger` | Gives Vixi real mouse and keyboard input (so sites accept the clicks), screenshots of background tabs, the console and network log for debugging web apps, page dialogs, device previews and save-as-PDF. It's attached only to tabs Vixi is working in, and Chrome shows its own "started debugging this browser" bar. | `src/background/tools/cdp.ts`, `tools/common.ts`, `tools/devtools.ts`, `tools/logs.ts`, `tools/index.ts` |
| `storage` | Keeps the settings (server, browser name, pause, page scripts), the pairing (device key and Vixi AI tokens) and the current session state on the device. | `src/background/store.ts`, `node.ts`, `control.ts`, `keys.ts`, `src/options/options.ts` |
| `alarms` | A one-minute watchdog that reconnects to Vixi AI and refreshes the sign-in after Chrome puts the service worker to sleep, and clears tabs Vixi has finished with. | `src/background/index.ts` |
| Host `<all_urls>` | Vixi works on whatever site the user asks it to, so the page agent and indicator must be able to run there (`chrome.scripting`), and `captureVisibleTab` needs host access. It also lets the extension reach the user's Vixi AI server (tavix.dev, api.tavix.dev, edge.tavix.dev, or a self-hosted server). Vixi AI's own pages and cloud metadata addresses are blocked in code. | `src/background/tools/page.ts`, `session.ts`, `tools/index.ts`, `tools/policy.ts`, `config.ts` |

**Remote code: answer "Yes, I am using remote code".** Justification to paste:

```
The extension's own code is all in the package (MV3, no remotely hosted scripts). One optional feature runs remote code: browser.evaluate runs a short JavaScript expression that the user's own Vixi AI assistant sends, in the tab it is working in, to read or change that page (for example, read a value a page doesn't show as text). It runs through the Debugger API (Runtime.evaluate), only in tabs Vixi is controlling, never on Vixi AI's own pages, and users can turn it off in Options ("Let Vixi run page scripts").
```

> 0.8.2 removed the only other path: `browser.evaluate` used to fall back to `eval()` inside
> `chrome.scripting.executeScript` when the debugger couldn't attach, which the MV3 policy forbids for a string from a
> remote source (only the Debugger and User Scripts APIs are exempt). Without the debugger it now returns
> "page scripts need Chrome's debugger" (`src/background/tools/index.ts`). The built `dist/` has no `eval(` or
> `new Function`.

**Data usage** (what the extension sends off the device: to the user's own Vixi instance through edge.tavix.dev, and
from there to the AI model provider, only while Vixi does a task the user gave it; nothing while paused). Each row matches
the privacy policy's "Browser extension" paragraph.

| Category | Answer | What the code does |
|---|---|---|
| Website content | Yes | In the tabs Vixi works in: page text and structure (`browser.text`, `snapshot`, `dom`, `find`), screenshots and save-as-PDF (`screenshot`, `pdf`), site storage (`storage`: local/session storage values with secret-looking ones hidden, cookie names only), console and network logs with text response bodies on request (`console`, `errors`, `network`), page dialog text (`dialog`) and downloads started there (`downloads`: file name and address). |
| Web history | Yes | The titles and addresses of all open tabs (`browser.tabs`), and the addresses of the pages Vixi opens. No access to Chrome's history (no `history` permission). |
| User activity | Yes | Console and network logs of the tabs Vixi works in (`tools/logs.ts`). If the user types or clicks in such a tab, the page agent reports that they did (event kinds, a count and the element's label, never the typed text; `tools/common.ts` `decorate`). |
| Personally identifiable information | Yes | Names, emails or addresses shown on pages Vixi reads; also this browser's name ("Chrome on Mac", sent when it registers). |
| Personal communications | Yes (conservative) | Only if the user asks Vixi to read a page that shows messages or email. |
| Financial and payment information | Yes (conservative) | Only if a page Vixi reads shows it. In the page structure Vixi reads, password, hidden, `cc-*` and one-time-code field values are masked, but a screenshot shows what is on screen (the policy says so). |
| Health information | Yes (conservative) | Only if a page Vixi reads shows it. |
| Authentication information | No | Password fields are masked (`••••`), cookie values are never read (names only), secret-looking storage values are hidden, and `Authorization`, `Cookie` and token-like values are removed from network logs and response bodies (`tools/logs.ts`, `tools/devtools.ts`, `page/agent.js`). The extension's own Vixi AI pairing tokens stay with Vixi AI. A key a page shows as plain text would still appear in page text or a screenshot; check this too if you want the fully conservative answer. |
| Location | No | The extension never reads the user's location. (`browser.emulate` can set a fake location for testing a page.) |

The three "conservative" rows are honest either way: the extension has no code that looks for those data types, but
a user can point Vixi at any page. Checking them is the safer answer for review.

**Certifications** (all three are true per the code and https://tavix.dev/privacy: "We do not sell your data, we do
not use it for advertising, and we do not use your conversations to train AI models")

- [x] I do not sell or transfer user data to third parties, outside of the approved use cases
- [x] I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- [x] I do not use or transfer user data to determine creditworthiness or for lending purposes

## Open points before submitting

1. Ship the website so https://tavix.dev/privacy shows the new "Browser extension" paragraph (branch
   `lane/cws-fixes`, commits 982e01af2 and 3fbef0343). On 2026-11-19 prod already had the Hetzner hosting fix but still
   the old one-line paragraph. The store requires the policy to match the disclosures above.
