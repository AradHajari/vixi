import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import type { Pose } from "@/components/brand/mascot";

/**
 * The shared Open Graph card (1200×630), prerendered at build time: paper background, the Vixi AI wordmark, an
 * optional eyebrow, the title, a subtitle, a mascot pose on the right and a thin prism hairline at the bottom.
 *
 * Per page: app/<route>/opengraph-image.tsx
 *   export const size = OG_SIZE; export const contentType = OG_CONTENT_TYPE; export const alt = "…";
 *   export default function Image() { return ogImage({ title: "…", subtitle: "…", pose: "shield" }); }
 */
export const OG_SIZE = { width: 1200, height: 630 } as const;
export const OG_CONTENT_TYPE = "image/png";

export type OgOptions = { title: string; subtitle?: string; eyebrow?: string; pose?: Pose };

const file = (rel: string) => readFile(join(/* turbopackIgnore: true */ process.cwd(), rel));
const dataUri = async (rel: string, mime: string) => `data:${mime};base64,${(await file(rel)).toString("base64")}`;

export async function ogImage({ title, subtitle, eyebrow, pose = "wave" }: OgOptions) {
  const [w500, w600, wordmark, mascot] = await Promise.all([
    file("assets/fonts/InterTight-500.ttf"),
    file("assets/fonts/InterTight-600.ttf"),
    dataUri("public/brand/logo/vixi-wordmark-color.svg", "image/svg+xml"),
    // satori cannot decode webp: the mascot is converted to PNG by scripts/og-mascots.mjs.
    dataUri(`assets/og-mascot/${pose}.png`, "image/png"),
  ]);
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", background: "#FFFFFF", fontFamily: "Inter Tight", position: "relative" }}>
        <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", padding: "72px 0 72px 80px", width: 780 }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- satori renders plain img */}
          <img src={wordmark} width={190} height={60} alt="" />
          <div style={{ display: "flex", flexDirection: "column" }}>
            {eyebrow && <div style={{ fontSize: 28, fontWeight: 600, color: "#5B4FF5", marginBottom: 18 }}>{eyebrow}</div>}
            <div style={{ fontSize: title.length > 34 ? 64 : 76, fontWeight: 600, lineHeight: 1.04, letterSpacing: "-0.035em", color: "#0B0B10", whiteSpace: "pre-wrap" }}>{title}</div>
            {subtitle && <div style={{ marginTop: 24, fontSize: 30, fontWeight: 500, lineHeight: 1.35, color: "#6E6E73", maxWidth: 660 }}>{subtitle}</div>}
          </div>
          <div style={{ fontSize: 24, fontWeight: 500, color: "#6E6E73" }}>tavix.dev</div>
        </div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", flex: 1 }}>
          <div style={{ position: "absolute", right: 40, top: 135, width: 360, height: 360, borderRadius: 999, background: "radial-gradient(closest-side, #E9E7FD, rgba(255,255,255,0))" }} />
          {/* eslint-disable-next-line @next/next/no-img-element -- satori renders plain img */}
          <img src={mascot} width={340} height={340} alt="" style={{ position: "relative" }} />
        </div>
        <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 6, background: "linear-gradient(90deg, #8B7CFF 0%, #5EC8FF 36%, #5FE3B0 68%, #FFB38A 100%)" }} />
      </div>
    ),
    {
      ...OG_SIZE,
      fonts: [
        { name: "Inter Tight", data: w500, weight: 500, style: "normal" },
        { name: "Inter Tight", data: w600, weight: 600, style: "normal" },
      ],
    },
  );
}
