/* oxlint-disable */
// Made by scripts/sync-nightbook.mjs from web/src/sky in Nightbook (MIT). Change it there.
const FARTHEST = 0.12;
const FITTED_CLOSEST = 1.25;
const between = (low, value, high) => Math.min(high, Math.max(low, value));
function onScreen(camera, width, height, x, y) {
  return [(x - camera.x) * camera.scale + width / 2, (y - camera.y) * camera.scale + height / 2];
}
function onMap(camera, width, height, x, y) {
  return [(x - width / 2) / camera.scale + camera.x, (y - height / 2) / camera.scale + camera.y];
}
/** Shows all of `bounds` inside `free`, the part of the canvas that nothing covers. */
function fit(bounds, free, width, height, closest = FITTED_CLOSEST) {
  const scale = between(FARTHEST, Math.min(free.w / bounds.w, free.h / bounds.h), closest);
  return {
    scale,
    x: bounds.x + bounds.w / 2 - (free.x + free.w / 2 - width / 2) / scale,
    y: bounds.y + bounds.h / 2 - (free.y + free.h / 2 - height / 2) / scale,
  };
}
/** Zooms while the point under `x`, `y` stays where it is. */
function zoom(camera, factor, width, height, x, y) {
  const scale = between(FARTHEST, camera.scale * factor, 4);
  const [mapX, mapY] = onMap(camera, width, height, x, y);
  return {
    scale,
    x: mapX - (x - width / 2) / scale,
    y: mapY - (y - height / 2) / scale,
  };
}
/** Moves just enough to bring a part of the map into `free`, or its middle when it is larger. */
function reveal(camera, part, free, width, height) {
  const [left, top] = onScreen(camera, width, height, part.x, part.y);
  const shift = (from, size, start, room) =>
    size > room
      ? from + size / 2 - (start + room / 2)
      : from - between(start, from, start + room - size);
  return {
    ...camera,
    x: camera.x + shift(left, part.w * camera.scale, free.x, free.w) / camera.scale,
    y: camera.y + shift(top, part.h * camera.scale, free.y, free.h) / camera.scale,
  };
}
function same(a, b) {
  return (
    Math.abs(a.x - b.x) < 0.5 &&
    Math.abs(a.y - b.y) < 0.5 &&
    Math.abs(a.scale / b.scale - 1) < 0.001
  );
}
function glide(from, to, part) {
  const eased = part < 0.5 ? 4 * part ** 3 : 1 - (2 - 2 * part) ** 3 / 2;
  const mix = (a, b) => a + (b - a) * eased;
  return {
    x: mix(from.x, to.x),
    y: mix(from.y, to.y),
    scale: Math.exp(mix(Math.log(from.scale), Math.log(to.scale))),
  };
}
// ../../../../../../../../private/tmp/nb.FyxG/x2/main/web/src/sky/ink.ts
/** Light in the dark. */
const night = {
  sky: "#080910",
  star: "#f3f0ea",
  core: "#ffffff",
  limb: "#e3e0e2",
  thread: "#c9cbe0",
  threadStrength: 0.26,
  chart: "#aab0d8",
  chartStrength: 0.075,
  dust: 0.5,
  name: "#ebeaf2",
  quiet: "#a3a3b8",
  needs: "#9d90ff",
  halo: 0.5,
  dim: 0.2,
  dimName: 0.5,
};
/** Not the night turned over but a printed chart: blue-black ink on pale paper. */
const paper = {
  sky: "#f4f4f0",
  star: "#171c38",
  core: "#2a3160",
  limb: "#171c38",
  thread: "#2b3260",
  threadStrength: 0.5,
  chart: "#39427a",
  chartStrength: 0.17,
  dust: 0,
  name: "#171c38",
  quiet: "#565b78",
  needs: "#5b4ff5",
  halo: 0.3,
  dim: 0.24,
  dimName: 0.62,
};
// ../../../../../../../../private/tmp/nb.FyxG/x2/main/web/src/sky/labels.ts
const SIDES = ["right", "left", "below", "above"];
const GAP = 6;
const FARTHER = [16, 32, 48];
const CELL_W = 48;
const CELL_H = 16;
function beside({ x, y, r, w, h }, side, farther) {
  const gap = r + GAP + farther;
  if (side === "right")
    return {
      x: x + gap,
      y: y - h / 2,
      w,
      h,
    };
  if (side === "left")
    return {
      x: x - gap - w,
      y: y - h / 2,
      w,
      h,
    };
  return {
    x: x - w / 2,
    y: side === "below" ? y + gap : y - gap - h,
    w,
    h,
  };
}
function overlap(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}
/** Pushes a name back in from the left or right edge. */
function within(area, label) {
  return {
    ...label,
    x: Math.max(area.x, Math.min(area.x + area.w - label.w, label.x)),
  };
}
function inside(a, area) {
  return (
    a.x >= area.x && a.y >= area.y && a.x + a.w <= area.x + area.w && a.y + a.h <= area.y + area.h
  );
}
/** Boxes sorted into cells, so that asking what is in the way stays cheap in a crowd. */
var Crowd = class {
  cells = /* @__PURE__ */ new Map();
  /** Visits the cells a box lies in, until one of them says yes. */
  some(box, see) {
    const [right, bottom] = [
      Math.floor((box.x + box.w) / CELL_W),
      Math.floor((box.y + box.h) / CELL_H),
    ];
    for (let y = Math.floor(box.y / CELL_H); y <= bottom; y++)
      for (let x = Math.floor(box.x / CELL_W); x <= right; x++) if (see(y * 1e4 + x)) return true;
    return false;
  }
  add(box) {
    this.some(box, (cell) => {
      const boxes = this.cells.get(cell);
      if (boxes) boxes.push(box);
      else this.cells.set(cell, [box]);
      return false;
    });
  }
  touches(box) {
    return this.some(
      box,
      (cell) => this.cells.get(cell)?.some((other) => overlap(box, other)) ?? false,
    );
  }
};
/**
 * Writes each name beside its mark without touching another name, a mark or a control. A name keeps the side it had
 * while that side is free, and one that fits nowhere is left out.
 */
function placeLabels(wishes, obstacles, area, before) {
  const large = new Crowd();
  const small = new Crowd();
  for (const obstacle of obstacles)
    if (overlap(obstacle, area)) (obstacle.small ? small : large).add(obstacle);
  const labels = [];
  const find = (wish, farther) => {
    const first = before.get(wish.id);
    const sides = first ? [first, ...SIDES.filter((side) => side !== first)] : SIDES;
    let over;
    for (const side of sides) {
      let label = {
        ...beside(wish, side, farther),
        id: wish.id,
        side,
      };
      if (wish.always && (side === "below" || side === "above")) label = within(area, label);
      if (!inside(label, area) || large.touches(label)) continue;
      if (!small.touches(label)) return label;
      over ??= label;
    }
    return wish.firm || wish.always ? over : void 0;
  };
  for (const wish of wishes) {
    let label = find(wish, 0);
    if (!label && wish.always) {
      for (const farther of FARTHER) label ??= find(wish, farther);
      label ??= within(area, {
        ...beside(wish, "below", 0),
        id: wish.id,
        side: "below",
      });
    }
    if (!label) continue;
    large.add(label);
    labels.push(label);
  }
  return labels;
}
// ../../../../../../../../private/tmp/nb.FyxG/x2/main/web/src/sky/seeded.ts
/** Random numbers that are always the same for the same name. */
function seeded(name) {
  let state = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) state = Math.imul(state ^ name.charCodeAt(i), 16777619);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// ../../../../../../../../private/tmp/nb.FyxG/x2/main/web/src/sky/paint.ts
const TAU = Math.PI * 2;
const NAME_FONT = '"Inter Tight Variable", "Inter Tight", sans-serif';
/** The faint grid of a star chart: rings and hour lines around the middle. */
function paintChart(paint, ink, x, y, scale, reach) {
  paint.strokeStyle = ink.chart;
  paint.lineWidth = 1;
  const rings = Math.ceil(reach / 150);
  for (let ring = 1; ring <= rings; ring++) {
    paint.globalAlpha = ink.chartStrength * (1 - ((ring - 1) / (rings + 1)) * 0.6);
    paint.beginPath();
    paint.arc(x, y, ring * 150 * scale, 0, TAU);
    paint.stroke();
  }
  paint.globalAlpha = ink.chartStrength * 0.6;
  paint.beginPath();
  const edge = rings * 150 * scale;
  for (let tick = 0; tick < 72; tick++) {
    const [cos, sin] = [Math.cos((tick / 72) * TAU), Math.sin((tick / 72) * TAU)];
    paint.moveTo(x + cos * edge, y + sin * edge);
    paint.lineTo(x + cos * (edge + 6), y + sin * (edge + 6));
  }
  for (let hour = 0; hour < 12; hour++) {
    const [cos, sin] = [Math.cos((hour / 12) * TAU), Math.sin((hour / 12) * TAU)];
    paint.moveTo(x + cos * 150 * scale, y + sin * 150 * scale);
    paint.lineTo(x + cos * rings * 150 * scale, y + sin * rings * 150 * scale);
  }
  paint.stroke();
}
/** Dust far behind the map, drawn once and then only moved. */
function makeDust(ink, size, density) {
  const tile = document.createElement("canvas");
  tile.width = tile.height = size * density;
  const paint = tile.getContext("2d");
  paint.scale(density, density);
  paint.fillStyle = ink.star;
  const random = seeded("dust");
  for (let i = 0; i < size / 5; i++) {
    paint.globalAlpha = ink.dust * (0.15 + 0.85 * random() ** 3);
    paint.beginPath();
    paint.arc(random() * size, random() * size, 0.35 + random() * 0.4, 0, TAU);
    paint.fill();
  }
  return tile;
}
function makeHalo(ink) {
  const halo = document.createElement("canvas");
  halo.width = halo.height = 128;
  const paint = halo.getContext("2d");
  const light = paint.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [at, strength] of [
    [0, 1],
    [0.15, 0.78],
    [0.35, 0.4],
    [0.6, 0.13],
    [0.8, 0.03],
    [1, 0],
  ])
    light.addColorStop(at, `color-mix(in srgb, ${ink.needs} ${strength * 100}%, transparent)`);
  paint.fillStyle = light;
  paint.fillRect(0, 0, 128, 128);
  return halo;
}
/** Threads stop short of the marks they join, as on a printed chart. */
function paintThread(paint, from, to) {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const far = Math.hypot(dx, dy);
  const [start, end] = [from.r + 4, far - to.r - 4];
  if (end - start < 2) return;
  paint.moveTo(from.x + (dx / far) * start, from.y + (dy / far) * start);
  paint.lineTo(from.x + (dx / far) * end, from.y + (dy / far) * end);
}
function paintDot(paint, ink, { mark, x, y, r, alpha }) {
  paint.globalAlpha = alpha * mark.bright;
  if (mark.kind === "more") return paintCluster(paint, ink, x, y, r);
  if (mark.kind === "session") {
    paint.fillStyle = ink.sky;
    paint.strokeStyle = ink.star;
    paint.lineWidth = 1.1;
    paint.beginPath();
    paint.arc(x, y, r, 0, TAU);
    paint.fill();
    paint.stroke();
    return;
  }
  paint.fillStyle = mark.kind === "project" ? starlight(paint, ink, x, y, r) : ink.star;
  paint.beginPath();
  paint.arc(x, y, r, 0, TAU);
  paint.fill();
  if (!mark.needs) return;
  paint.globalAlpha = alpha;
  paint.strokeStyle = ink.needs;
  paint.lineWidth = 1.4;
  paint.setLineDash([(r + 4.5) * 0.42, (r + 4.5) * 0.3655]);
  paint.beginPath();
  paint.arc(x, y, r + 4.5, 0, TAU);
  paint.stroke();
  paint.setLineDash([]);
}
/** A little brighter in the middle, as a star is. It stays inside its edge: light around a mark means it needs you. */
function starlight(paint, ink, x, y, r) {
  const light = paint.createRadialGradient(x, y, 0, x, y, r);
  light.addColorStop(0, ink.core);
  light.addColorStop(0.45, ink.star);
  light.addColorStop(1, ink.limb);
  return light;
}
/** The chart sign for an open cluster: a dotted ring with a few stars in it. */
function paintCluster(paint, ink, x, y, r) {
  paint.fillStyle = ink.star;
  paint.beginPath();
  for (let i = 0; i < 14; i++) {
    const angle = (i / 14) * TAU;
    const [atX, atY] = [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
    paint.moveTo(atX + 0.65, atY);
    paint.arc(atX, atY, 0.65, 0, TAU);
  }
  for (const [dx, dy, size] of [
    [-0.3, -0.24, 0.17],
    [0.32, -0.1, 0.13],
    [-0.05, 0.36, 0.15],
  ]) {
    paint.moveTo(x + (dx + size) * r, y + dy * r);
    paint.arc(x + dx * r, y + dy * r, size * r, 0, TAU);
  }
  paint.fill();
}
function paintRing(paint, ink, x, y, r, alpha) {
  paint.globalAlpha = alpha;
  paint.strokeStyle = ink.name;
  paint.lineWidth = 1.25;
  paint.beginPath();
  paint.arc(x, y, r, 0, TAU);
  paint.stroke();
}
function paintLabel(paint, ink, label, text, look) {
  paint.font = look.font;
  paint.lineJoin = "round";
  paint.lineWidth = 4;
  paint.strokeStyle = ink.sky;
  const middle = label.y + label.h / 2 + 0.5;
  paint.strokeText(text, label.x, middle);
  paint.fillStyle = look.strong ? ink.name : ink.quiet;
  paint.fillText(text, label.x, middle);
}
Math.PI * (3 - Math.sqrt(5));
// ../../../../../../../../private/tmp/nb.FyxG/x2/main/web/src/sky/scene.ts
const EMPTY = {
  marks: [],
  bounds: {
    x: -300,
    y: -220,
    w: 600,
    h: 440,
  },
  ring: null,
  places: {},
};
function around(marks, margin = 34) {
  if (!marks.length)
    return {
      x: -200,
      y: -150,
      w: 400,
      h: 300,
    };
  const left = Math.min(...marks.map((mark) => mark.x - mark.size));
  const top = Math.min(...marks.map((mark) => mark.y - mark.size));
  const right = Math.max(...marks.map((mark) => mark.x + mark.size));
  const bottom = Math.max(...marks.map((mark) => mark.y + mark.size));
  return {
    x: left - margin,
    y: top - margin,
    w: right - left + margin * 2,
    h: bottom - top + margin * 2,
  };
}
// ../../../../../../../../private/tmp/nb.FyxG/x2/main/web/src/sky/sky.ts
const GROW = 420;
const LEAVE = 260;
const DIM = 180;
const MOVE = 420;
const NAMES_CLOSE = 1.7;
const MANY = 30;
const LAST_WAIT = 700;
const FAR_AWAY = 0.62;
const TINY = 0.45;
const CLOSE_ENOUGH = 0.85;
/**
 * Draws the map. It lives outside React: a frame is only drawn when something changed, and the camera moves only when
 * the person asks, or to keep everything in view until they have moved it themselves.
 */
var Sky = class {
  canvas;
  paint;
  told;
  ink = night;
  dust = null;
  halo;
  still = false;
  scene = EMPTY;
  stars = /* @__PURE__ */ new Map();
  look = {
    selected: null,
    lit: null,
  };
  pointed = null;
  width = 0;
  height = 0;
  density = 1;
  covered = {
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
  };
  controls = [];
  camera = {
    x: 0,
    y: 0,
    scale: 1,
  };
  flight = null;
  moved = false;
  framed = false;
  frame = 0;
  before = 0;
  widths = /* @__PURE__ */ new Map();
  sides = /* @__PURE__ */ new Map();
  labels = [];
  constructor(canvas, told) {
    this.canvas = canvas;
    this.paint = canvas.getContext("2d");
    this.told = told;
    this.halo = makeHalo(this.ink);
  }
  /** `sky` is the colour the map lies on. */
  setTheme(theme, sky) {
    this.ink = {
      ...(theme === "dark" ? night : paper),
      sky,
    };
    this.halo = makeHalo(this.ink);
    this.dust = null;
    this.draw();
  }
  setStill(still) {
    this.still = still;
  }
  /** Names are measured in the real typeface, so they are measured again when it has loaded. */
  setFontsReady() {
    this.widths.clear();
    this.draw();
  }
  /**
   * Shows other marks. New ones only move the camera when the map is filling up, when a whole other memory came into
   * it, or when they would be out of sight.
   */
  show(scene, filling) {
    const first = this.scene.marks.length === 0;
    this.scene = scene;
    const next = new Set(scene.marks.map((mark) => mark.id));
    for (const star of this.stars.values()) star.stays = next.has(star.mark.id);
    let arrivals = 0;
    for (const mark of scene.marks) {
      const star = this.stars.get(mark.id);
      if (star) star.mark = mark;
      else
        this.stars.set(mark.id, {
          mark,
          grown: 0,
          lit: 1,
          wait: Math.min(LAST_WAIT, arrivals++ * (first ? 9 : 5)),
          stays: true,
        });
    }
    const unseen = arrivals > 0 && !scene.ring && this.outOfSight();
    if (
      !this.moved &&
      !this.framed &&
      (first || unseen || (arrivals && filling) || arrivals > MANY)
    )
      this.fitAll(!first);
    this.draw();
  }
  setLook(look) {
    this.look = look;
    this.draw();
  }
  resize(width, height, density) {
    if (!width || !height) return;
    this.width = width;
    this.height = height;
    if (density !== this.density) this.dust = null;
    this.density = density;
    this.canvas.width = Math.round(width * density);
    this.canvas.height = Math.round(height * density);
    this.settle(false);
    this.render(performance.now());
  }
  setCovered(covered) {
    if (Object.keys(covered).every((k) => covered[k] === this.covered[k])) return;
    const { left, top, bottom } = this.covered;
    const shifted = covered.left !== left || covered.top !== top || covered.bottom !== bottom;
    this.covered = covered;
    if (shifted) this.settle(this.stars.size > 0);
    this.draw();
  }
  /** The buttons over the map, which names stay clear of. */
  setControls(controls) {
    this.controls = controls;
  }
  get free() {
    const { left, right, top, bottom } = this.covered;
    return {
      x: left,
      y: top,
      w: Math.max(80, this.width - left - right),
      h: Math.max(80, this.height - top - bottom),
    };
  }
  fly(to, smooth = true) {
    if (same(this.camera, to)) return;
    if (smooth && !this.still)
      this.flight = {
        from: this.camera,
        to,
        part: 0,
      };
    else {
      this.flight = null;
      this.camera = to;
    }
    this.draw();
  }
  /** After the room for the map changed: everything, or what is open, is in view again. */
  settle(smooth) {
    if (this.moved) return;
    if (!this.framed) this.fitAll(smooth);
    const open = this.stars.get(this.scene.ring?.of ?? "")?.mark.project;
    if (open) this.open(open);
    if (this.look.selected && this.look.selected !== open) this.reveal(this.look.selected);
    if (smooth || !this.flight) return;
    this.camera = this.flight.to;
    this.flight = null;
  }
  fitAll(smooth) {
    const free = {
      ...this.free,
      w: Math.max(80, this.width - this.covered.left),
    };
    this.fly(this.whole(free), smooth);
  }
  /** Everything inside `free`, and lower where the field above would hide a mark. */
  whole(free) {
    const fit$1 = (room) => fit(this.scene.bounds, room, this.width, this.height);
    const camera = fit$1(free);
    const above = this.controls.filter((box) => box.y + box.h < this.height / 2);
    if (
      !this.scene.marks.some((mark) => {
        const [x, y] = onScreen(camera, this.width, this.height, mark.x, mark.y);
        return above.some(
          (box) => x > box.x && y > box.y && x < box.x + box.w && y < box.y + box.h,
        );
      })
    )
      return camera;
    const top = Math.max(free.y, ...above.map((box) => box.y + box.h));
    return fit$1({
      ...free,
      y: top,
      h: free.y + free.h - top,
    });
  }
  fit() {
    this.moved = false;
    this.framed = false;
    this.fly(this.whole(this.free));
  }
  zoom(factor, x, y) {
    const free = this.free;
    const at = [x ?? free.x + free.w / 2, y ?? free.y + free.h / 2];
    this.moved = true;
    const from = this.flight && x === void 0 ? this.flight.to : this.camera;
    this.fly(zoom(from, factor, this.width, this.height, ...at), x === void 0);
  }
  pan(dx, dy) {
    this.moved = true;
    this.flight = null;
    this.camera = {
      ...this.camera,
      x: this.camera.x - dx / this.camera.scale,
      y: this.camera.y - dy / this.camera.scale,
    };
    this.point(null);
    this.draw();
  }
  outOfSight() {
    const camera = this.flight?.to ?? this.camera;
    return this.scene.marks.some((mark) => {
      const [x, y] = onScreen(camera, this.width, this.height, mark.x, mark.y);
      return x < this.covered.left || y < 0 || x > this.width || y > this.height;
    });
  }
  revealPart(part) {
    this.fly(reveal(this.flight?.to ?? this.camera, part, this.free, this.width, this.height));
  }
  /** Brings a mark into view, moving no more than it takes. */
  reveal(id) {
    const mark = this.stars.get(id)?.mark;
    if (mark) this.revealPart(around([mark], 56 / this.camera.scale));
  }
  /**
   * Brings a project into view with everything that came out of it. On a small map its parts are too small to see, so
   * the map comes closer until the project is closed.
   */
  open(project) {
    if (project === null) {
      if (this.framed) this.fit();
      return;
    }
    const parts = this.scene.marks.filter((mark) => mark.project === project);
    if (!parts.length) return;
    const { scale } = this.flight?.to ?? this.camera;
    if (this.moved || (!this.framed && scale >= CLOSE_ENOUGH))
      return this.revealPart(around(parts, 30));
    this.framed = true;
    this.fly(fit(around(parts, 26), this.free, this.width, this.height, 1.1));
  }
  toDot({ mark, grown, lit }) {
    const [x, y] = onScreen(this.camera, this.width, this.height, mark.x, mark.y);
    const size = mark.size * Math.min(1.9, Math.max(0.55, this.camera.scale ** 0.5));
    const back = 1 + 2.4 * (grown - 1) ** 3 + 1.4 * (grown - 1) ** 2;
    const r = Math.max(mark.kind === "session" ? 1.8 : 1.5, size) * Math.max(0, back);
    const alpha = (dimmed) => Math.min(1, grown * 1.6) * (dimmed + (1 - dimmed) * lit);
    return {
      mark,
      x,
      y,
      r,
      alpha: alpha(this.ink.dim),
      nameAlpha: alpha(this.ink.dimName),
    };
  }
  at(x, y) {
    const label = this.labels.find(
      (box) => x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h,
    );
    if (label) return this.stars.get(label.id)?.mark ?? null;
    let best = null;
    let least = 1e400;
    for (const star of this.stars.values()) {
      if (!star.stays) continue;
      const dot = this.toDot(star);
      const far = Math.hypot(dot.x - x, dot.y - y) - dot.r;
      if (far < Math.max(6, 13 - dot.r) && far < least) [best, least] = [star.mark, far];
    }
    return best;
  }
  hover(x, y) {
    this.point(this.at(x, y));
  }
  click(x, y) {
    this.told.pick(this.at(x, y));
  }
  /** The nearest mark in a direction, for the arrow keys. */
  step(dx, dy) {
    const from = this.stars.get(this.pointed ?? this.look.selected ?? "");
    const free = this.free;
    const start = from
      ? this.toDot(from)
      : {
          x: free.x + free.w / 2,
          y: free.y + free.h / 2,
        };
    let best = null;
    let least = 1e400;
    for (const star of this.stars.values()) {
      if (star === from || !star.stays) continue;
      const dot = this.toDot(star);
      const ahead = (dot.x - start.x) * dx + (dot.y - start.y) * dy;
      const aside = Math.abs((dot.x - start.x) * dy) + Math.abs((dot.y - start.y) * dx);
      if (from && (ahead <= 1 || aside > ahead * 1.6)) continue;
      const cost = from ? ahead + aside * 1.5 : Math.hypot(ahead, aside);
      if (cost < least) [best, least] = [star.mark, cost];
    }
    if (!best) return null;
    this.reveal(best.id);
    this.point(best);
    return best;
  }
  get pointedMark() {
    return this.stars.get(this.pointed ?? "")?.mark ?? null;
  }
  point(mark) {
    const id = mark?.id ?? null;
    if (id === this.pointed) return;
    this.pointed = id;
    this.tellPointed();
    this.draw();
  }
  tellPointed() {
    const star = this.stars.get(this.pointed ?? "");
    if (!star) return this.told.point(null);
    const { mark, x, y, r } = this.toDot({
      ...star,
      grown: 1,
    });
    this.told.point({
      mark,
      x,
      y,
      r,
    });
  }
  draw() {
    if (!this.frame && this.width) {
      this.before = performance.now();
      this.frame = requestAnimationFrame((now) => this.render(now));
    }
  }
  /** Moves everything on by the time that passed. Says whether something still moves. */
  advance(passed) {
    let moving = false;
    const towards = (value, goal, time) => {
      const next = this.still
        ? goal
        : value < goal
          ? Math.min(goal, value + passed / time)
          : Math.max(goal, value - passed / time);
      if (next !== goal) moving = true;
      return next;
    };
    for (const [id, star] of this.stars) {
      if (star.wait > 0 && !this.still) {
        star.wait -= passed;
        moving = true;
        continue;
      }
      star.grown = towards(star.grown, star.stays ? 1 : 0, star.stays ? GROW : LEAVE);
      star.lit = towards(star.lit, this.isLit(id) ? 1 : 0, DIM);
      if (!star.stays && star.grown === 0) this.stars.delete(id);
    }
    if (this.flight) {
      this.flight.part = towards(this.flight.part, 1, MOVE);
      this.camera = glide(this.flight.from, this.flight.to, this.flight.part);
      if (this.flight.part === 1) {
        this.flight = null;
        if (this.pointed) this.tellPointed();
      }
    }
    return moving;
  }
  isLit(id) {
    return (
      !this.look.lit || this.look.lit.has(id) || id === this.pointed || id === this.look.selected
    );
  }
  render(now) {
    this.frame = 0;
    const moving = this.advance(Math.min(50, Math.max(0, now - this.before)));
    this.before = now;
    const { paint, ink, camera, width, height } = this;
    paint.setTransform(this.density, 0, 0, this.density, 0, 0);
    paint.globalAlpha = 1;
    paint.clearRect(0, 0, width, height);
    if (ink.dust) this.renderDust();
    const [x, y] = onScreen(camera, width, height, 0, 0);
    paintChart(paint, ink, x, y, camera.scale, Math.max(450, this.reach()));
    const dots = /* @__PURE__ */ new Map();
    for (const [id, star] of this.stars) {
      const dot = this.toDot(star);
      if (star.grown > 0) dots.set(id, dot);
    }
    this.renderThreads(dots);
    this.renderRings(dots);
    for (const dot of dots.values())
      if (dot.x > -60 && dot.y > -60 && dot.x < width + 60 && dot.y < height + 60)
        paintDot(paint, ink, dot);
    this.renderLabels(dots);
    if (moving) this.frame = requestAnimationFrame((next) => this.render(next));
  }
  reach() {
    const { x, y, w, h } = this.scene.bounds;
    return Math.max(-x, x + w, -y, y + h);
  }
  renderDust() {
    const size = 640;
    this.dust ??= makeDust(this.ink, size, this.density);
    const shift = (value) => ((value % size) + size) % size;
    const [x, y] = [shift(-this.camera.x * 0.12), shift(-this.camera.y * 0.12)];
    for (let atX = x - size; atX < this.width; atX += size)
      for (let atY = y - size; atY < this.height; atY += size)
        this.paint.drawImage(this.dust, atX, atY, size, size);
  }
  renderThreads(dots) {
    const { paint, ink } = this;
    const strengths = /* @__PURE__ */ new Map();
    const twins = [];
    for (const dot of dots.values()) {
      const to = dot.mark.thread ? dots.get(dot.mark.thread) : void 0;
      const twin = dot.mark.twin ? dots.get(dot.mark.twin) : void 0;
      if (twin && dot.mark.id < twin.mark.id) twins.push([dot, twin]);
      if (!to || dot.mark.twin === to.mark.id || to.mark.twin === dot.mark.id) continue;
      const strength = Math.round(Math.min(dot.alpha, to.alpha) * 10) / 10;
      const list = strengths.get(strength);
      if (list) list.push([dot, to]);
      else strengths.set(strength, [[dot, to]]);
    }
    paint.lineWidth = 0.9;
    paint.strokeStyle = ink.thread;
    for (const [strength, pairs] of strengths) {
      paint.globalAlpha = ink.threadStrength * strength;
      paint.beginPath();
      for (const [from, to] of pairs) paintThread(paint, from, to);
      paint.stroke();
    }
    paint.strokeStyle = ink.needs;
    paint.lineWidth = 1.4;
    for (const [from, to] of twins) {
      paint.globalAlpha = Math.min(from.alpha, to.alpha);
      paint.beginPath();
      paintThread(
        paint,
        {
          ...from,
          r: from.r + 3,
        },
        {
          ...to,
          r: to.r + 3,
        },
      );
      paint.stroke();
    }
  }
  renderRings(dots) {
    const { paint, ink, scene, camera } = this;
    for (const dot of dots.values()) {
      if (!dot.mark.needs) continue;
      const r = dot.r * 3 + 16;
      paint.globalAlpha = dot.alpha * ink.halo;
      paint.drawImage(this.halo, dot.x - r, dot.y - r, r * 2, r * 2);
    }
    if (scene.ring) {
      const [x, y] = onScreen(camera, this.width, this.height, scene.ring.x, scene.ring.y);
      paintRing(paint, ink, x, y, scene.ring.r * camera.scale, 0.38);
    }
    for (const [id, strength] of [
      [this.look.selected, 0.95],
      [this.pointed, 0.5],
    ]) {
      const dot = id ? dots.get(id) : void 0;
      if (!dot || id === scene.ring?.of || (id === this.look.selected && strength === 0.5))
        continue;
      paintRing(paint, ink, dot.x, dot.y, dot.r + (dot.mark.needs ? 9 : 5.5), strength);
    }
  }
  renderLabels(dots) {
    const { paint, ink } = this;
    const wishes = [];
    for (const dot of this.byImportance(dots)) {
      const { mark, x, y, r } = dot;
      if (
        mark.id === this.pointed &&
        mark.id !== this.look.selected &&
        mark.hint &&
        mark.kind !== "project"
      )
        continue;
      const w = this.nameWidth(mark);
      if (x < -w || y < -40 || x > this.width + w || y > this.height + 40) continue;
      const always = mark.id === this.look.selected || mark.id === this.pointed;
      const ring =
        this.scene.ring && mark.kind === "project" && this.scene.ring.of === mark.id
          ? this.scene.ring
          : null;
      wishes.push({
        id: mark.id,
        x,
        y,
        r: ring ? ring.r * this.camera.scale + 3 : r + (mark.needs ? 5 : 1) + (always ? 5 : 0),
        w,
        h: mark.kind === "project" ? 18 : 16,
        firm: mark.kind === "project",
        always,
      });
    }
    const marks = this.controls.map((box) => ({
      ...box,
      small: false,
    }));
    for (const { mark, x, y, r, alpha } of dots.values()) {
      const reach = mark.needs ? r + 10 : r;
      const small = alpha < 0.5 || (mark.kind === "note" && !mark.needs);
      marks.push({
        x: x - reach,
        y: y - reach,
        w: reach * 2,
        h: reach * 2,
        small,
      });
    }
    const free = this.free;
    const area = {
      x: free.x + 8,
      y: free.y + 8,
      w: free.w - 16,
      h: free.h - 16,
    };
    this.labels = placeLabels(wishes, marks, area, this.sides);
    this.sides = new Map(this.labels.map((label) => [label.id, label.side]));
    paint.textBaseline = "middle";
    for (const label of this.labels) {
      const { mark, nameAlpha } = dots.get(label.id);
      paint.globalAlpha = nameAlpha;
      const strong = mark.kind === "project" || mark.needs || label.id === this.look.selected;
      paintLabel(paint, ink, label, mark.name, {
        font: this.font(mark),
        strong,
      });
    }
  }
  font(mark) {
    if (mark.kind !== "project") return `450 12px ${NAME_FONT}`;
    return `560 ${(this.camera.scale < FAR_AWAY ? 12.5 : 12.5 + Math.min(3, mark.size / 5)).toFixed(1)}px ${NAME_FONT}`;
  }
  nameWidth(mark) {
    const font = this.font(mark);
    const key = `${font}|${mark.name}`;
    let width = this.widths.get(key);
    if (width === void 0) {
      this.paint.font = font;
      width = Math.ceil(this.paint.measureText(mark.name).width);
      this.widths.set(key, width);
    }
    return width;
  }
  /** Which marks may have a name now, the most important first. */
  byImportance(dots) {
    const { scale } = this.camera;
    const rank = ({ mark, alpha }) => {
      if (mark.id === this.pointed || mark.id === this.look.selected) return 0;
      const meant = alpha > 0.6;
      if (mark.kind === "project") return meant ? 1 : scale > TINY ? 6 : 1e400;
      if (!meant) return 1e400;
      if (mark.needs) return scale > FAR_AWAY || this.look.lit ? 2 : 1e400;
      if (mark.kind === "more") return scale > FAR_AWAY ? 4 : 1e400;
      if (this.look.lit && mark.kind === "note") return 3;
      return scale > NAMES_CLOSE ? 5 : 1e400;
    };
    return [...dots.values()]
      .map((dot) => ({
        dot,
        rank: rank(dot),
      }))
      .filter((entry) => entry.rank < 1e400)
      .sort((a, b) => a.rank - b.rank || b.dot.mark.size - a.dot.mark.size)
      .map((entry) => entry.dot);
  }
  destroy() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.width = 0;
  }
};
export { Sky };
