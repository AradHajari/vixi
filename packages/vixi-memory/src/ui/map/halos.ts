import type { Point } from "./layout.ts";
import { withAlpha } from "./layout.ts";

export interface HaloGroup {
  readonly color: string;
  readonly points: ReadonlyArray<Point>;
}

const MAX_TEXTURE = 1024;
const MIN_REACH = 60;
const MAX_REACH = 220;
const STOPS = 6;

/** How far each member glows: far enough to meet its nearest fellow member, so the union connects. */
const reachOf = (points: ReadonlyArray<Point>, index: number) => {
  const point = points[index]!;
  let nearest = Number.POSITIVE_INFINITY;
  points.forEach((other, i) => {
    if (i !== index) nearest = Math.min(nearest, Math.hypot(other.x - point.x, other.y - point.y));
  });
  if (nearest === Number.POSITIVE_INFINITY) return MIN_REACH;
  return Math.min(MAX_REACH, Math.max(MIN_REACH, nearest * 1.1));
};

/**
 * Cluster halos as a texture in graph space, at most one pixel per unit: a quarter or less of the
 * resolution Micro shows it at, which a soft gradient hides.
 * Drawing thousands of gradients is only paid when a cluster or a position changes; panning and
 * zooming scale the finished texture.
 */
export class HaloTexture {
  readonly #canvas = document.createElement("canvas");
  #left = 0;
  #top = 0;
  #width = 0;
  #height = 0;
  /** How many times the texture was painted. */
  builds = 0;

  rebuild(groups: ReadonlyArray<HaloGroup>) {
    this.builds += 1;
    const glows = groups.flatMap((group) =>
      group.points.map((point, index) => ({
        ...point,
        reach: reachOf(group.points, index),
        color: group.color,
      })),
    );
    this.#width = 0;
    if (glows.length === 0) return;
    this.#left = Math.min(...glows.map((glow) => glow.x - glow.reach));
    this.#top = Math.max(...glows.map((glow) => glow.y + glow.reach));
    const width = Math.max(...glows.map((glow) => glow.x + glow.reach)) - this.#left;
    const height = this.#top - Math.min(...glows.map((glow) => glow.y - glow.reach));
    const scale = Math.min(1, MAX_TEXTURE / Math.max(width, height));
    this.#canvas.width = Math.ceil(width * scale);
    this.#canvas.height = Math.ceil(height * scale);
    const context = this.#canvas.getContext("2d");
    if (!context) return;
    this.#width = width;
    this.#height = height;
    for (const glow of glows) {
      const x = (glow.x - this.#left) * scale;
      const y = (this.#top - glow.y) * scale;
      const radius = glow.reach * scale;
      const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
      for (let i = 0; i <= STOPS; i += 1) {
        gradient.addColorStop(i / STOPS, withAlpha(glow.color, (1 - (i / STOPS) ** 2) ** 2));
      }
      context.fillStyle = gradient;
      context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    }
  }

  /** `toViewport` maps graph space (y up) to CSS pixels (y down). */
  draw(
    context: CanvasRenderingContext2D,
    toViewport: (point: Point) => Point,
    pxPerUnit: number,
    alpha: number,
  ) {
    if (this.#width === 0 || alpha <= 0) return;
    const corner = toViewport({ x: this.#left, y: this.#top });
    context.globalAlpha = alpha;
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(
      this.#canvas,
      corner.x,
      corner.y,
      this.#width * pxPerUnit,
      this.#height * pxPerUnit,
    );
    context.globalAlpha = 1;
  }
}
