#!/usr/bin/env node
/**
 * Generates all Vixi AI brand icons, favicons, splash art, and vector assets
 * across Desktop, Web, Mobile, Mobile-Nitro, Marketing, and Docs from the
 * canonical Vixi AI geometric mark (vixi/brand/logo/).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import sharp from "sharp";
import { BRAND_ASSET_PATHS, resolveWebIconOverrides } from "./lib/brand-assets.ts";
import { encodePngIco, WINDOWS_ICON_SIZES } from "./lib/icon-export.ts";

const ROOT = path.resolve(import.meta.dirname, "..");

const SQUARES_PATH =
  "M30 0H94A30 30 0 0 1 124 30V94A30 30 0 0 1 94 124H30A30 30 0 0 1 0 94V30A30 30 0 0 1 30 0Z" +
  "M322 0H386A30 30 0 0 1 416 30V94A30 30 0 0 1 386 124H322A30 30 0 0 1 292 94V30A30 30 0 0 1 322 0Z" +
  "M30 292H94A30 30 0 0 1 124 322V386A30 30 0 0 1 94 416H30A30 30 0 0 1 0 386V322A30 30 0 0 1 30 292Z" +
  "M322 292H386A30 30 0 0 1 416 322V386A30 30 0 0 1 386 416H322A30 30 0 0 1 292 386V322A30 30 0 0 1 322 292Z";

const STAR_PATH =
  "M145 21L197.58 177.06A11 11 0 0 0 218.42 177.06L271 21L271 94A51 51 0 0 0 322 145L395 145" +
  "L238.94 197.58A11 11 0 0 0 238.94 218.42L395 271L322 271A51 51 0 0 0 271 322L271 395" +
  "L218.42 238.94A11 11 0 0 0 197.58 238.94L145 395L145 322A51 51 0 0 0 94 271L21 271" +
  "L177.06 218.42A11 11 0 0 0 177.06 197.58L21 145L94 145A51 51 0 0 0 145 94L145 21Z";

const LETTERS_PATH =
  "M0 4L116 4L252 326.6L388 4L504 4L332 412L172 412Z" +
  "M568 4L672 4L672 412L568 412Z" +
  "M1216 4L1320 4L1320 412L1216 412Z";

type Variant = "prod" | "dev" | "nightly";

function buildIconSvg(variant: Variant, options: { rounded: boolean; macInset?: boolean }): string {
  const { rounded, macInset = false } = options;

  let bgDefs = "";
  let bgLayer = "";
  if (variant === "prod") {
    bgLayer = `<rect width="1024" height="1024" rx="${rounded ? 230 : 0}" fill="#0B0B10"/>`;
  } else if (variant === "dev") {
    bgDefs = `<defs>
      <linearGradient id="devBg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#5B4FF5"/>
        <stop offset="100%" stop-color="#372DB8"/>
      </linearGradient>
      <pattern id="grid" width="64" height="64" patternUnits="userSpaceOnUse">
        <path d="M 64 0 L 0 0 0 64" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="2"/>
      </pattern>
      <clipPath id="clip"><rect width="1024" height="1024" rx="${rounded ? 230 : 0}"/></clipPath>
    </defs>`;
    bgLayer = `<g clip-path="url(#clip)">
      <rect width="1024" height="1024" fill="url(#devBg)"/>
      <rect width="1024" height="1024" fill="url(#grid)"/>
    </g>`;
  } else {
    bgDefs = `<defs>
      <radialGradient id="nightBg" cx="30%" cy="22%" r="85%">
        <stop offset="0%" stop-color="#2A205C"/>
        <stop offset="55%" stop-color="#130E2E"/>
        <stop offset="100%" stop-color="#070612"/>
      </radialGradient>
      <clipPath id="clip"><rect width="1024" height="1024" rx="${rounded ? 230 : 0}"/></clipPath>
    </defs>`;
    bgLayer = `<g clip-path="url(#clip)">
      <rect width="1024" height="1024" fill="url(#nightBg)"/>
      <circle cx="810" cy="210" r="180" fill="#8B7CFF" opacity="0.16"/>
      <circle cx="220" cy="820" r="220" fill="#5EC8FF" opacity="0.10"/>
    </g>`;
  }

  const inner = `${bgLayer}
    <g transform="translate(262 262) scale(1.2019)">
      <path fill="#FFFFFF" d="${SQUARES_PATH}"/>
      <path fill="#EF4036" d="${STAR_PATH}"/>
    </g>`;

  if (macInset) {
    // Classic macOS 1024x1024 canvas with 824x824 body inset 100px on every side + subtle shadow.
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
      ${bgDefs}
      <defs>
        <filter id="macShadow" x="-15%" y="-15%" width="130%" height="135%">
          <feDropShadow dx="0" dy="18" stdDeviation="20" flood-color="#000000" flood-opacity="0.32"/>
        </filter>
      </defs>
      <g filter="url(#macShadow)" transform="translate(100 100) scale(0.8046875)">
        ${inner}
      </g>
    </svg>`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
    ${bgDefs}
    ${inner}
  </svg>`;
}

function buildBareMarkSvg(squaresColor: string, starColor = "#EF4036", padding = 24): string {
  const total = 416 + padding * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" role="img" aria-label="Vixi AI">
    <g transform="translate(${padding} ${padding})">
      <path fill="${squaresColor}" d="${SQUARES_PATH}"/>
      <path fill="${starColor}" d="${STAR_PATH}"/>
    </g>
  </svg>`;
}

function buildWordmarkSvg(inkColor = "currentColor", starColor = "#EF4036"): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1320 416" role="img" aria-label="Vixi AI">
    <path fill="${inkColor}" d="${LETTERS_PATH}"/>
    <g transform="translate(736 0)">
      <path fill="${inkColor}" d="${SQUARES_PATH}"/>
      <path fill="${starColor}" d="${STAR_PATH}"/>
    </g>
  </svg>`;
}

function buildSocialCardSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630">
    <defs>
      <linearGradient id="prism" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#8B7CFF"/>
        <stop offset="35%" stop-color="#5EC8FF"/>
        <stop offset="70%" stop-color="#5FE3B0"/>
        <stop offset="100%" stop-color="#FFB38A"/>
      </linearGradient>
      <radialGradient id="halo" cx="50%" cy="42%" r="55%">
        <stop offset="0%" stop-color="#5B4FF5" stop-opacity="0.22"/>
        <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect width="1200" height="630" fill="#0B0B10"/>
    <rect width="1200" height="630" fill="url(#halo)"/>
    <rect x="0" y="0" width="1200" height="4" fill="url(#prism)"/>
    <g transform="translate(402 175) scale(0.3)">
      <path fill="#FFFFFF" d="${LETTERS_PATH}"/>
      <g transform="translate(736 0)">
        <path fill="#FFFFFF" d="${SQUARES_PATH}"/>
        <path fill="#EF4036" d="${STAR_PATH}"/>
      </g>
    </g>
    <text x="600" y="370" text-anchor="middle" fill="#F5F5F7" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif" font-size="36" font-weight="600" letter-spacing="-0.02em">
      One workspace for all your AI agents.
    </text>
    <text x="600" y="422" text-anchor="middle" fill="#A1A1AA" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif" font-size="22" font-weight="400">
      Claude Code · Codex · Antigravity · OpenCode · Vixi Hermes — shared memory, computer use &amp; devices
    </text>
    <text x="600" y="545" text-anchor="middle" fill="#9D90FF" font-family="ui-monospace, SF Mono, Menlo, monospace" font-size="20">
      tavix.dev · Open Source (MIT)
    </text>
  </svg>`;
}

function buildSplashSvg(theme: "light" | "dark"): string {
  const bg = theme === "light" ? "#FFFFFF" : "#000000";
  const ink = theme === "light" ? "#0B0B10" : "#FFFFFF";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
    <rect width="1024" height="1024" fill="${bg}"/>
    <g transform="translate(362 362) scale(0.72115)">
      <path fill="${ink}" d="${SQUARES_PATH}"/>
      <path fill="#EF4036" d="${STAR_PATH}"/>
    </g>
  </svg>`;
}

async function renderPng(svg: string, size: number): Promise<Buffer> {
  return sharp(Buffer.from(svg), { density: 300 }).resize(size, size).png().toBuffer();
}

function writeFile(relPath: string, data: Buffer | string): void {
  const abs = path.join(ROOT, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, data);
}

async function exportVariant(
  variant: Variant,
  targets: {
    ios: string;
    macos: string;
    universal: string;
    appleTouch: string;
    web192: string;
    web512: string;
    fav16: string;
    fav32: string;
    favIco: string;
    winIco: string;
    iconComposerTextSvg: string;
  },
): Promise<void> {
  const squareSvg = buildIconSvg(variant, { rounded: false });
  const roundedSvg = buildIconSvg(variant, { rounded: true });
  const macSvg = buildIconSvg(variant, { rounded: true, macInset: true });
  // Per Vixi BRAND.md: favicons use the crisp bare Vixi mark on transparent bg (prod) or rounded variant icon (dev/nightly)
  const faviconSvg = variant === "prod" ? buildBareMarkSvg("#0B0B10", "#EF4036", 12) : roundedSvg;

  writeFile(targets.ios, await renderPng(squareSvg, 1024));
  writeFile(targets.macos, await renderPng(macSvg, 1024));
  writeFile(targets.universal, await renderPng(roundedSvg, 1024));
  writeFile(targets.appleTouch, await renderPng(roundedSvg, 180));
  writeFile(targets.web192, await renderPng(roundedSvg, 192));
  writeFile(targets.web512, await renderPng(roundedSvg, 512));

  const f16 = await renderPng(faviconSvg, 16);
  const f32 = await renderPng(faviconSvg, 32);
  const f48 = await renderPng(faviconSvg, 48);
  writeFile(targets.fav16, f16);
  writeFile(targets.fav32, f32);
  writeFile(
    targets.favIco,
    encodePngIco([
      { size: 16, contents: f16 },
      { size: 32, contents: f32 },
      { size: 48, contents: f48 },
    ]),
  );

  const winImages = await Promise.all(
    WINDOWS_ICON_SIZES.map(async (size) => ({
      size,
      contents: await renderPng(roundedSvg, size),
    })),
  );
  writeFile(targets.winIco, encodePngIco(winImages));

  // Replace Icon Composer text.svg with Vixi mark in 128x128 viewBox
  const icTextSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
    <g transform="translate(26 26) scale(0.1827)">
      <path fill="#FFFFFF" d="${SQUARES_PATH}"/>
      <path fill="#EF4036" d="${STAR_PATH}"/>
    </g>
  </svg>\n`;
  writeFile(targets.iconComposerTextSvg, icTextSvg);
}

async function main(): Promise<void> {
  // 1. Export prod, dev, nightly icon sets under assets/
  await exportVariant("prod", {
    ios: BRAND_ASSET_PATHS.productionIosIconPng,
    macos: BRAND_ASSET_PATHS.productionMacIconPng,
    universal: BRAND_ASSET_PATHS.productionLinuxIconPng,
    appleTouch: BRAND_ASSET_PATHS.productionWebAppleTouchIconPng,
    web192: BRAND_ASSET_PATHS.productionWebIcon192Png,
    web512: BRAND_ASSET_PATHS.productionWebIcon512Png,
    fav16: BRAND_ASSET_PATHS.productionWebFavicon16Png,
    fav32: BRAND_ASSET_PATHS.productionWebFavicon32Png,
    favIco: BRAND_ASSET_PATHS.productionWebFaviconIco,
    winIco: BRAND_ASSET_PATHS.productionWindowsIconIco,
    iconComposerTextSvg: "assets/prod/app-icon.icon/Assets/text.svg",
  });

  await exportVariant("dev", {
    ios: BRAND_ASSET_PATHS.developmentIosIconPng,
    macos: BRAND_ASSET_PATHS.developmentDesktopIconPng,
    universal: BRAND_ASSET_PATHS.developmentUniversalIconPng,
    appleTouch: BRAND_ASSET_PATHS.developmentWebAppleTouchIconPng,
    web192: BRAND_ASSET_PATHS.developmentWebIcon192Png,
    web512: BRAND_ASSET_PATHS.developmentWebIcon512Png,
    fav16: BRAND_ASSET_PATHS.developmentWebFavicon16Png,
    fav32: BRAND_ASSET_PATHS.developmentWebFavicon32Png,
    favIco: BRAND_ASSET_PATHS.developmentWebFaviconIco,
    winIco: BRAND_ASSET_PATHS.developmentWindowsIconIco,
    iconComposerTextSvg: "assets/dev/app-icon.icon/Assets/text.svg",
  });

  await exportVariant("nightly", {
    ios: BRAND_ASSET_PATHS.nightlyIosIconPng,
    macos: BRAND_ASSET_PATHS.nightlyMacIconPng,
    universal: BRAND_ASSET_PATHS.nightlyLinuxIconPng,
    appleTouch: BRAND_ASSET_PATHS.nightlyWebAppleTouchIconPng,
    web192: BRAND_ASSET_PATHS.nightlyWebIcon192Png,
    web512: BRAND_ASSET_PATHS.nightlyWebIcon512Png,
    fav16: BRAND_ASSET_PATHS.nightlyWebFavicon16Png,
    fav32: BRAND_ASSET_PATHS.nightlyWebFavicon32Png,
    favIco: BRAND_ASSET_PATHS.nightlyWebFaviconIco,
    winIco: BRAND_ASSET_PATHS.nightlyWindowsIconIco,
    iconComposerTextSvg: "assets/nightly/app-icon.icon/Assets/text.svg",
  });

  // Standalone prod logo.svg
  writeFile("assets/prod/logo.svg", buildIconSvg("prod", { rounded: true }));

  // 2. Sync apps/web/public icons (use prod Vixi icons in public so local dev & prod look sharp)
  for (const override of resolveWebIconOverrides("production", "apps/web/public")) {
    const src = path.join(ROOT, override.sourceRelativePath);
    const dst = path.join(ROOT, override.targetRelativePath);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }

  // 3. Marketing public & src/assets
  for (const file of [
    ["assets/prod/t3-black-web-favicon.ico", "apps/marketing/public/favicon.ico"],
    ["assets/prod/t3-black-web-favicon-16x16.png", "apps/marketing/public/favicon-16x16.png"],
    ["assets/prod/t3-black-web-favicon-32x32.png", "apps/marketing/public/favicon-32x32.png"],
    ["assets/prod/t3-black-web-apple-touch-180.png", "apps/marketing/public/apple-touch-icon.png"],
    ["assets/prod/t3-black-web-favicon.ico", "apps/docs/public/favicon.ico"],
    ["assets/prod/t3-black-web-apple-touch-180.png", "apps/docs/public/apple-touch-icon.png"],
  ] as const) {
    fs.copyFileSync(path.join(ROOT, file[0]), path.join(ROOT, file[1]));
  }

  const prodIconWebp = await sharp(Buffer.from(buildIconSvg("prod", { rounded: true })), {
    density: 300,
  })
    .resize(512, 512)
    .webp({ quality: 92 })
    .toBuffer();
  const nightlyIconWebp = await sharp(Buffer.from(buildIconSvg("nightly", { rounded: true })), {
    density: 300,
  })
    .resize(512, 512)
    .webp({ quality: 92 })
    .toBuffer();
  const socialCardWebp = await sharp(Buffer.from(buildSocialCardSvg()), { density: 150 })
    .resize(1200, 630)
    .webp({ quality: 92 })
    .toBuffer();

  writeFile("apps/marketing/src/assets/icon.webp", prodIconWebp);
  writeFile("apps/marketing/src/assets/icon-nightly.webp", nightlyIconWebp);
  writeFile("apps/marketing/src/assets/social-card.webp", socialCardWebp);

  // Copy Vixi mascot poses for marketing
  const mascotDir = path.join(ROOT, "vixi/brand/mascot");
  if (fs.existsSync(mascotDir)) {
    const outMascotDir = path.join(ROOT, "apps/marketing/public/brand/mascot");
    fs.mkdirSync(outMascotDir, { recursive: true });
    for (const name of fs.readdirSync(mascotDir)) {
      if (name.endsWith(".webp") || name.endsWith(".png")) {
        fs.copyFileSync(path.join(mascotDir, name), path.join(outMascotDir, name));
      }
    }
  }

  // Docs logo.svg (white/red wordmark for dark docs header)
  writeFile("apps/docs/public/logo.svg", buildWordmarkSvg("#FFFFFF", "#EF4036"));

  // 4. Mobile (Expo) assets
  const androidFgSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
    <g transform="translate(312 312) scale(0.9615)">
      <path fill="#FFFFFF" d="${SQUARES_PATH}"/>
      <path fill="#EF4036" d="${STAR_PATH}"/>
    </g>
  </svg>`;
  const androidMonoSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
    <g transform="translate(312 312) scale(0.9615)">
      <path fill="#FFFFFF" d="${SQUARES_PATH}"/>
      <path fill="#FFFFFF" d="${STAR_PATH}"/>
    </g>
  </svg>`;

  writeFile("apps/mobile/assets/android-icon-foreground.png", await renderPng(androidFgSvg, 1024));
  writeFile("apps/mobile/assets/android-icon-mark.png", await renderPng(androidMonoSvg, 1024));
  writeFile("apps/mobile/assets/android-notification-icon.png", await renderPng(androidMonoSvg, 96));
  writeFile("apps/mobile/assets/widget/T3Mark.svg", buildBareMarkSvg("#FFFFFF", "#EF4036", 16));
  writeFile("apps/mobile/assets/splash/welcome-light.png", await renderPng(buildSplashSvg("light"), 1024));
  writeFile("apps/mobile/assets/splash/welcome-dark.png", await renderPng(buildSplashSvg("dark"), 1024));

  const darkMarkPng = await renderPng(buildBareMarkSvg("#FFFFFF", "#EF4036", 24), 512);
  const lightMarkPng = await renderPng(buildBareMarkSvg("#0B0B10", "#EF4036", 24), 512);
  if (fs.existsSync(path.join(ROOT, "apps/mobile/assets/welcome-motion/mark.png"))) {
    writeFile("apps/mobile/assets/welcome-motion/mark.png", darkMarkPng);
  }
  if (fs.existsSync(path.join(ROOT, "apps/mobile/assets/welcome-motion/light/mark.png"))) {
    writeFile("apps/mobile/assets/welcome-motion/light/mark.png", lightMarkPng);
  }

  // 5. Mobile-Nitro native iOS & Android vector/raster marks
  writeFile(
    "apps/mobile-nitro/ios/ReactNitro/AppIcon.icon/Assets/text.svg",
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
      <g transform="translate(26 26) scale(0.1827)">
        <path fill="#FFFFFF" d="${SQUARES_PATH}"/>
        <path fill="#EF4036" d="${STAR_PATH}"/>
      </g>
    </svg>\n`,
  );
  writeFile(
    "apps/mobile-nitro/ios/ReactNitro/Assets.xcassets/T3Wordmark.imageset/wordmark.svg",
    buildWordmarkSvg("#FFFFFF", "#EF4036"),
  );
  writeFile(
    "apps/mobile-nitro/ios/ReactNitroWidgets/Assets.xcassets/T3Mark.imageset/T3Mark.svg",
    buildBareMarkSvg("#FFFFFF", "#EF4036", 16),
  );
  writeFile(
    "apps/mobile-nitro/android/app/src/main/res/drawable-nodpi/ic_launcher_foreground.png",
    await renderPng(androidFgSvg, 432),
  );
  writeFile(
    "apps/mobile-nitro/android/app/src/main/res/drawable/ic_t3_wordmark.xml",
    `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="132dp"
    android:height="42dp"
    android:viewportWidth="1320"
    android:viewportHeight="416">
    <path android:fillColor="#FFFFFFFF" android:pathData="${LETTERS_PATH}"/>
    <group android:translateX="736">
        <path android:fillColor="#FFFFFFFF" android:pathData="${SQUARES_PATH}"/>
        <path android:fillColor="#FFEF4036" android:pathData="${STAR_PATH}"/>
    </group>
</vector>\n`,
  );
  writeFile(
    "apps/mobile-nitro/android/app/src/main/res/drawable/agent_activity_mark.xml",
    `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="416"
    android:viewportHeight="416">
    <path android:fillColor="#FFFFFFFF" android:pathData="${SQUARES_PATH}"/>
    <path android:fillColor="#FFEF4036" android:pathData="${STAR_PATH}"/>
</vector>\n`,
  );

  // 6. Desktop DMG installer backgrounds
  for (const dmgFile of [
    "apps/desktop/resources/dmg/dmg-background-latest.svg",
    "apps/desktop/resources/dmg/dmg-background-nightly.svg",
  ]) {
    const abs = path.join(ROOT, dmgFile);
    if (fs.existsSync(abs)) {
      const updated = fs
        .readFileSync(abs, "utf8")
        .replaceAll("T3 Code", "Vixi");
      fs.writeFileSync(abs, updated);
    }
  }

  console.log("Vixi AI brand assets exported cleanly across all surfaces.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
