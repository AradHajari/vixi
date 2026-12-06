# Vixi AI brand system (source of truth for every page and asset)


## RENAME (Arad, 2026-10-16): the brand is now **Vixi AI**. Write "Vixi AI" in all new text. Logo: a bold geometric wordmark "VIXI" whose X is the custom X symbol (the X symbol alone = the app icon/favicon).

## Names
- **Vixi AI**: the company and product brand. Logo, header, footer, app icon, legal, page titles (`… · Vixi AI`).
- **Vixi**: the AI's name and the mascot. Wake phrase "Hey Vixi". In copy, Vixi is the one who acts: "Vixi books it", "Ask Vixi". The product is Vixi AI; the assistant you talk to is Vixi. "Meet Vixi, your AI from Vixi AI."
- Vixi meaning (About/brand pages): Italian *tutti*, "all together" (the whole orchestra plays at once); Persian *tuti* (طوطی), the parrot, the talking messenger bird.
- Mascot idea: **"a cloud of intelligence wrapped in a prism."** (The Vixi AI symbol no longer has a prism window: since 2026-10-17 it is four rounded squares around a red star; see Logo.)
- Never write a former product name in user-facing copy. Hostnames and CLI names stay as they are; where users see a command, keep it working and don't rename it.

## Positioning (what we say, in order of importance)
1. **Everything together.** Your phone, computer, inbox, calendar, chats and apps, in one assistant that sees the whole picture.
2. **It does the work.** Not just answers: Vixi books, pays (with your approval), schedules, replies, files, codes and ships.
3. **It gets to know you.** It remembers your people, preferences and routines, gets better every week, and you can see, edit or wipe what it knows.
4. **You stay in control.** It asks before sending, buying or deleting. Payments need a signed approval on your device, within your limits. Passwords live in an encrypted vault the model never sees.
Do NOT lead with "cloud", "instances", "containers" or infrastructure. Mention "your own private Vixi" at most, in the security section.

## Prime directive (Arad)
Sleek and high-class, like Apple and Muse: stunning and creative, but **never exaggerated or busy**. Generous whitespace, few elements per view, one accent at a time, the prism used sparingly, the mascot small and purposeful, subtle motion. When choosing between rich and calm, choose calm. Media is editorial and natural, never the over-stylized "AI look".

## Copy rule (Arad, overrides everything below): feature-first and literal
Copy must say **what Vixi actually does and how**, in plain words, like a product manual written by Apple. No clever slogans standing in for meaning, no vague benefit talk, no AI-sounding phrasing (no "not X, but Y" flourishes, no rhetorical triplets, no "unlock/seamless/effortless", no puns, no em-dash chains). Lead with the feature, then the concrete process, then the result. Pain points are at most one short line of context.
Model example (coding): "Vixi works with your Claude Code or Codex. You describe the change. Vixi writes the prompt for your coding agent, watches it work, reviews the diff and the test results, asks it for fixes when something is off, and sends you the finished pull request to approve." The coding demo shows exactly this loop.
Sound human (Arad): write like a thoughtful product writer explaining Vixi to a smart friend: plain, specific, warm, confident, varied sentence length, contractions. Test every line: would a person say this out loud when explaining Vixi, and does it say what Vixi does? No slogans that need decoding, no wordplay twists, no "Not just X. Y.", no faux-poetic fragments.
Every feature section answers: What does it connect to? What does Vixi do, step by step? What do I see or approve? What's the result?

## Voice
Apple-simple. Short declaratives. Concrete outcomes over adjectives. Warm, a little playful (Vixi is cute), never cutesy in the UI chrome. Second person. No exclamation marks in headings. No buzzwords ("revolutionary", "supercharge", "seamless", "unlock"). Real example tasks beat abstract claims.
- Tagline: **"Say it once. Vixi handles the rest."**
- One-liner: "Vixi is a personal AI agent from Vixi AI. It connects to your email, calendar, chats, code tools and devices, and does tasks for you: it replies to email, schedules meetings, books flights, pays with your approval and runs your coding agents. It also remembers your preferences."
- Boilerplate (press): "Vixi AI makes Vixi, a personal AI agent. Vixi connects to Gmail, Google Calendar, Slack, GitHub, WhatsApp, Telegram, Signal and your computer, and does tasks in them for you. It drafts and sends email, schedules meetings, books flights and pays with your approval on your phone. For coding, it runs your own Claude Code or Codex: it writes the prompt, reviews the work and sends you the pull request. Vixi remembers your preferences, and you can see, edit and delete every memory. It's free during the public beta, on the web and Android."

## Logo
Full construction, clear space, minimum sizes and don'ts: `docs/brand/LOGO.md` (sheet: `docs/brand/logo-sheet.png`). Rebuilt 2026-10-17 from Arad's reference sheet (FELI + X) and the ChatGPT master; black + red (Arad).
- **Wordmark:** "VIXI" in heavy, wide, flat geometric capitals drawn in the same construction as the reference's F E L I: cap height 408 units, stems and bars 104, counters 48, letter gaps 64, sharp corners. Heavy V with parallel diagonals, plain I stems before and after the symbol. The X is the **Vixi AI symbol**: four rounded black squares around a red eight-point star. Files: `apps/website/public/brand/tavix-wordmark-color.svg` (primary) + `-color-dark`, one-color `-ink` (black) / `-white` / `-red` and `tavix-wordmark.svg` (currentColor). In code: `TavixLogo` (`components/brand/logo.tsx`, `size` = height in px; header 20 px desktop, 18 px mobile).
- **Symbol = the brand icon:** the X symbol alone, with no text, wherever the brand appears without the wordmark: favicon, app icons, manifest, apple-touch icon, social profile pictures (`press/social/tavix-avatar-1024*.png`), the web-app sidebar. Files `tavix-mark-color.svg` (black + red), `-color-dark` (white + red), `-ink`, `-white`, `-red`; in code `TavixMark`. The wordmark stays in the site header.
- **Colors: black #0B0B10 (the site ink) and red #EF4036.** On light: black letters and squares, red star. On dark: white letters and squares, red star. One-color black, white or red only where color isn't possible. The star is never another color; no gradients, no spectrum. Never add Vixi's face to the logo. Don't set "Vixi AI" in a font in place of the wordmark.
- Clear space = half the cap height on every side. Min size: wordmark 14 px tall, symbol 16 px. The browser tab icon (favicon.ico 16/32/48 and /icon.svg) is the bare mark on a transparent background: dark squares and the red star (2026-10-19, Arad); the app icons stay the black rounded square.
- App icon: `tavix-app-icon.svg`, white squares and red star at 40% on a black rounded square. PNGs: `public/icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`, `favicon.ico`.

## Mascot (Vixi)
- **Style source (flower variant, 2026-10-19, from Arad's reference image): `docs/brand/tools/refs/vixi-flower-poses.png`.** A bright red (#F0402F) scalloped flower-shaped body with eight round lobes, flat matte vector look, two round white eyes with small black pupils, a small black curved smile, thin red arms and legs, black rounded-square hands and feet. Understated poses; props keep their colours. Pure white background, no floor shadow when generating stills. The soft white pyramid ("v5") and the original sticker look are retired in this branch. No text inside illustrations.
- Assets: `apps/website/public/brand/mascot/<pose>.webp` (768², transparent) and press PNGs in `public/brand/press/mascot/vixi-<pose>.png`.
- Poses available: wave, hello2, code, calendar, mail, chat, travel, pay, devices, memory, sleep, celebrate, branch, shop, voice, idea, shield, read, build, music, morning, heart, peek, point, approve.
- **Never crop Vixi into a circle or avatar** (Arad: "very creepy"). Chat panels have NO Vixi avatar or name beside messages. When the mascot appears, it's the whole uncropped prism body.
- Use: one mascot per section at most. It sits next to content (a guide), never covers UI. A gentle float (3–4 px, 6 s) is the only idle motion. Don't stretch it, recolor it, add outlines or put text on it.
- Generator: `docs/brand/tools/gen_image.py` (Gemini fallback, white bg) → `docs/brand/tools/cutout.py` (transparent). Prefer ChatGPT for new media when downloads work.

## Color
Light is the default theme; dark is fully supported (tokens in `apps/website/app/globals.css`).

| Token | Light | Dark | Use |
|---|---|---|---|
| ink | #0B0B10 | #F5F5F7 | text, primary button bg (light) |
| paper | #FFFFFF | #000000 | page background |
| mist | #F5F5F7 | #0F0F13 | alternating sections, cards |
| cloud | #FBFBFD | #16161C | raised surfaces |
| line | #E6E6EB | #26262E | hairlines |
| muted | #6E6E73 | #A1A1AA | secondary text |
| iris (accent) | #5B4FF5 | #9D90FF | links, focus, small highlights |

**Prism spectrum** (the signature, used sparingly as light, never as a fill for big areas): violet #8B7CFF → sky #5EC8FF → mint #5FE3B0 → peach #FFB38A. Use cases: a 1–2 px gradient hairline, focus/progress bars, the "thinking" shimmer. Never on text (Arad, round 3: gradient text looks cheap): headline words are solid ink, or white on dark. One exception (Arad, 2026-10-17): the word "Vixi" in the home hero headline is extra-bold (800) in a slow aurora of the spectrum (`.aurora-text`; deeper stops on light), nowhere else. The halo behind the mascot is one soft iris tint, not the spectrum.
Semantic: success #1DB46F, warn #F5A524, danger #E5484D.

## Type
- Display: **Inter Tight** 600 (headlines), tracking -0.03em to -0.045em, line-height 1.02–1.1.
- Text/UI: **Inter** 400/500, 16–19 px body on marketing pages, line-height 1.5.
- Mono: `ui-monospace, SF Mono, Menlo`.
- Scale (desktop): hero 80–96 px, H2 48–64 px, H3 24–28 px, lead 21–24 px. Mobile hero ≈ 44–52 px.

## Layout + components
- Max width 1200 px content, 980 px for text-led sections; 16 px phone gutters; sections 120–160 px vertical on desktop.
- Big rounded media cards (radius 28–36 px), soft shadows only on floating UI, hairline borders elsewhere.
- Buttons: pill (fully rounded). Primary = ink bg + white text (light) / white bg + black text (dark). Secondary = mist bg. Text links with a chevron "›" for "Learn more".
- Header: translucent blur, 56 px, Vixi AI wordmark left, nav center/right, "Get Vixi" primary pill.
- Product UI mocks use the real app's look (chat bubbles, tool step pills, approval sheet) restyled with these tokens.

## Motion
Subtle and purposeful (Apple). Scroll reveal = 12–16 px rise + fade, 600 ms, ease `cubic-bezier(.2,.8,.2,1)`, staggered 60 ms. Demos autoplay only when in view and pause when hidden. One "wow" per page max (e.g. the hero app-orbit converging into Vixi). Everything respects `prefers-reduced-motion` (show the final state, no movement).

## Copy facts (truthful; don't promise what isn't live)
Live in beta: web app; Android APK; chat + voice; Google (Gmail, Calendar, Drive), Slack, GitHub, Spotify, Telegram, WhatsApp (linked device), Signal, Microsoft (setup pending), Duffel (flights), Claude Code + Codex (bring your own subscription), saved site logins (vault), payment methods + signed mandates with spend caps, computers via the node (files, terminal, real browser), approvals with manual/smart/auto modes, memory, schedules.
Coming: iPhone app (TestFlight), macOS/Windows installers, more booking (hotels, restaurants, rides), shopping checkout, bill pay, home devices, more apps (Notion, Linear, Outlook…). Label these "Coming soon" honestly.

## URL map (all must exist and link correctly)
`/` · `/use-cases` · `/use-cases/{coding,email,calendar,slack,travel,payments,github,memory,devices,shopping}` · `/integrations` · `/security` · `/trust` (Vixi AI for Work trust center) · `/about` · `/brand` · `/pricing` · `/downloads` · `/docs` · `/help` (→ /docs) · `/privacy` · `/terms` · `/status` · `/signin` · `/signup` · `/app/*` (web app) · `/sitemap.xml` · `/robots.txt`
