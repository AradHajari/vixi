/**
 * Vixi, the mascot: the whole uncropped figure (never in a circle), at most one per section, beside content.
 * Images: public/brand/mascot/<pose>.webp (768², transparent), synced from vixi/brand/mascot.
 */
export const POSES = [
  "approve", "branch", "build", "calendar", "celebrate", "chat", "code", "devices", "heart", "hello2", "idea", "mail",
  "memory", "morning", "music", "pay", "peek", "point", "read", "shield", "shop", "sleep", "travel", "voice", "wave",
] as const;
export type Pose = (typeof POSES)[number];

export function Mascot({
  pose, size = 160, alt = "", float = false, priority = false, className,
}: { pose: Pose; size?: number; alt?: string; float?: boolean; priority?: boolean; className?: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- static export: a plain sized <img> is the lightest option
    <img
      src={`/brand/mascot/${pose}.webp`}
      width={size}
      height={size}
      alt={alt}
      loading={priority ? "eager" : "lazy"}
      decoding="async"
      fetchPriority={priority ? "high" : undefined}
      draggable={false}
      className={[float ? "float" : "", "select-none", className].filter(Boolean).join(" ")}
    />
  );
}

/** The soft iris halo the mascot sits on. */
export function PrismGlow({ size = 420, blur = 64, className, style }: { size?: number; blur?: number; className?: string; style?: React.CSSProperties }) {
  return (
    <div
      aria-hidden
      className={["prism-glow absolute", className].filter(Boolean).join(" ")}
      style={{ width: size, height: size, ["--glow-blur" as string]: `${blur}px`, ...style }}
    />
  );
}
