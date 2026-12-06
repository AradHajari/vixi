# Vixi AI / Vixi launch media

All assets: one campaign look (soft daylight, warm neutrals, prism spectrum only as small accents, the same Vixi).
Sources: stills by ChatGPT image generation (mascot refs: `docs/brand/tools/refs/`), motion by Veo 3.1 (image-to-video from those stills), social kit rendered from HTML with Playwright (Inter Tight / Inter). Paths are relative to `apps/website/public/brand/`.

## Mascot video (1080×1080, white background, silent, seamless loops)

| Asset | Path | Size | Use |
|---|---|---|---|
| Wave loop (H.264) | `video/vixi-wave.mp4` | 6.0 s, 360 KB | Hero mascot loop (Safari/iOS fallback) |
| Wave loop (VP9) | `video/vixi-wave.webm` | 6.0 s, 440 KB | Hero mascot loop (first `<source>`) |
| Wave loop, transparent (VP9 alpha) | `video/vixi-wave-alpha.webm` | 6.0 s, 776 KB | Hero on non-white / dark backgrounds (Chrome, Firefox; use the MP4 on Safari) |
| Wave poster | `video/vixi-wave-poster.webp` | 1080², 24 KB | `poster=` and reduced-motion still |
| Celebrate loop | `video/vixi-celebrate.mp4` / `.webm` | 6.0 s, 452 / 576 KB | Success states, "it did the work" moments |
| Celebrate poster | `video/vixi-celebrate-poster.webp` | 1080², 20 KB | Poster / reduced motion |
| Sleep → wake loop | `video/vixi-sleep-wake.mp4` / `.webm` | 4.4 s, 320 / 344 KB | "Hey Vixi" / wake-word, onboarding |
| Sleep → wake poster | `video/vixi-sleep-wake-poster.webp` | 1080², 32 KB | Poster / reduced motion (asleep frame) |

Embed: `<video autoplay muted loop playsinline poster="…-poster.webp"><source src="….webm" type="video/webm"><source src="….mp4" type="video/mp4"></video>`, autoplay only when in view, show the poster under `prefers-reduced-motion`.

## "While you…" lifestyle photos (4:5, no text or logos, calm top third for a UI card)

| Asset | Path | Size | Use |
|---|---|---|---|
| Cooking dinner with family | `photos/while-cooking.webp` | 1200×1500, 84 KB | "…while you cook dinner" |
| Morning run in a city park | `photos/while-run.webp` | 1200×1500, 80 KB | "…while you run" |
| Café laptop | `photos/while-cafe.webp` | 1200×1500, 76 KB | "…while you work" |
| Airport gate | `photos/while-airport.webp` | 1200×1500, 68 KB | "…while you travel" |
| Doing a kid's hair before school | `photos/while-school.webp` | 1200×1500, 104 KB | "…while you get the kids ready" |
| Studio desk | `photos/while-studio.webp` | 1200×1500, 100 KB | "…while you create" |
| Café motion clip | `photos/while-cafe.mp4` (+ `while-cafe-poster.webp`) | 1080×1350, 4.5 s, 1.3 MB, muted | Animated card for the café slide |
| Airport motion clip | `photos/while-airport.mp4` (+ `while-airport-poster.webp`) | 1080×1350, 4.5 s, 840 KB, muted | Animated card for the airport slide |

The motion clips are framed slightly tighter than the stills (Veo renders 9:16, cropped to 4:5), so use each clip's own poster rather than the still. They play once or loop with a crossfade; they are not seamless loops.

## Feature illustrations (transparent, 1200×900)

| Asset | Path | Size | Use |
|---|---|---|---|
| Everything together | `illustrations/everything-together.webp` | 52 KB | Positioning 1: phone, laptop, browser linked to Vixi |
| You stay in control | `illustrations/you-stay-in-control.webp` | 56 KB | Security / approvals section |
| Gets to know you | `illustrations/gets-to-know-you.webp` | 68 KB | Memory section |
| Ships code | `illustrations/ships-code.webp` | 60 KB | Coding use case (laptop + PR card) |

## Social / campaign kit ("Meet Vixi." + Vixi AI lockup)

| Asset | Path | Size | Use |
|---|---|---|---|
| Square, light | `press/social/meet-vixi-1080x1080.png` | 204 KB | Instagram / LinkedIn / X post |
| Square, dark | `press/social/meet-vixi-1080x1080-dark.png` | 144 KB | Same, dark feeds |
| Story, light | `press/social/meet-vixi-1080x1920.png` | 253 KB | Stories / Reels / TikTok cover |
| Story, dark | `press/social/meet-vixi-1080x1920-dark.png` | 174 KB | Same, dark |
| X header | `press/social/x-header-1500x500.png` | 106 KB | X / Twitter profile header (content kept clear of the avatar area) |
| LinkedIn banner | `press/social/linkedin-banner-1584x396.png` | 74 KB | LinkedIn company banner (content kept clear of the logo area) |

## Mascot stills (regenerated with ChatGPT, same names)

`mascot/<pose>.webp` (768², transparent) and `press/mascot/vixi-<pose>.png` (1024², transparent) for all 25 poses: wave, hello2, code, calendar, mail, chat, travel, pay, devices, memory, sleep, celebrate, branch, shop, voice, idea, shield, read, build, music, morning, heart, peek, point, approve.

## Demo films, sizzle and App Store screenshots (rendered from the live demo components)

Rendered by `apps/website/scripts/capture-campaign.mjs` from `components/demos/**`, frame by frame (each frame seeks the scripted demo to t = n/30 s and pins every CSS animation to that time), so motion is perfectly smooth at 30 fps. H.264 High, yuv420p (BT.709, TV range), 30 fps, no audio, `+faststart`. Each film starts on the empty first frame (blank composer) and ends on the finished state held ~1.5 s. Every `.mp4` has a same-name `.webp` poster (the finished state). Light theme unless marked dark.

| Asset | Path | Size | Use |
|---|---|---|---|
| Demo films, window (16:9) | `press/video/demo-<id>-16x9.mp4` | 1920×1080, 12–16 s, 0.4–1.2 MB | Product window centered on mist with a small Vixi AI lockup bottom-left. Web, YouTube, LinkedIn, press |
| Demo films, phone (9:16) | `press/video/demo-<id>-9x16.mp4` | 1080×1920, 12–16 s, 0.5–1 MB | Headline above the chat in a phone frame (App Store preview / Reels / Stories / TikTok) |
| Demo films, dark | `press/video/demo-code-16x9-dark.mp4`, `demo-payments-16x9-dark.mp4` | 1920×1080 | Dark pages and feeds |
| Hero sizzle (16:9) | `press/video/auxi-sizzle-16x9.mp4` | 1920×1080, 28.2 s, 3.7 MB | "Meet Vixi." → travel, email, calendar, code, payments, memory → "Say it once. Vixi handles the rest." + lockup; 0.5 s dissolves |
| Hero sizzle (9:16) | `press/video/auxi-sizzle-9x16.mp4` | 1080×1920, 28.2 s, 3.3 MB | Same cut on the phone films |

`<id>`: code, email, calendar, slack, travel, payments, memory, devices, github, ideas, shopping (shopping is "Coming soon": the window film shows the badge; label it so wherever it's used).

App Store screenshots (PNG, rendered at 3× from `PhoneScreens`): `press/app-store/screen-<n>-<id>-1290x2796.png` (6.7") and `…-1242x2688.png` (6.5") for 1 say-it-once, 2 approve, 3 book, 4 connect, 5 ideas, 6 code.

Re-render: start the site with the temporary capture route (`app/(capture)/capture/[id]`, see the script header; it is not committed), then `node scripts/capture-campaign.mjs [films|sizzle|screens|deliver|all] [--ids=…]`.

## Home gallery stills ("Everyday tasks", 4:5, no text or logos, calm upper third for the HTML chat overlay)

ChatGPT image generation, one fresh chat per image, one shared art direction (35 mm look, soft daylight, warm neutrals, a faint brand-pastel tint per card). The two-bubble chat on each card is HTML (`components/landing/while-you.tsx`), not part of the image. On dark, the cards get a slight dim and a soft lit edge (`.lp-still` in `landing.css`).

| Asset | Path | Size | Use |
|---|---|---|---|
| Laptop with an inbox on a sunlit desk (lavender) | `gallery/inbox.webp` | 960×1200, 37 KB | Inbox card |
| Phone with a calendar week, café table (sky) | `gallery/calendar.webp` | 960×1200, 45 KB | Calendar card |
| Airplane window seat, boarding pass (mint) | `gallery/travel.webp` | 960×1200, 73 KB | Travel card |
| Team chat on a studio monitor (peach) | `gallery/slack.webp` | 960×1200, 46 KB | Slack card |
| Phone over a card terminal (rose) | `gallery/payments.webp` | 960×1200, 41 KB | Payments card |
| Code on a laptop under a warm lamp, evening (aqua) | `gallery/code.webp` | 960×1200, 49 KB | Code card |

The previous live phone-thread gallery is kept, unused, in `components/landing/while-you-live.tsx` (scenarios in `LIVE_GALLERY_SCENARIOS`, `components/demos/usage.ts`).

## Vixi AI for Work product clips (`/teams`, recorded from the real app)

Recorded from the real Vixi AI for Work web app (`/app/work/*`) against the mock API's "Acme Robotics" org, scripted with Playwright (1440×900 viewport, CDP screencast frames with their real timestamps, a drawn cursor, human-paced moves and typing, dead time trimmed): `apps/website/scripts/record-work-runs.ts` in the app repo. Resampled to 30 fps, 1280×800 (16:10), no audio; MP4 is H.264 High with `+faststart`, WebM is VP9. Each clip starts on its first action and ends on the finished state held ~1.4 s; the poster (`-poster.webp`) is that finished state. Every clip also has a dark-theme twin (`-dark`), which `<ProductRun dark>` picks from the page's `data-theme`. Paths are under `video/work/`.

| Clip | Files | Length | MP4 / WebM / poster | Shows | Used in |
|---|---|---|---|---|---|
| Ask the company | `work-ask[-dark].{webm,mp4}` | 18.3 s | 526 / 438 / 49 KB | Types a question, cited answer, hovers the sources, asks about the FY27 budget, restricted hint, Request access | `#ask` |
| Teammate | `work-teammate[-dark].*` | 18.7 s | 1289 / 890 / 46 KB | Opens Penny, Tasks, Scorecard, then Approvals: approves Ivy's flagged form submission with a note | `#teammates` |
| Workflow | `work-workflow[-dark].*` | 19.6 s | 1111 / 557 / 34 KB | Describes a workflow in a sentence, graph, save, cost estimate, dry run | `#workflows` |
| Ivy + audit evidence | `work-ivy[-dark].*` | 17.6 s | 1351 / 763 / 25 KB | Opens Ivy (security questionnaire teammate) and her tasks, then the audit log drawer with the portal screenshot | `#audit` |
| Exposure report fix | `work-exposure[-dark].*` | 9.6 s | 846 / 500 / 38 KB | Top risks, one-click fix of the critical share, the counts update | `#exposure` |

Dark twins are within ±1 s and ±8 % of the light sizes. Re-record: see the header of `record-work-runs.ts` (build + serve the app against the mock on spare ports, run the script, encode with the ffmpeg lines there).
