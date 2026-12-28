/* oxlint-disable */
// Made by scripts/sync-nightbook.mjs from web/src/sky in Nightbook (MIT). Change it there.
// ../../../../../../../../private/tmp/nb.FyxG/pub/nightbook/web/src/sky/boxes.ts
const CELL$1 = 48;
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const grow = ({ x, y, w, h }, dx, dy = dx) => ({
  x: x - dx,
  y: y - dy,
  w: w + 2 * dx,
  h: h + 2 * dy,
});
function inside(a, area) {
  return (
    a.x >= area.x && a.y >= area.y && a.x + a.w <= area.x + area.w && a.y + a.h <= area.y + area.h
  );
}
/** How far a point is from a box. */
function distance(box, x, y) {
  const dx = Math.max(box.x - x, 0, x - box.x - box.w);
  const dy = Math.max(box.y - y, 0, y - box.y - box.h);
  return Math.sqrt(dx * dx + dy * dy);
}
/** Whether a line goes through a box. */
function crosses({ ax, ay, bx, by }, box) {
  let [from, to] = [0, 1];
  for (const [start, way, low, size] of [
    [ax, bx - ax, box.x, box.w],
    [ay, by - ay, box.y, box.h],
  ]) {
    if (way === 0) {
      if (start < low || start > low + size) return false;
      continue;
    }
    const [one, other] = [(low - start) / way, (low + size - start) / way];
    from = Math.max(from, Math.min(one, other));
    to = Math.min(to, Math.max(one, other));
  }
  return from < to;
}
/** Where a line goes: small boxes along it instead of one large one around it. */
function alongside({ ax, ay, bx, by }, size = CELL$1) {
  const parts = Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay)) / size) || 1;
  return Array.from({ length: parts }, (_, i) => {
    const [x, y] = [ax + ((bx - ax) * i) / parts, ay + ((by - ay) * i) / parts];
    const [toX, toY] = [ax + ((bx - ax) * (i + 1)) / parts, ay + ((by - ay) * (i + 1)) / parts];
    return {
      x: Math.min(x, toX),
      y: Math.min(y, toY),
      w: Math.abs(toX - x),
      h: Math.abs(toY - y),
    };
  });
}
/** Things sorted into cells, so that asking what is in the way stays cheap in a crowd. */
var Crowd = class {
  cells = [];
  columns;
  area;
  constructor(area) {
    this.area = area;
    this.columns = Math.ceil(area.w / CELL$1) + 1;
  }
  /** What is outside of the area is in the way of nothing. */
  cellsOf({ x, y, w, h }) {
    const { area } = this;
    return {
      left: Math.max(0, Math.floor((x - area.x) / CELL$1)),
      right: Math.min(this.columns - 1, Math.floor((x + w - area.x) / CELL$1)),
      top: Math.max(0, Math.floor((y - area.y) / CELL$1)),
      bottom: Math.floor((Math.min(y + h, area.y + area.h) - area.y) / CELL$1),
    };
  }
  add(box, item) {
    const { left, right, top, bottom } = this.cellsOf(box);
    for (let row = top; row <= bottom; row++)
      for (let at = row * this.columns + left; at <= row * this.columns + right; at++)
        (this.cells[at] ??= []).push(item);
  }
  /** `box` is the one it was added with. */
  remove(box, item) {
    const { left, right, top, bottom } = this.cellsOf(box);
    for (let row = top; row <= bottom; row++)
      for (let at = row * this.columns + left; at <= row * this.columns + right; at++) {
        const cell = this.cells[at];
        cell.splice(cell.indexOf(item), 1);
      }
  }
  some(box, is) {
    const { left, right, top, bottom } = this.cellsOf(box);
    for (let row = top; row <= bottom; row++)
      for (let at = row * this.columns + left; at <= row * this.columns + right; at++) {
        const cell = this.cells[at];
        if (cell) {
          for (const item of cell) if (is(item)) return true;
        }
      }
    return false;
  }
};
const FARTHEST$1 = 0.05;
const FITTED_CLOSEST = 1.25;
/** So many pixels are between a star and its notes at least when the whole map is in view. */
const APART$1 = 70;
const TALL = {
  least: 0.75,
  most: 2.4,
};
const between = (low, value, high) => Math.min(high, Math.max(low, value));
function onScreen({ x: middleX, y: middleY, scale, tall }, width, height, x, y) {
  return [(x - middleX) * scale + width / 2, (y - middleY) * scale * tall + height / 2];
}
function onMap({ x: middleX, y: middleY, scale, tall }, width, height, x, y) {
  return [(x - width / 2) / scale + middleX, (y - height / 2) / (scale * tall) + middleY];
}
/**
 * Where a note stands that the forces put at `at`, when its star is at `home`. What is far away hardly moves. `turn` is
 * how far it goes around its star, where another star would be in its place.
 */
function apart$1({ apart, tall }, home, at, turn = 0) {
  const [dx, dy] = [at.x - home.x, (at.y - home.y) * tall];
  const far = Math.hypot(dx, dy) || 1;
  const part = Math.sqrt(Math.hypot(far ** 2, apart ** 2)) / far;
  const [cos, sin] = [Math.cos(turn) * part, Math.sin(turn) * part];
  return {
    x: home.x + dx * cos - dy * sin,
    y: home.y + (dx * sin + dy * cos) / tall,
  };
}
/** The other way round: where the forces would have to put it. Nearer to its star than that it does not come. */
function together({ apart, tall }, home, at) {
  const [dx, dy] = [at.x - home.x, at.y - home.y];
  const far = Math.hypot(dx, dy * tall) || 1;
  const part = Math.sqrt(Math.sqrt(Math.max(1, far ** 4 - apart ** 4))) / far;
  return {
    x: home.x + dx * part,
    y: home.y + dy * part,
  };
}
/** Shows all of `bounds` inside `free`, the part of the canvas that nothing covers, and fills it. */
function fit(bounds, free, width, height, closest = FITTED_CLOSEST) {
  const tall = between(TALL.least, (free.h * bounds.w) / (free.w * bounds.h), TALL.most);
  const scale = between(
    FARTHEST$1,
    Math.min(free.w / bounds.w, free.h / (bounds.h * tall)),
    closest,
  );
  return {
    scale,
    tall,
    apart: APART$1 / scale,
    x: bounds.x + bounds.w / 2 - (free.x + free.w / 2 - width / 2) / scale,
    y: bounds.y + bounds.h / 2 - (free.y + free.h / 2 - height / 2) / (scale * tall),
  };
}
/** Zooms while the point under `x`, `y` stays where it is. */
function zoom(camera, factor, width, height, x, y) {
  const scale = between(FARTHEST$1, camera.scale * factor, 4);
  const [mapX, mapY] = onMap(camera, width, height, x, y);
  const down = scale * camera.tall;
  return {
    ...camera,
    scale,
    x: mapX - (x - width / 2) / scale,
    y: mapY - (y - height / 2) / down,
  };
}
/** Moves just enough to bring a part of the map into `free`, or its middle when it is larger. */
function reveal(camera, part, free, width, height) {
  const { scale, tall } = camera;
  const [left, top] = onScreen(camera, width, height, part.x, part.y);
  const shift = (from, size, start, room) =>
    size > room
      ? from + size / 2 - (start + room / 2)
      : from - between(start, from, start + room - size);
  return {
    ...camera,
    x: camera.x + shift(left, part.w * scale, free.x, free.w) / scale,
    y: camera.y + shift(top, part.h * scale * tall, free.y, free.h) / (scale * tall),
  };
}
function same(a, b) {
  const isNear = (one, other) => Math.abs(one / other - 1) < 0.001;
  return (
    Math.abs(a.x - b.x) < 0.5 &&
    Math.abs(a.y - b.y) < 0.5 &&
    ["scale", "tall", "apart"].every((part) => isNear(a[part], b[part]))
  );
}
function glide(from, to, part) {
  const eased = part < 0.5 ? 4 * part ** 3 : 1 - (2 - 2 * part) ** 3 / 2;
  const mix = (a, b) => a + (b - a) * eased;
  const grow = (a, b) => Math.exp(mix(Math.log(a), Math.log(b)));
  return {
    x: mix(from.x, to.x),
    y: mix(from.y, to.y),
    tall: mix(from.tall, to.tall),
    scale: grow(from.scale, to.scale),
    apart: grow(from.apart, to.apart),
  };
}
// ../../../../../../../../private/tmp/nb.FyxG/pub/nightbook/web/src/sky/forces.ts
const CELL = 64;
const SMALL_PUSH = 230;
const LARGE_PUSH = 420;
/** The map is wider than it is high, as windows and names are. */
const TO_THE_MIDDLE = {
  x: 0.0026,
  y: 0.0056,
};
const FASTEST = 14;
/** What pulls a large star is much lighter than the star. */
const LIGHT = 0.25;
/** One step towards rest. `heat` says how much still moves, from 0 to 1. */
function step(bodies, pulls, heat) {
  for (const { from, to, strong, far: rest } of pulls) {
    const [dx, dy] = [to.x - from.x, to.y - from.y];
    const far = Math.hypot(dx, dy) || 1;
    const force = ((far - rest) / far) * 0.045 * strong * heat;
    from.vx += dx * force;
    from.vy += dy * force;
    to.vx -= dx * force * strong * LIGHT;
    to.vy -= dy * force * strong * LIGHT;
  }
  pushFar(
    bodies.filter(({ room }) => room > 0),
    heat,
  );
  pushNear(bodies, heat);
  for (const body of bodies) {
    if (body.held) {
      body.vx = body.vy = 0;
      continue;
    }
    body.vx = (body.vx - body.x * TO_THE_MIDDLE.x * body.weight * heat) * 0.8;
    body.vy = (body.vy - body.y * TO_THE_MIDDLE.y * body.weight * heat) * 0.8;
    const slower = Math.min(1, FASTEST / (Math.hypot(body.vx, body.vy) || 1));
    body.x += body.vx * slower;
    body.y += body.vy * slower;
  }
}
/** What has a name keeps the others away from it. A name is wide, so there is more of it to the sides. */
function pushFar(bodies, heat) {
  for (let i = 0; i < bodies.length; i++) {
    const a = bodies[i];
    for (let j = i + 1; j < bodies.length; j++) {
      const b = bodies[j];
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const square = dx * dx * 0.5 + dy * dy || 1;
      const need = a.room + b.room;
      if (square > need * need * 5) continue;
      const force = ((need * need * 0.25) / square) * heat;
      if (a.weight <= b.weight) push(a, -dx, -dy, Math.min(1, force));
      if (b.weight <= a.weight) push(b, dx, dy, Math.min(1, force));
    }
  }
}
/** Everything keeps a little away from what is right beside it. Only neighbours are looked at. */
function pushNear(bodies, heat) {
  let [left, top, right, bottom] = [1e400, 1e400, -1e400, -1e400];
  for (const { x, y } of bodies) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  const across = Math.floor((right - left) / CELL) + 1;
  const cells = new Int32Array(across * (Math.floor((bottom - top) / CELL) + 1)).fill(-1);
  const next = new Int32Array(bodies.length);
  bodies.forEach(({ x, y }, i) => {
    const cell = Math.floor((y - top) / CELL) * across + Math.floor((x - left) / CELL);
    next[i] = cells[cell];
    cells[cell] = i;
  });
  const least = 1 / 4096;
  bodies.forEach((a, i) => {
    const column = Math.floor((a.x - left) / CELL);
    const row = Math.floor((a.y - top) / CELL);
    for (let r = Math.max(0, row - 1); r <= row + 1; r++)
      for (let c = Math.max(0, column - 1); c <= Math.min(across - 1, column + 1); c++)
        for (let j = cells[r * across + c] ?? -1; j >= 0; j = next[j]) {
          const b = bodies[j];
          if (j <= i || (a.room && b.room)) continue;
          const [dx, dy] = [b.x - a.x, b.y - a.y];
          const part = 1 / (dx * dx + dy * dy || 1) - least;
          if (part <= 0) continue;
          const force = (a.large || b.large ? LARGE_PUSH : SMALL_PUSH) * part * heat;
          push(a, -dx, -dy, force);
          push(b, dx, dy, force);
        }
  });
}
function push(body, dx, dy, force) {
  body.vx += dx * force;
  body.vy += dy * force;
}
// ../../../../../../../../private/tmp/nb.FyxG/pub/nightbook/web/src/sky/gather.ts
const WIDEST_ROW = 46;
/** From this height on a row has room for two lines. */
const TWO_LINES = 40;
/** Narrower than this there is only one side with names. */
const TWO_SIDES = 540;
const FEW = 5;
const RIM = 18;
const LONGEST_NAME = 340;
/** What hangs on an open star, in the order of its rows: what is meant, and then the notes before the conversations. */
function rowsOf(marks, star, meant) {
  const place = new Map(meant.map((id, i) => [id, i]));
  const rank = ({ id, kind }) => place.get(id) ?? meant.length + (kind === "note" ? 0 : 1);
  return marks.filter(({ on }) => on.includes(star)).sort((a, b) => rank(a) - rank(b));
}
/** So many rows of this height have room. */
function roomFor(free, row) {
  return Math.max(1, Math.floor((free.h - 36) / row)) * (free.w >= TWO_SIDES ? 2 : 1);
}
/** The open star in the middle and what hangs on it around it, one in each row, so that it reads like a list. */
function gather(star, ids, free) {
  const isWide = free.w >= TWO_SIDES;
  const isDouble = isWide && ids.length > FEW;
  const x = free.x + (isDouble ? free.w / 2 : isWide ? free.w * 0.3 : Math.max(44, free.w * 0.17));
  const y = free.y + free.h / 2;
  const spots = /* @__PURE__ */ new Map([
    [
      star,
      {
        x,
        y,
        side: null,
        width: isDouble ? 150 : 84,
        lines: 2,
      },
    ],
  ]);
  const sides = [
    {
      side: "right",
      ids: ids.filter((_, i) => !isDouble || i % 2 === 0),
      towards: 1,
    },
    {
      side: "left",
      ids: ids.filter((_, i) => isDouble && i % 2 === 1),
      towards: -1,
    },
  ];
  for (const { side, ids, towards } of sides) {
    const row = Math.min(WIDEST_ROW, (free.h - 36) / ids.length);
    ids.forEach((id, i) => {
      const off = i - (ids.length - 1) / 2;
      const bow = Math.sqrt(1 - (off / (ids.length / 2 + 0.6)) ** 2);
      const far = isDouble ? 62 + 58 * bow : 54 + 46 * bow;
      const atX = x + towards * far;
      const rim = towards > 0 ? free.x + free.w - RIM - atX : atX - free.x - RIM;
      const width = Math.min(LONGEST_NAME, rim - 14);
      spots.set(id, {
        x: atX,
        y: y + off * row,
        side,
        width,
        lines: row < TWO_LINES ? 1 : 2,
      });
    });
  }
  return spots;
}
// ../../../../../../../../private/tmp/nb.FyxG/pub/nightbook/web/src/parts/row-height.ts
/** Every row with a name is so high, so that neither a mouse nor a finger hits the one beside it. */
const rowHeight = () => (matchMedia("(pointer: coarse)").matches ? 44 : 34);
// ../../../../../../../../private/tmp/nb.FyxG/pub/nightbook/web/src/words.ts
const words$1 = new Intl.Segmenter(void 0, { granularity: "word" });
/**
 * A name whose first `shared` letters another one has too, without most of these, "Offline charts… 25 kilometres around a
 * harbour". Less than its first `least` letters say no more than before. Null where nothing can be left out.
 */
function apart(name, shared) {
  const common = wordsOf(name.slice(0, shared));
  const last = common.findIndex((word, i) => i >= 1 && mayEnd(word));
  if (last < 0 || last === common.length - 1) return null;
  return upTo(
    `${name.slice(0, common[last].index + common[last].segment.length)}… ${name.slice(shared)}`,
    Math.max(last + 1, 2),
  );
}
const wordsOf = (text) => [...words$1.segment(text)].filter(({ isWordLike }) => isWordLike);
function upTo(text, word) {
  const enough = wordsOf(text).slice(word).find(mayEnd);
  return enough
    ? {
        text,
        least: enough.index + enough.segment.length,
      }
    : null;
}
/** After one of these a sentence sounds broken off. */
const LOOSE =
  /^(an?|the|of|in|on|at|to|by|for|from|with|and|or|is|are|as|that|than|its?|his|her|their|\d+)$/i;
/** Whether a sentence may be cut after this piece of it. */
const mayEnd = ({ segment, isWordLike }) =>
  isWordLike === void 0 || (isWordLike && !LOOSE.test(segment));
// ../../../../../../../../private/tmp/nb.FyxG/pub/nightbook/web/src/sky/graph.ts
const EMPTY = {
  large: [],
  small: [],
};
const isLarge = ({ kind }) => kind === "project" || kind === "subject";
const keyOf = (name) => name.trim().toLowerCase();
/** A subject goes by its name, however it is written. */
const subjectId = (name) => `about ${keyOf(name)}`;
subjectId("you");
// ../../../../../../../../private/tmp/nb.FyxG/pub/nightbook/web/src/sky/ink.ts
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
  glow: 0.28,
  dim: 0.2,
};
/** Not the night turned over but a printed chart: blue-black ink on pale paper. */
const paper = {
  sky: "#f4f4f0",
  star: "#171c38",
  core: "#2a3160",
  limb: "#171c38",
  thread: "#2b3260",
  threadStrength: 0.36,
  chart: "#39427a",
  chartStrength: 0.11,
  dust: 0,
  name: "#171c38",
  quiet: "#565b78",
  needs: "#5b4ff5",
  halo: 0.3,
  glow: 0.18,
  dim: 0.24,
};
// ../../../../../../../../private/tmp/nb.FyxG/pub/nightbook/web/src/sky/labels.ts
/** The last four are above or below, but not in the middle. */
const SIDES = [
  "right",
  "left",
  "below",
  "above",
  "right-below",
  "right-above",
  "left-below",
  "left-above",
  "below-left",
  "below-right",
  "above-left",
  "above-right",
];
/** A name keeps so far away from other stars that nobody takes it for theirs. */
const CLEAR$1 = 9;
const BETWEEN = {
  x: 8,
  y: 3,
};
/** Where a side is from the star, and which part of the name is left of it above and below. */
const WAYS = {
  right: {
    across: 1,
    down: 0,
    part: 0,
  },
  left: {
    across: -1,
    down: 0,
    part: 1,
  },
  below: {
    across: 0,
    down: 1,
    part: 0.5,
  },
  above: {
    across: 0,
    down: -1,
    part: 0.5,
  },
  "right-below": {
    across: 1,
    down: 1,
    part: 0,
  },
  "right-above": {
    across: 1,
    down: -1,
    part: 0,
  },
  "left-below": {
    across: -1,
    down: 1,
    part: 1,
  },
  "left-above": {
    across: -1,
    down: -1,
    part: 1,
  },
  "below-left": {
    across: 0,
    down: 1,
    part: 0.8,
  },
  "below-right": {
    across: 0,
    down: 1,
    part: 0.2,
  },
  "above-left": {
    across: 0,
    down: -1,
    part: 0.8,
  },
  "above-right": {
    across: 0,
    down: -1,
    part: 0.2,
  },
};
function beside({ x, y, r }, w, h, side, farther, area) {
  const { across, down, part } = WAYS[side];
  const gap = r + 6 + farther;
  if (!down)
    return {
      x: x + across * gap - w * part,
      y: y - h / 2,
      w,
      h,
    };
  if (!across)
    return {
      x: Math.max(area.x, Math.min(x - w * part, area.x + area.w - w)),
      y: down > 0 ? y + gap - 3 : y - gap + 3 - h,
      w,
      h,
    };
  const slant = (r + farther) * 0.7 + 3;
  return {
    x: x + across * slant - w * part,
    y: down > 0 ? y + slant : y - slant - h,
    w,
    h,
  };
}
function boxOf(wish, side, { farther, form }, area) {
  const { w, h } = wish.shorter?.[form - 1] ?? wish;
  return beside(wish, w, h, side, farther, area);
}
/** A star that lies under the name of another one has none itself. */
const starOf = ({ x, y, r }) =>
  grow(
    {
      x,
      y,
      w: 0,
      h: 0,
    },
    r + 2,
  );
/** What a name may lie over when it finds no better place. A line stops before it, and a small star under it is not drawn. */
const NOTHING = 0;
const LINES = 1;
const SMALL_STARS = 2;
/** The line between two notes that disagree is strong, so a name lies on it only when nothing else is left. */
const PAIRS = 3;
const ALL = [NOTHING, LINES, SMALL_STARS, PAIRS];
const NEVER = 9;
const UNKNOWN = -1;
/** Farther away nobody would find the star of a name. */
const FARTHEST = 22;
const DISTANCES = [0, 8, 15, FARTHEST];
/** From here on a line leads to it. */
const LINE = 12;
const tries = (...over) =>
  over.flatMap((over) =>
    DISTANCES.map((farther) => ({
      farther,
      over,
      form: 0,
    })),
  );
const FORMS$1 = [0, 1, 2];
const orShorter = (tries) =>
  FORMS$1.flatMap((form) =>
    tries.map((one) => ({
      ...one,
      form,
    })),
  );
/** Where a name may stand, the best first. */
const PLACES = {
  calm: tries(NOTHING),
  found: orShorter(tries(NOTHING, LINES, SMALL_STARS)),
  waits: orShorter(tries(NOTHING, LINES, SMALL_STARS)),
  disagrees: orShorter(tries(NOTHING, LINES, SMALL_STARS)),
  large: orShorter(tries(...ALL)),
  chosen: orShorter(tries(...ALL)),
};
/** How bad it is that a name is not there. */
const MISSING = {
  calm: 0,
  found: 2e4,
  waits: 3e4,
  disagrees: 9e4,
  large: 4e5,
  chosen: 9e5,
};
/** And that it is there, but says no more than another one. */
const VAGUE = 1e4;
/** At rest so many names look for a better place, one after the other. */
const STEPS = 240;
/** After so many that changed nothing for the better, the best picture until then is taken. */
const IN_VAIN = 90;
/** What a place costs that lies over something, or has room for a shorter name only. */
const OVER = 40;
const SHORTER = 30;
/** What it costs to send another name away, which may find a new place. */
const SEND_AWAY = 0.5;
/** For each name there is room for, so many calm ones are tried. */
const CHOICE = 4;
/**
 * Gives names a place, the first ones first. No name lies on another, on a star that matters or a button, or nearer to
 * another star than to its own. Where there is no such place there is no name.
 */
function placeLabels(wishes, around) {
  const names = new Names(around);
  const { isMoving, isSame, before, most, missed } = around;
  const last = wishes.findLastIndex(({ kind }) => kind !== "calm") + 1;
  const needed = wishes.slice(0, last);
  const rank = ({ id, kind }) => (kind === "chosen" ? 1e400 : (missed.get(id) ?? 0));
  if (missed.size) needed.sort((a, b) => (rank(a) === rank(b) ? 0 : rank(b) - rank(a)));
  const wanted = isSame
    ? needed.filter(({ id, kind }) => kind === "chosen" || before.has(id))
    : needed;
  names.expect(wanted);
  if (isSame) for (const wish of wishes) names.keep(wish);
  for (const wish of needed) names.place(wish);
  if (!isMoving) names.improve(wanted);
  for (const { id } of needed) if (!names.found.has(id)) names.miss(id);
  for (const wish of wishes.slice(last, last + CHOICE * most)) {
    if (names.found.size >= most) break;
    names.place(wish);
  }
  return names.labels();
}
var Names = class {
  found = /* @__PURE__ */ new Map();
  around;
  stars;
  lines;
  pairs;
  parts;
  radius;
  /** Notes that are to have a name too. Another one covers them only when it has to. */
  expected = /* @__PURE__ */ new Map();
  /** What was found out about the places of a name, for when it may lie over more. */
  known = new Int8Array(FORMS$1.length * 23 * SIDES.length);
  constructor(around) {
    const { area, dots, threads } = around;
    this.around = around;
    this.stars = new Crowd(area);
    this.lines = new Crowd(area);
    this.pairs = new Crowd(area);
    this.parts = new Crowd(area);
    this.radius = new Map(dots.map(({ id, r }) => [id, r]));
    for (const dot of dots)
      this.stars.add(
        grow(
          {
            x: dot.x,
            y: dot.y,
            w: 0,
            h: 0,
          },
          dot.r + CLEAR$1,
        ),
        dot,
      );
    for (const line of threads)
      for (const box of alongside(line)) (line.isPair ? this.pairs : this.lines).add(box, line);
  }
  labels = () => [...this.found.values()].map(({ label }) => label);
  miss = (id) => this.around.missed.set(id, this.misses(id) + 1);
  misses = (id) => this.around.missed.get(id) ?? 0;
  expect(wishes) {
    this.expected = new Map(wishes.map((wish) => [wish.id, wish]));
  }
  /** Leaves a name where it was, if that is still free. */
  keep(wish) {
    const old = this.around.before.get(wish.id);
    if (!old || this.isCovered(wish)) return;
    if (this.liesOver(wish, old.side, old, old.over) <= old.over) this.put(wish, old.side, old);
  }
  /** Gives a name the best place that is free. */
  place(wish) {
    if (this.around.isMoving) this.keep(wish);
    if (this.found.has(wish.id) || this.isCovered(wish)) return;
    const old = this.around.before.get(wish.id);
    const sides = old ? [old.side, ...SIDES.filter((side) => side !== old.side)] : SIDES;
    const most = wish.kind === "calm" ? NOTHING : PAIRS;
    const { known } = this;
    known.fill(UNKNOWN);
    for (const way of PLACES[wish.kind]) {
      if (way.form > (wish.shorter?.length ?? 0)) continue;
      const from = (way.farther * FORMS$1.length + way.form) * SIDES.length;
      for (let i = 0; i < sides.length; i++) {
        if (known[from + i] === UNKNOWN) known[from + i] = this.liesOver(wish, sides[i], way, most);
        if (known[from + i] <= way.over) return this.put(wish, sides[i], way);
      }
    }
  }
  /** First each gets a name that can, and only then one that says more than another. */
  improve(wishes) {
    this.search(wishes, false);
    if (wishes.some(this.isVague)) this.search(wishes, true);
  }
  /** Gives those that have no name a place, until all are well or it leads nowhere. */
  search(wishes, asksMore) {
    const bad = (wish) => (asksMore || !this.isVague(wish) ? this.badness(wish) : 0);
    const worth = () => wishes.reduce((sum, wish) => sum + bad(wish), 0);
    let [least, best] = [worth(), [...this.found.values()]];
    if (!least) return;
    for (let i = 0, better = 0; least && i < STEPS && i - better < IN_VAIN; i++) {
      const need = (wish) => bad(wish) / (1 + this.misses(wish.id));
      const worst = wishes.reduce((one, other) => (need(other) > need(one) ? other : one));
      this.miss(worst.id);
      this.force(worst);
      const now = worth();
      if (now < least) [least, best, better] = [now, [...this.found.values()], i];
    }
    for (const id of [...this.found.keys()]) this.sendAway(id);
    for (const { wish, label } of best) this.put(wish, label.side, label);
  }
  isVague = ({ id, vague = 1e400 }) => (this.found.get(id)?.label.form ?? 0) >= vague;
  badness = (wish) =>
    !this.found.has(wish.id) ? MISSING[wish.kind] : this.isVague(wish) ? VAGUE : 0;
  /** Puts a name where it is the least in the way. Those that stood there look for another place. */
  force(wish) {
    let least = this.badness(wish) * (1 + this.misses(wish.id));
    let best = null;
    const old = this.found.get(wish.id)?.label;
    if (old) this.sendAway(wish.id);
    for (const farther of DISTANCES)
      for (const form of FORMS$1.slice(0, 1 + (wish.shorter?.length ?? 0)))
        for (const side of SIDES) {
          const start = farther + form * SHORTER + (form >= (wish.vague ?? 1e400) ? VAGUE : 0);
          if (start >= least) continue;
          const others = {
            ids: /* @__PURE__ */ new Set(),
            cost: start,
            most: least,
          };
          if (this.isCovered(wish, others)) continue;
          const over = this.liesOver(
            wish,
            side,
            {
              farther,
              form,
            },
            PAIRS,
            others,
          );
          const cost = others.cost + over * OVER;
          if (over === NEVER || cost >= least) continue;
          least = cost;
          best = {
            side,
            way: {
              farther,
              form,
              over,
            },
            others: others.ids,
          };
        }
    if (!best) return old && this.put(wish, old.side, old);
    const moved = [...best.others].flatMap((id) => (this.found.has(id) ? this.sendAway(id) : []));
    this.put(wish, best.side, best.way);
    for (const other of moved.sort((a, b) => this.weight(b) - this.weight(a))) this.place(other);
  }
  /** The more often it had no place, the harder it is to send away. */
  weight = ({ id, kind }) => MISSING[kind] * (1 + this.misses(id));
  put(wish, side, { farther, over, form }) {
    const { id } = wish;
    const label = {
      ...boxOf(
        wish,
        side,
        {
          farther,
          form,
        },
        this.around.area,
      ),
      id,
      side,
      farther,
      over,
      form,
    };
    const parts = (farther > LINE ? [label, ...alongside(leader(wish, label), 8)] : [label]).map(
      ({ x, y, w, h }) => ({
        x,
        y,
        w,
        h,
        id,
      }),
    );
    for (const part of parts) this.parts.add(part, part);
    this.found.set(id, {
      wish,
      label,
      parts,
    });
  }
  sendAway(id) {
    const { wish, parts } = this.found.get(id);
    for (const part of parts) this.parts.remove(part, part);
    this.found.delete(id);
    return wish;
  }
  /** Whether other names are in the way. With `others` they may leave, as long as that does not cost too much. */
  isTaken(box, others) {
    return this.parts.some(box, (part) => {
      if (!overlap(box, part)) return false;
      return !others || !this.mayGo(this.found.get(part.id).wish, others);
    });
  }
  /** Whether another name lies over the star of this one, or is so near that the star would seem to be its own. */
  isCovered(wish, others) {
    if (this.around.isMoving) return this.isTaken(starOf(wish), others);
    const { id, x, y } = wish;
    const r = this.radius.get(id) ?? wish.r;
    return this.parts.some(
      grow(
        {
          x,
          y,
          w: 0,
          h: 0,
        },
        r + FARTHEST,
      ),
      (part) => {
        if (part.id === id) return false;
        const { wish: other, label } = this.found.get(part.id);
        return (
          (distance(label, x, y) - r < clearance(other, label) || overlap(starOf(wish), part)) &&
          (!others || !this.mayGo(other, others))
        );
      },
    );
  }
  mayGo(wish, others) {
    if (!others.ids.has(wish.id)) {
      others.ids.add(wish.id);
      others.cost += this.weight(wish) * SEND_AWAY;
    }
    return others.cost < others.most;
  }
  /** A line to a name goes neither through another name nor through a star that matters. */
  isBlocked(wish, part, others) {
    const isHere = (dot) =>
      (dot.kept || this.found.has(dot.id)) &&
      dot.id !== wish.id &&
      distance(part, dot.x, dot.y) < dot.r;
    return this.isTaken(part, others) || this.stars.some(part, isHere);
  }
  /** The least that a name in this place lies over. Whether that is more than `most` is all that is asked. */
  liesOver(wish, side, way, most, others) {
    const { area, controls } = this.around;
    const box = boxOf(wish, side, way, area);
    const isFar = way.farther > LINE;
    if (!inside(box, area) || controls.some((control) => overlap(grow(box, 4), control)))
      return NEVER;
    if (this.isTaken(grow(box, BETWEEN.x, BETWEEN.y), others)) return NEVER;
    const clear = clearance(wish, {
      ...box,
      ...way,
    });
    let over = NOTHING;
    const isHidden = (dot) => {
      if (dot.id === wish.id) return false;
      const far = distance(box, dot.x, dot.y) - dot.r;
      if (far >= clear) return false;
      over = SMALL_STARS;
      if (most < SMALL_STARS) return true;
      if (dot.kept) return wish.kind !== "chosen" || far < CLEAR$1;
      const note = this.found.get(dot.id)?.wish ?? this.expected.get(dot.id);
      return note !== void 0 && (!others || !this.mayGo(note, others));
    };
    if (this.stars.some(clear > CLEAR$1 ? grow(box, clear - CLEAR$1) : box, isHidden)) return NEVER;
    if (this.pairs.some(box, (line) => crosses(line, box))) over = PAIRS;
    else if (!over && this.lines.some(box, (line) => line.to !== wish.id && crosses(line, box)))
      over = LINES;
    if (over > most) return NEVER;
    const isBlocked = (part) => this.isBlocked(wish, grow(part, 2), others);
    return isFar && alongside(leader(wish, box), 8).some(isBlocked) ? NEVER : over;
  }
};
/** Every other star is at least so far from a name. The farther it is from its own, the farther are they. */
const clearance = ({ x, y, r }, name) =>
  name.farther ? Math.max(CLEAR$1, distance(name, x, y) - r) : CLEAR$1;
const hasLine = ({ farther }) => farther > LINE;
/** The line from a star to a name that stands farther away. */
function leader({ x, y, r }, box) {
  const [bx, by] = [
    Math.max(box.x, Math.min(box.x + box.w, x)),
    Math.max(box.y, Math.min(box.y + box.h, y)),
  ];
  const far = Math.hypot(bx - x, by - y);
  const [start, end] = [(r + 2) / far, 1 - 3 / far];
  return {
    ax: x + (bx - x) * start,
    ay: y + (by - y) * start,
    bx: x + (bx - x) * end,
    by: y + (by - y) * end,
  };
}
// ../../../../../../../../private/tmp/nb.FyxG/pub/nightbook/web/src/sky/names.ts
const words = new Intl.Segmenter(void 0, { granularity: "word" });
const letters = new Intl.Segmenter();
/** No name is longer, so nothing after it is looked at. */
const MOST = 160;
const FROM_THE_RIGHT =
  /^[^\p{L}]*[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}]/u;
const readsFromRight = (text) => FROM_THE_RIGHT.test(text);
/**
 * As `wrap`, but the lines are about as long as each other. No word stands alone in the second one. Another name begins
 * with the same `shared` letters, so what is left of this one says more than that.
 */
function balance(name, widest, lines, width, shared = 0) {
  const wide = wrap(name, widest, lines, width);
  if (isLikeAnother(wide, shared)) {
    const other = apart(name, shared);
    const left = other && wrap(other.text, widest, lines, width);
    return left && said(left) >= other.least ? left : wide;
  }
  if (wide.length === 1 || isCut(wide)) return wide;
  for (const part of [0.55, 0.65, 0.75, 0.85, 0.93]) {
    const narrower = wrap(name, widest * part, lines, width);
    if (narrower.length === wide.length && !isCut(narrower)) return narrower;
  }
  return wide;
}
const isCut = (lines) => lines.at(-1).endsWith("…");
const said = (lines) => lines.join(" ").replace(/…$/, "").length;
/** Whether nothing is left of a name but what another one begins with too. */
const isLikeAnother = (lines, shared) =>
  isCut(lines) && said(lines) <= shared && !lines.join().slice(0, -1).includes("…");
/** Breaks a name into lines that are at most so wide. What does not fit is left out after a word that can end it. */
function wrap(name, widest, lines, width) {
  const pieces = piecesOf(name.slice(0, MOST));
  const out = [];
  let at = 0;
  while (at < pieces.length && out.length < lines) {
    const isLast = out.length === lines - 1;
    let line = "";
    const from = at;
    while (at < pieces.length && width((line + pieces[at].text).trimEnd()) <= widest)
      line += pieces[at++].text;
    if (at === from) return [...out, cut(pieces[at].text, widest, width)];
    if (isLast && (at < pieces.length || name.length > MOST))
      line = end(pieces.slice(from, at), widest, width);
    out.push(line.trimEnd());
  }
  return out;
}
/** Words, each with the signs and spaces after it. Chinese has none, and its words are found all the same. */
function piecesOf(name) {
  const pieces = [];
  for (const part of words.segment(name))
    if (part.isWordLike || !pieces.length)
      pieces.push({
        text: part.segment,
        canEnd: mayEnd(part),
      });
    else pieces[pieces.length - 1].text += part.segment;
  return pieces;
}
function end(pieces, widest, width) {
  for (let last = pieces.length; last > 0; last--) {
    if (!pieces[last - 1].canEnd) continue;
    const line = `${pieces
      .slice(0, last)
      .map((piece) => piece.text)
      .join("")
      .replace(/[\s\p{P}]+$/u, "")}…`;
    if (width(line) <= widest) return line;
  }
  return cut(pieces.map((piece) => piece.text).join(""), widest, width);
}
function cut(text, widest, width) {
  let line = "";
  for (const { segment } of letters.segment(text)) {
    if (width(`${line}${segment}…`) > widest) break;
    line += segment;
  }
  return `${line}…`;
}
// ../../../../../../../../private/tmp/nb.FyxG/pub/nightbook/web/src/sky/seeded.ts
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
// ../../../../../../../../private/tmp/nb.FyxG/pub/nightbook/web/src/sky/paint.ts
const TAU = Math.PI * 2;
const NAME_FONT = '"Inter Tight Variable", "Inter Tight", sans-serif';
/** Whether a dot would lie on a name, or so near to it that it looks like a part of it. */
const isUnder = ({ x, y, r }, box) =>
  x > box.x - r - 2 && x < box.x + box.w + r + 2 && y > box.y - r - 2 && y < box.y + box.h + r + 2;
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
/** Threads stop short of the marks they join, as on a printed chart. `bent`: from 0 to 1, how far they leave sideways. */
function paintThread(paint, from, to, bent = 0) {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const far = Math.hypot(dx, dy);
  if (far - from.r - to.r < 10) return;
  if (!bent) {
    const [start, end] = [(from.r + 4) / far, 1 - (to.r + 4) / far];
    paint.moveTo(from.x + dx * start, from.y + dy * start);
    paint.lineTo(from.x + dx * end, from.y + dy * end);
    return;
  }
  const side = Math.sign(dx) * bent;
  const [ax, bx] = [from.x + side * (from.r + 4), to.x - side * (to.r + 7)];
  const middle = (ax + bx) / 2;
  paint.moveTo(ax, from.y);
  paint.bezierCurveTo(middle, from.y, middle, to.y, bx, to.y);
}
/** So far a line stays from the rim of a star that it passes. */
const CLEAR = 7;
/** Between two notes that disagree. A star in the way would look like the one they are about, so the line goes around. */
function paintBow(paint, from, to, stars) {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const far = Math.hypot(dx, dy);
  if (far - from.r - to.r < 10) return;
  let bow = 0;
  for (const { x, y, r } of stars) {
    const along = ((x - from.x) * dx + (y - from.y) * dy) / far ** 2;
    const aside = ((x - from.x) * dy - (y - from.y) * dx) / far;
    const missing = r + CLEAR - Math.abs(aside);
    if (along < 0.1 || along > 0.9 || missing <= 0) continue;
    const wanted = missing / (2 * along * (1 - along));
    if (wanted > Math.abs(bow)) bow = aside > 0 ? -wanted : wanted;
  }
  if (!bow) return paintThread(paint, from, to);
  const at = {
    x: (from.x + to.x) / 2 + (dy / far) * bow,
    y: (from.y + to.y) / 2 - (dx / far) * bow,
  };
  const towards = (one) => {
    const long = Math.hypot(at.x - one.x, at.y - one.y);
    const part = (one.r + 4) / long;
    return {
      x: one.x + (at.x - one.x) * part,
      y: one.y + (at.y - one.y) * part,
    };
  };
  const [start, end] = [towards(from), towards(to)];
  paint.moveTo(start.x, start.y);
  paint.quadraticCurveTo(at.x, at.y, end.x, end.y);
}
function paintDot(paint, ink, { mark, x, y, r, alpha, glow }) {
  paint.globalAlpha = alpha * mark.bright;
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
  paint.fillStyle = isLarge(mark) ? starlight(paint, ink, x, y, r) : ink.star;
  paint.beginPath();
  paint.arc(x, y, r, 0, TAU);
  paint.fill();
  if (!glow) return;
  paint.globalAlpha = alpha * glow;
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
function paintRing(paint, ink, x, y, r, alpha) {
  paint.globalAlpha = alpha;
  paint.strokeStyle = ink.name;
  paint.lineWidth = 1.25;
  paint.beginPath();
  paint.arc(x, y, r, 0, TAU);
  paint.stroke();
}
/** A name of one or two lines. It interrupts what lies behind it. */
function paintName(paint, ink, { x, y, w, h }, { lines, font, align, colour }) {
  paint.font = font;
  paint.textAlign = align;
  paint.direction = readsFromRight(lines[0]) ? "rtl" : "ltr";
  paint.lineJoin = "round";
  paint.lineWidth = 4;
  paint.strokeStyle = ink.sky;
  paint.fillStyle = colour;
  const at = align === "center" ? x + w / 2 : align === "right" ? x + w : x;
  const middle = (i) => y + (h / lines.length) * (i + 0.5) + 0.5;
  lines.forEach((line, i) => paint.strokeText(line, at, middle(i)));
  lines.forEach((line, i) => paint.fillText(line, at, middle(i)));
}
// ../../../../../../../../private/tmp/nb.FyxG/pub/nightbook/web/src/sky/places.ts
/**
 * So many large stars are in the first view, in a small window and in a wide one: the most important ones, and those with
 * something that waits. Each group is placed as if it were alone, so that it fills the window evenly.
 */
const INNER = 17;
const WAITING = 12;
const TURN = Math.PI * 2;
const WEAK = 0.2;
/** So far apart things rest: a note from its star, from the others it hangs on, and from the one that disagrees. */
const NEAR = 90;
const FAR = 170;
const TWIN = 60;
/** Room for the name of a note that waits. */
const ROOM = 34;
const TOGETHER = 0.12;
/** Everything on the map as something that moves, starting from where it was before. */
function bodiesOf({ large, small }, known) {
  const bodies = /* @__PURE__ */ new Map();
  const add = (mark, isLarge, room, weight, [x, y]) =>
    bodies.set(mark.id, {
      x,
      y,
      vx: 0,
      vy: 0,
      large: isLarge,
      room,
      weight,
      held: false,
    });
  const first = /* @__PURE__ */ new Map();
  for (const { on } of small) if (on.length) first.set(on[0], (first.get(on[0]) ?? 0) + 1);
  const waiting = small.filter(({ needs }) => needs).slice(0, WAITING);
  const waitsOn = new Set(waiting.map(({ on }) => on[0]));
  large.forEach((mark, i) => {
    const angle = seeded(mark.id)() * TURN;
    const far = 70 * Math.sqrt(i);
    const crowd = Math.max(11 * Math.sqrt(first.get(mark.id) ?? 0), 4 * Math.sqrt(mark.notes));
    const room = 46 + 3 * Math.min(12, mark.name.length) + crowd;
    add(
      mark,
      true,
      room,
      i < INNER || waitsOn.has(mark.id) ? 1 : i < 40 ? 0.7 : 0.4,
      known[mark.id] ?? [Math.cos(angle) * far * 1.4, Math.sin(angle) * far],
    );
  });
  for (const mark of small) {
    const random = seeded(mark.id);
    const [angle, far] = [random() * TURN, NEAR * (0.7 + 0.6 * random())];
    const { x, y } = bodies.get(mark.on[0] ?? "") ?? {
      x: 0,
      y: 0,
    };
    add(
      mark,
      false,
      waiting.includes(mark) ? ROOM : 0,
      0.1,
      known[mark.id] ?? [x + Math.cos(angle) * far, y + Math.sin(angle) * far],
    );
  }
  const pulls = small.flatMap(({ id, on }) =>
    on.slice(0, 4).map((star, i) => ({
      from: bodies.get(id),
      to: bodies.get(star),
      ...(i
        ? {
            strong: WEAK,
            far: FAR,
          }
        : {
            strong: 1,
            far: NEAR,
          }),
    })),
  );
  for (const { id, twin } of small)
    if (twin && id < twin)
      pulls.push({
        from: bodies.get(id),
        to: bodies.get(twin),
        strong: 4,
        far: TWIN,
      });
  const shared = /* @__PURE__ */ new Map();
  for (const { on } of small)
    for (const [a, b] of on.slice(1, 4).map((other) => [on[0], other].sort())) {
      const key = JSON.stringify([a, b]);
      shared.set(key, {
        a,
        b,
        notes: (shared.get(key)?.notes ?? 0) + 1,
      });
    }
  for (const { a, b, notes } of shared.values()) {
    const strong = Math.min(0.9, TOGETHER * notes);
    pulls.push({
      from: bodies.get(a),
      to: bodies.get(b),
      strong,
      far: FAR,
    });
  }
  return {
    bodies,
    pulls,
  };
}
const placesOf = (bodies) => Object.fromEntries([...bodies].map(([id, { x, y }]) => [id, [x, y]]));
// ../../../../../../../../private/tmp/nb.FyxG/pub/nightbook/web/src/sky/sky.ts
const GROW = 280;
const DIM = 180;
const MOVE = 280;
const NAME = 140;
/** Above and below everything there is room for a name, and more at the sides. */
const MARGIN = {
  x: 80,
  y: 34,
};
/** A small star needs so many square pixels. Closer there are more of them. */
const SMALL_ROOM = 1e4;
const LEAST_SMALL = 16;
/** On a map that is no wider the names are written smaller. */
const NARROW = 520;
/** On a phone notes have no names, except for what is found or waits. */
const PHONE = 700;
const MOST_NAMES = 110;
/** A line stops so far before a name, so that it runs through no word. */
const GAP = {
  x: 5,
  y: 1,
};
/** In each picture of a movement only one of so many groups of names without a place looks for one. */
const GROUPS = {
  calm: 8,
  others: 4,
};
/** A large star needs so many square pixels, with its name and some of its notes. */
const LARGE_ROOM = 15e3;
/** A name of a note that waits needs so many, with the large stars between them. */
const NAMED_ROOM = 16e3;
const LEAST_LARGE = 6;
/** The room for a whole sentence below the names around an open star, on maps that are high enough. */
const CAPTION = {
  w: 620,
  h: 88,
  from: 420,
};
/** From here on a part of the window is higher than it is wide. */
const UPRIGHT = 1.3;
const WARM = 0.55;
const COLD = 0.02;
const BEAT = 1e3 / 60;
/** Ways around its star that a note tries when another star is within `BESIDE` pixels, the shortest first. */
const TURNS = Array.from(
  { length: 19 },
  (_, i) => ((i % 2 ? 1 : -1) * Math.ceil(i / 2) * Math.PI) / 9,
);
const BESIDE = 40;
/** Closer than this the rings of two notes would touch. */
const RINGS = 30;
const EDGE = 16;
/** So far the chart goes on behind the outermost large star, for its notes. */
const AROUND = 120;
/** Half the width of a star that waits, with its ring. */
const CUT = 12;
/** So wide is the edge of the list where it fades into the sky. */
const FADE = 28;
const APART = 14;
const REACH = {
  mouse: 14,
  touch: 22,
};
/** How wide a name is and how many lines it has, and how it is written where there is no room for that. */
const FORMS = {
  large: [
    {
      widest: 180,
      lines: 2,
    },
  ],
  small: [
    {
      widest: 168,
      lines: 2,
    },
    {
      widest: 122,
      lines: 2,
    },
    {
      widest: 122,
      lines: 1,
    },
  ],
};
/**
 * Draws the map. It lives outside React: a frame is only drawn when something changed, and the camera moves only when
 * the person asks, or to keep everything in view until they have moved it themselves.
 */
var Sky = class {
  canvas;
  paint;
  told;
  /** Sentences are written on the map itself. */
  hasCaption;
  ink = night;
  dust = null;
  halo;
  still = false;
  graph = EMPTY;
  talks = [];
  stars = /* @__PURE__ */ new Map();
  pulls = [];
  look = {
    selected: null,
    lit: null,
    open: null,
  };
  /** The best of what is found or was touched. They get their names before others. */
  best = /* @__PURE__ */ new Set();
  pointed = null;
  /** What there is room for. The rest comes when the map is closer. */
  shown = /* @__PURE__ */ new Set();
  /** What is pointed at and what it hangs together with. */
  near = null;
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
    tall: 1,
    apart: 0,
  };
  /** How near the camera is when everything is in view. */
  whole = 1;
  flight = null;
  moved = false;
  /** The map is wider than it is high. In a high window it stands on its side. */
  isUpright = false;
  /** Where everything stands around the open star, and how far it is on the way there. */
  spots = /* @__PURE__ */ new Map();
  /** Where there is no room for all, the first one that has a row, and how many come after the last one. */
  firstRow = 0;
  more = 0;
  change = 1;
  held = null;
  heat = 0;
  beat = 0;
  frame = 0;
  /** The camera of the last frame. */
  last = this.camera;
  before = 0;
  wrapped = /* @__PURE__ */ new Map();
  /** By star and side, because a name that changes its side fades there and comes here. */
  names = /* @__PURE__ */ new Map();
  missed = /* @__PURE__ */ new Map();
  /** The names of the last time that the map came to rest. Pointing at a star does not move the others. */
  rest = null;
  pictures = 0;
  /** Where the names stand, as long as nothing moves. */
  placed = null;
  constructor(canvas, told, hasCaption) {
    this.canvas = canvas;
    this.hasCaption = hasCaption;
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
    this.wrapped.clear();
    this.draw();
  }
  /** Shows other marks. `talks` are the conversations of the open project. */
  show(graph, places, talks, filling) {
    const isFirst = this.stars.size === 0;
    const { selected } = this.look;
    const comes = selected !== null && !this.stars.has(selected);
    this.graph = graph;
    this.talks = talks;
    const { bodies, pulls } = bodiesOf(graph, places);
    for (const star of this.stars.values()) star.stays = false;
    const arrivals = /* @__PURE__ */ new Set();
    const put = (mark, rank, body) => {
      const star = this.stars.get(mark.id);
      if (star)
        Object.assign(star, {
          mark,
          rank,
          body,
          stays: true,
        });
      else {
        arrivals.add(mark.id);
        this.stars.set(mark.id, {
          mark,
          rank,
          body,
          stays: true,
          grown: 0,
          big: 1,
          alpha: 1,
          named: 0,
          turn: 0,
          turned: 0,
          from: null,
        });
      }
    };
    graph.large.forEach((mark, i) => put(mark, i, bodies.get(mark.id)));
    graph.small.forEach((mark, i) => put(mark, i, bodies.get(mark.id)));
    for (const mark of talks) {
      const home = bodies.get(mark.on[0]);
      if (home)
        put(mark, 0, {
          ...home,
          large: false,
        });
    }
    this.pulls = pulls;
    this.findNear();
    this.regather(false, comes || this.hasRow);
    if (!this.moved && (isFirst || (arrivals.size > 0 && (filling || this.outOfSight()))))
      this.fitAll(!isFirst);
    else if (arrivals.size > 0)
      this.makeWay(this.findShown(1), this.flight?.to ?? this.camera, this.free, arrivals);
    this.draw();
  }
  setLook(look) {
    const isOther = look.open !== this.look.open;
    const isNext = look.selected !== this.look.selected;
    this.look = look;
    this.findBest();
    if (isOther) this.point(null);
    this.findNear();
    this.regather(isOther, isOther || isNext || this.hasRow);
    this.draw();
  }
  findBest() {
    const { lit, first } = this.look;
    const isNote = (id) => this.stars.get(id)?.mark.kind !== "project";
    this.best = new Set([...(lit ?? first ?? [])].filter(isNote).slice(0, this.early));
  }
  /** So many notes that wait, or were found, are named, and those well. The rest is in the list. */
  get early() {
    const { w, h } = this.free;
    return this.width < PHONE ? 6 : Math.max(6, Math.round((w * h) / NAMED_ROOM));
  }
  get hasRow() {
    return this.look.selected !== null && this.spots.has(this.look.selected);
  }
  /** Finds a place for what hangs on the open star. What was chosen has a row until the person goes on to others. */
  regather(isOther, isChosenShown = this.hasRow) {
    const { open, selected } = this.look;
    const star = open === null ? void 0 : this.stars.get(open);
    const places = new Map([...this.stars].map(([id, one]) => [id, this.where(one)]));
    const before = this.spots;
    this.spots = /* @__PURE__ */ new Map();
    if (isOther) this.firstRow = 0;
    if (star?.stays) {
      const meant = this.look.order ?? [...(this.look.lit ?? this.look.first ?? [])];
      const ids = rowsOf([...this.graph.small, ...this.talks], open, meant).map(({ id }) => id);
      const free = this.table;
      const room = roomFor(free, rowHeight());
      const rows = ids.length > room ? Math.max(1, room - 1) : ids.length;
      const at = isChosenShown && selected ? ids.indexOf(selected) : -1;
      if (at >= 0) this.firstRow = Math.max(at - rows + 1, Math.min(at, this.firstRow));
      this.firstRow = Math.max(0, Math.min(this.firstRow, ids.length - rows));
      const shown = ids.slice(this.firstRow, this.firstRow + rows);
      this.more = ids.length - this.firstRow - rows;
      this.spots = gather(open, rows < ids.length ? [...shown, MORE] : shown, free);
    }
    if (isOther || (this.spots.size > 0 && !isSame(before, this.spots))) {
      for (const [id, one] of this.stars) one.from = places.get(id);
      this.change = this.still || !this.width ? 1 : 0;
    }
    if (isOther) this.names.clear();
  }
  /** The room for the names around an open star, clear of the buttons over the map. */
  get table() {
    const free = this.free;
    const middle = free.y + free.h / 2;
    const top = Math.max(
      free.y,
      ...this.controls.filter((box) => box.y + box.h < middle).map((box) => box.y + box.h),
    );
    const beside = this.controls.filter((box) => box.y > middle && box.x > free.x + free.w / 2);
    const right = Math.min(free.x + free.w, ...beside.map((box) => box.x));
    const below = this.hasCaption && free.h > CAPTION.from ? CAPTION.h : 0;
    return {
      x: free.x,
      y: top,
      w: right - free.x,
      h: free.y + free.h - top - below,
    };
  }
  get caption() {
    if (!this.spots.size || !this.hasCaption) return null;
    const { x, y, w, h } = this.table;
    const wide = Math.min(CAPTION.w, w - 32);
    return {
      x: x + (w - wide) / 2,
      y: y + h,
      w: wide,
      h: CAPTION.h,
    };
  }
  resize(width, height, density) {
    if (!width || !height) return;
    this.width = width;
    this.height = height;
    if (density !== this.density) this.dust = null;
    this.density = density;
    this.canvas.width = Math.round(width * density);
    this.canvas.height = Math.round(height * density);
    this.findBest();
    this.settle(false);
    this.change = 1;
    this.placed = null;
    this.render(performance.now());
  }
  setCovered(covered) {
    if (Object.keys(covered).every((side) => covered[side] === this.covered[side])) return;
    const { left, top, bottom } = this.covered;
    const shifted = covered.left !== left || covered.top !== top || covered.bottom !== bottom;
    this.covered = covered;
    if (shifted) this.settle(this.stars.size > 0);
    else this.regather(false);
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
  /** After the room for the map changed everything is in view again. */
  settle(smooth) {
    if (!this.moved) this.fitAll(smooth);
    this.regather(false);
    if (!this.moved && this.look.selected && !this.spots.size) this.reveal(this.look.selected);
    if (smooth || !this.flight) return;
    this.camera = this.flight.to;
    this.flight = null;
  }
  fitAll(smooth) {
    this.fly(
      this.around({
        ...this.free,
        w: Math.max(80, this.width - this.covered.left),
      }),
      smooth,
    );
  }
  /** Everything inside `free`, and lower where the field above would hide a star. */
  around(free) {
    this.isUpright = free.h > free.w * UPRIGHT;
    const shown = this.findShown(1);
    const share = Math.min(1, 0.36 + 0.08 * shown.size);
    const fit$1 = (room) => {
      const side = (room.w - share * (room.w - 2 * Math.min(MARGIN.x, room.w * 0.14))) / 2;
      const above = (room.h - share * Math.max(40, room.h - 2 * MARGIN.y)) / 2;
      const inner = {
        x: room.x + side,
        w: room.w - 2 * side,
        y: room.y + above,
        h: room.h - 2 * above,
      };
      const near = (camera) => fit(this.boundsOf(shown, camera), inner, this.width, this.height);
      let camera = near({
        ...this.camera,
        apart: 0,
      });
      for (let i = 0; i < 8; i++) camera = near(camera);
      return camera;
    };
    const camera = fit$1(free);
    const above = this.controls.filter((box) => box.y + box.h < this.height / 2);
    const hides = this.graph.large.some(({ id }) => {
      if (!shown.has(id)) return false;
      const [atX, atY] = this.seen(this.stars.get(id), camera);
      return above.some(
        (box) => atX > box.x && atY > box.y && atX < box.x + box.w && atY < box.y + box.h,
      );
    });
    const top = Math.max(free.y, ...above.map((box) => box.y + box.h));
    const best = hides
      ? fit$1({
          ...free,
          y: top,
          h: free.y + free.h - top,
        })
      : camera;
    this.makeWay(shown, best, free);
    this.whole = best.scale;
    return best;
  }
  /**
   * No note stands on a star that it does not belong to, beside another one that waits, or on another one of its star.
   * What is shown goes first. With `arrivals` only those look for a place, and all others stay where they are.
   */
  makeWay(shown, camera, free, arrivals) {
    const large = this.graph.large.map(({ id }) => ({
      id,
      at: this.seen(this.stars.get(id), camera),
    }));
    const others = large.filter(({ id }) => shown.has(id));
    const about = new Set(this.graph.small.flatMap(({ on, needs }) => (needs ? on : [])));
    const hidden = large.filter(({ id }) => !shown.has(id) && about.has(id));
    const isInside = (x, y) =>
      x > free.x + BESIDE &&
      x < free.x + free.w - BESIDE &&
      y > free.y + EDGE &&
      y < free.y + free.h - EDGE;
    const around = /* @__PURE__ */ new Map();
    const turn = ({ id, on, needs }) => {
      const star = this.stars.get(id);
      const siblings = around.get(on[0]) ?? [];
      around.set(on[0], siblings);
      let best = {
        turn: 0,
        worth: -2,
        at: [0, 0],
      };
      for (const turn of !arrivals || arrivals.has(id) ? TURNS : [star.turned]) {
        const at = this.seen(star, camera, turn);
        const far = (other) => Math.hypot(other[0] - at[0], other[1] - at[1]);
        const nearest = Math.min(
          ...others.map((one) => (one.id === on[0] ? BESIDE : far(one.at))),
          ...(needs ? hidden : []).map((one) => 2 * far(one.at)),
        );
        const isClear = nearest >= BESIDE;
        const isIn = isInside(...at);
        const isAlone = isIn && siblings.every((other) => far(other) > APART);
        const steps = [isClear, isClear && isIn, isAlone && nearest > RINGS, isAlone && isClear];
        const worth = steps.lastIndexOf(true);
        if (worth > best.worth)
          best = {
            turn,
            worth,
            at,
          };
        if (worth === steps.length - 1) break;
      }
      star.turned = best.turn;
      siblings.push(best.at);
      if (needs)
        others.push({
          id,
          at: best.at,
        });
    };
    const { small } = this.graph;
    const isLater = ({ id }) => arrivals?.has(id) || !shown.has(id);
    small.filter((mark) => !isLater(mark)).forEach(turn);
    small.filter(isLater).forEach(turn);
  }
  /** Where something of the map is, or would be, on a map that stands upright. */
  turn({ x, y }) {
    return this.isUpright
      ? {
          x: y,
          y: x,
        }
      : {
          x,
          y,
        };
  }
  /** The star that a note is close to. */
  homeOf({ mark }) {
    return mark.kind === "note" ? this.stars.get(mark.on[0])?.body : void 0;
  }
  /** Where it stands on the map. */
  standsAt(star, camera, turn = star.turn) {
    const home = this.homeOf(star);
    const at = this.turn(star.body);
    return home ? apart$1(camera, this.turn(home), at, turn) : at;
  }
  /** Where it is on the screen. */
  seen(star, camera, turn) {
    const { x, y } = this.standsAt(star, camera, turn);
    return onScreen(camera, this.width, this.height, x, y);
  }
  boundsOf(ids, camera) {
    let [left, top, right, bottom] = [1e400, 1e400, -1e400, -1e400];
    for (const id of ids) {
      const { x, y } = this.standsAt(this.stars.get(id), camera);
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
    if (left === 1e400)
      return {
        x: -300,
        y: -220,
        w: 600,
        h: 440,
      };
    const [w, h] = [Math.max(80, right - left), Math.max(60, bottom - top)];
    return {
      x: (left + right - w) / 2,
      y: (top + bottom - h) / 2,
      w,
      h,
    };
  }
  fit() {
    this.moved = false;
    this.fly(this.around(this.free));
  }
  zoom(factor, x, y) {
    if (this.spots.size) return;
    const free = this.free;
    const at = [x ?? free.x + free.w / 2, y ?? free.y + free.h / 2];
    this.moved = true;
    const from = this.flight && x === void 0 ? this.flight.to : this.camera;
    this.fly(zoom(from, factor, this.width, this.height, ...at), x === void 0);
  }
  pan(dx, dy) {
    if (this.spots.size) return;
    this.moved = true;
    this.flight = null;
    const { x, y, scale, tall } = this.camera;
    this.camera = {
      ...this.camera,
      x: x - dx / scale,
      y: y - dy / (scale * tall),
    };
    this.point(null);
    this.draw();
  }
  outOfSight() {
    const camera = this.flight?.to ?? this.camera;
    return [...this.findShown(1)].some((id) => {
      const [x, y] = this.seen(this.stars.get(id), camera);
      return x < this.covered.left || y < 0 || x > this.width || y > this.height;
    });
  }
  /** Brings a star into view, and what it hangs on where there is room, moving no more than it takes. */
  reveal(id) {
    const star = this.stars.get(id);
    if (!star || this.spots.size) return;
    const camera = this.flight?.to ?? this.camera;
    const { free } = this;
    const [across, down] = [camera.scale, camera.scale * camera.tall];
    const [besides, above] = [100 / across, 45 / down];
    const around = (ids) => {
      const all = ids
        .flatMap((one) => this.stars.get(one) ?? [])
        .map((one) => this.standsAt(one, camera));
      const [x, y] = [Math.min(...all.map((at) => at.x)), Math.min(...all.map((at) => at.y))];
      const [toX, toY] = [Math.max(...all.map((at) => at.x)), Math.max(...all.map((at) => at.y))];
      return {
        x: x - besides,
        y: y - above,
        w: toX - x + 2 * besides,
        h: toY - y + 2 * above,
      };
    };
    const { on } = star.mark;
    const parts = [on, on.slice(0, 1), []].map((some) => around([id, ...some]));
    const part = parts.find(({ w, h }) => w * across <= free.w && h * down <= free.h);
    this.fly(reveal(camera, part ?? parts[2], free, this.width, this.height));
  }
  /** Takes hold of what is there. Says whether there was something. */
  grab(x, y, isTouch) {
    const mark = this.spots.size ? null : this.at(x, y, isTouch);
    if (!mark) return false;
    this.held = this.stars.get(mark.id);
    return true;
  }
  drag(x, y) {
    if (!this.held) return;
    const [atX, atY] = onMap(this.camera, this.width, this.height, x, y);
    const home = this.homeOf(this.held);
    const at = {
      x: atX,
      y: atY,
    };
    const to = home ? together(this.camera, this.turn(home), at) : at;
    Object.assign(this.held.body, {
      ...this.turn(to),
      held: true,
    });
    this.held.turn = this.held.turned = 0;
    this.moved = true;
    this.heat = WARM;
    this.told.point(null);
    this.draw();
  }
  drop() {
    if (this.held) this.held.body.held = false;
    this.held = null;
    this.draw();
  }
  where(star) {
    const { mark, from } = star;
    const spot = this.spots.get(mark.id);
    const [x, y] = spot ? [spot.x, spot.y] : this.seen(star, this.camera);
    if (this.change === 1 || !from)
      return {
        x,
        y,
      };
    const part = 1 - (1 - this.change) ** 3;
    return {
      x: from.x + (x - from.x) * part,
      y: from.y + (y - from.y) * part,
    };
  }
  toDot(star) {
    const { mark, grown, big, alpha, named } = star;
    const zoom = this.spots.has(mark.id)
      ? 1
      : Math.min(1.7, Math.max(0.5, Math.sqrt(this.camera.scale)));
    const size = isLarge(mark) ? 2.8 + (mark.size - 2.8) * big : mark.size;
    const back = 1 + 2.4 * (grown - 1) ** 3 + 1.4 * (grown - 1) ** 2;
    const r = Math.max(1.6, size * zoom) * Math.max(0, back);
    return {
      mark,
      ...this.where(star),
      r,
      alpha: Math.min(1, grown * 1.6) * alpha,
      glow: mark.needs ? named : 0,
    };
  }
  at(x, y, isTouch = false) {
    if (this.spots.size) return this.rowAt(x, y);
    for (const { name, stays } of this.names.values()) {
      const star = this.stars.get(name.id);
      if (!stays || !star) continue;
      const at = this.where(star);
      const [left, top] = [at.x + name.dx, at.y + name.dy];
      if (x >= left - 3 && x <= left + name.w + 3 && y >= top - 2 && y <= top + name.h + 2)
        return star.mark;
    }
    let best = null;
    let least = 1e400;
    for (const star of this.stars.values()) {
      if (!star.stays || star.alpha < 0.1) continue;
      const dot = this.toDot(star);
      const far = Math.hypot(dot.x - x, dot.y - y) - dot.r;
      if (far < REACH[isTouch ? "touch" : "mouse"] && far < least) [best, least] = [star.mark, far];
    }
    return best;
  }
  /** Around an open star the whole row belongs to a note, with its name. */
  rowAt(x, y) {
    let best = null;
    let least = 23;
    for (const [id, spot] of this.spots) {
      const mark = id === MORE ? this.moreDot().mark : this.stars.get(id)?.mark;
      const far = Math.abs(spot.y - y);
      const [left, right] =
        spot.side === "right"
          ? [spot.x - 14, spot.x + 14 + spot.width]
          : spot.side === "left"
            ? [spot.x - 14 - spot.width, spot.x + 14]
            : [spot.x - 24, spot.x + 24];
      if (mark && far < least && x >= left && x <= right) [best, least] = [mark, far];
    }
    return best;
  }
  hover(x, y) {
    this.point(this.at(x, y));
  }
  click(x, y, isTouch = false) {
    this.pick(this.at(x, y, isTouch));
  }
  pick(mark) {
    if (mark?.id !== MORE) return this.told.pick(mark);
    this.firstRow = this.more ? this.firstRow + this.spots.size - 2 : 0;
    this.regather(false, false);
    this.point(null);
    this.draw();
  }
  /** Where the arrow keys begin. */
  start(at) {
    const star = this.stars.get(at ?? this.pointed ?? "");
    if (!star) return this.step(0, 0);
    this.point(star.mark);
    return star.mark;
  }
  /** The nearest mark in a direction, for the arrow keys. */
  step(dx, dy) {
    const from = this.stars.get(this.pointed ?? this.look.selected ?? this.look.open ?? "");
    const free = this.free;
    const start = from
      ? this.where(from)
      : {
          x: free.x + free.w / 2,
          y: free.y + free.h / 2,
        };
    let best = null;
    let least = 1e400;
    for (const star of this.stars.values()) {
      const isHere = this.spots.size
        ? this.spots.has(star.mark.id)
        : star.alpha > 0.1 || this.isCut(this.where(star));
      if (star === from || !star.stays || !isHere) continue;
      const { x, y } = this.where(star);
      const ahead = (x - start.x) * dx + (y - start.y) * dy;
      const aside = Math.abs((x - start.x) * dy) + Math.abs((y - start.y) * dx);
      if (from && (ahead <= 1 || aside > ahead * 2.5)) continue;
      const cost = from ? ahead + aside * 1.5 : Math.hypot(ahead, aside);
      if (cost < least) [best, least] = [star.mark, cost];
    }
    best ??= this.spots.size && dy ? this.nextRow(dy) : null;
    if (!best) return null;
    this.reveal(best.id);
    this.point(best);
    return best;
  }
  /** Beyond the last row and before the first one. */
  nextRow(by) {
    if (by > 0 ? !this.more : !this.firstRow) return null;
    this.firstRow += by;
    this.regather(false, false);
    const rows = [...this.spots.keys()].filter((id) => id !== MORE && id !== this.look.open);
    return this.stars.get(rows.at(by > 0 ? -1 : 0))?.mark ?? null;
  }
  get pointedMark() {
    return this.stars.get(this.pointed ?? "")?.mark ?? null;
  }
  point(mark) {
    const id = mark?.id ?? null;
    if (id === this.pointed) return;
    this.pointed = id;
    this.findNear();
    this.tellPointed();
    this.draw();
  }
  findNear() {
    const { lit, selected } = this.look;
    const mark =
      this.look.open !== null
        ? void 0
        : this.stars.get(this.pointed ?? (lit ? "" : (selected ?? "")))?.mark;
    this.near = mark ? this.nearTo(mark) : null;
  }
  nearTo({ id, on, twin }) {
    const near = /* @__PURE__ */ new Set([id, ...on, ...(twin ? [twin] : [])]);
    for (const { mark } of this.stars.values()) if (mark.on.includes(id)) near.add(mark.id);
    return near;
  }
  tellPointed() {
    const star = this.stars.get(this.pointed ?? "");
    if (!star) return this.told.point(null);
    const { mark, x, y, r } = this.toDot({
      ...star,
      grown: 1,
    });
    const isSaid =
      !this.wrap(mark, FORMS.small[0].widest, 2).lines.join("").includes("…") &&
      mark.name.length + 1 >= mark.hint.length;
    const shown = [...this.names.values()].find(({ name, stays }) => stays && name.id === mark.id);
    const name = shown
      ? {
          x: x + shown.name.dx,
          y: y + shown.name.dy,
          w: shown.name.w,
          h: shown.name.h,
        }
      : null;
    this.told.point({
      mark,
      x,
      y,
      r,
      isSaid,
      name,
      caption: this.caption,
    });
  }
  draw() {
    this.placed = null;
    if (!this.frame && this.width) {
      this.before = performance.now();
      this.frame = requestAnimationFrame((now) => this.render(now));
    }
  }
  /** How strong a star is once everything has come to rest. */
  goal(star) {
    const { mark, stays } = star;
    const { id } = mark;
    if (this.spots.has(id)) return 1;
    if (mark.kind === "session" || !stays) return 0;
    if (this.spots.size) return 0;
    const { lit, selected } = this.look;
    if (id === selected) return 1;
    const isMeant = this.near?.has(id) || lit?.has(id);
    if (!isMeant && !this.shown.has(id)) return 0;
    const at = this.where(star);
    if (this.isCut(at)) return 0;
    if (isMeant) return 1;
    if (this.isUnderButtons(at)) return 0;
    return lit ? this.ink.dim : this.near && !mark.needs ? 0.4 : 1;
  }
  /** A star is there or not, but never cut in two by the edge of a panel, and does not shine through where one fades. */
  isCut({ x }) {
    const { left, right } = this.covered;
    return (x > left - FADE - CUT && x < left + CUT) || Math.abs(this.width - right - x) < CUT;
  }
  isUnderButtons({ x, y }) {
    return this.controls.some(
      (box) => x > box.x && y > box.y && x < box.x + box.w && y < box.y + box.h,
    );
  }
  /** The most important large stars, and of each the best notes. */
  findShown(closer) {
    const room =
      (this.width - this.covered.left) * (this.height - this.covered.top - this.covered.bottom);
    const large = Math.min(40, Math.max(LEAST_LARGE, room / LARGE_ROOM)) * closer;
    let left = Math.max(LEAST_SMALL, room / SMALL_ROOM) * closer;
    const waiting = this.graph.small.filter(({ needs }) => needs).slice(0, left);
    const shown = new Set(waiting.map(({ on }) => on[0]));
    for (const { id } of this.graph.large) {
      if (shown.size >= large) break;
      shown.add(id);
    }
    for (const { id, on } of this.graph.small) {
      if (left <= 0) break;
      if (!shown.has(on[0])) continue;
      shown.add(id);
      left--;
    }
    return shown;
  }
  /**
   * Moves everything on by the time that passed. Says whether a star still moves, grows or dims, and whether a name still
   * comes or goes. That is no reason to look for new places, or names in a crowd would take them from each other for ever.
   */
  advance(passed) {
    const nearer = (value, goal, time) => {
      const most = this.still ? 1e400 : passed / time;
      return value < goal ? Math.min(goal, value + most) : Math.max(goal, value - most);
    };
    let isMoving = false;
    const towards = (value, goal, time) => {
      const next = nearer(value, goal, time);
      if (next !== goal) isMoving = true;
      return next;
    };
    let isNaming = false;
    const fade = (value, goal, time) => {
      const next = nearer(value, goal, time);
      if (next !== goal) isNaming = true;
      return next;
    };
    if (this.flight) {
      this.flight.part = towards(this.flight.part, 1, MOVE);
      this.camera = glide(this.flight.from, this.flight.to, this.flight.part);
      if (this.flight.part === 1) {
        this.flight = null;
        if (this.pointed) this.tellPointed();
      }
    }
    this.change = towards(this.change, 1, MOVE);
    this.shown = this.findShown(Math.max(1, this.camera.scale / this.whole) ** 2);
    const named = new Set(
      [...this.names.values()].flatMap(({ name, stays }) => (stays ? [name.id] : [])),
    );
    for (const [id, star] of this.stars) {
      star.grown = towards(star.grown, star.stays ? 1 : 0, GROW);
      star.alpha = towards(star.alpha, this.goal(star), DIM);
      const isBig = this.shown.has(id) || this.look.lit?.has(id) || this.isMeant(id);
      star.big = towards(star.big, isBig ? 1 : 0, GROW);
      star.turn = towards(star.turn, star.turned, MOVE / Math.PI);
      star.named = fade(star.named, named.has(id) ? 1 : 0, DIM);
      if (!star.stays && star.grown === 0) this.stars.delete(id);
    }
    for (const [key, shown] of this.names) {
      shown.alpha = fade(shown.alpha, shown.stays && !shown.waits ? 1 : 0, NAME);
      if (!shown.stays && shown.alpha === 0) this.names.delete(key);
    }
    return {
      isMoving: this.relax(passed) || isMoving,
      isNaming,
    };
  }
  /** Stars that hang together follow the one that is dragged, and then all of them come to rest. */
  relax(passed) {
    if (this.heat < COLD) return false;
    if (this.still) this.heat = 0;
    const bodies = [...this.stars.values()].flatMap(({ mark, body }) =>
      mark.kind === "session" ? [] : [body],
    );
    for (this.beat += passed; this.beat >= BEAT; this.beat -= BEAT) {
      if (this.heat > 0) step(bodies, this.pulls, this.heat);
      if (!this.held?.body.held) this.heat *= 0.94;
    }
    if (this.heat >= COLD) return true;
    this.heat = 0;
    const all = [...this.stars].filter(([, { mark, stays }]) => stays && mark.kind !== "session");
    this.told.moved(placesOf(new Map(all.map(([id, { body }]) => [id, body]))));
    return false;
  }
  isMeant(id) {
    const { selected, open } = this.look;
    return (
      [this.pointed, selected, open].includes(id) ||
      this.best.has(id) ||
      Boolean(this.near?.has(id))
    );
  }
  render(now) {
    this.frame = 0;
    const next = this.advance(Math.min(50, Math.max(0, now - this.before)));
    const isMoving = next.isMoving || this.last !== this.camera;
    this.last = this.camera;
    this.before = now;
    const { paint, ink, camera, width, height } = this;
    paint.setTransform(this.density, 0, 0, this.density, 0, 0);
    paint.globalAlpha = 1;
    paint.clearRect(0, 0, width, height);
    if (ink.dust) this.renderDust();
    const [x, y] = onScreen(camera, width, height, 0, 0);
    const large = this.graph.large.map(({ id }) => id);
    const { x: left, y: top, w, h } = this.boundsOf(large, camera);
    const reach = Math.max(-left, left + w, -top, top + h) + AROUND / camera.scale;
    paintChart(paint, ink, x, y, camera.scale, Math.max(450, reach));
    const dots = /* @__PURE__ */ new Map();
    for (const [id, star] of this.stars) {
      const dot = this.toDot(star);
      if (dot.alpha > 0.01) dots.set(id, dot);
    }
    this.renderThreads(dots);
    this.renderGaps(dots);
    this.renderRings(dots);
    for (const dot of dots.values())
      if (this.isInView(dot)) paintDot(paint, ink, this.asNamed(dot, dots));
    const isNaming = this.renderNames(dots, isMoving) || next.isNaming;
    if (isMoving || isNaming) this.frame = requestAnimationFrame((time) => this.render(time));
  }
  /** A small star without a name stays in the background, and under the name of another one it is not there. */
  asNamed(dot, dots) {
    const { id } = dot.mark;
    if (isLarge(dot.mark) || this.spots.has(id) || this.isMeant(id)) return dot;
    const { named } = this.stars.get(id);
    const seen = this.look.lit?.has(id) ? 1 : named;
    let left = 0.45 + 0.55 * seen;
    for (const { name, alpha } of named === 1 ? [] : this.names.values()) {
      const of = dots.get(name.id);
      if (
        of &&
        isUnder(dot, {
          x: of.x + name.dx,
          y: of.y + name.dy,
          w: name.w,
          h: name.h,
        })
      )
        left *= 1 - alpha;
    }
    return {
      ...dot,
      r: dot.r * (0.7 + 0.3 * seen),
      alpha: dot.alpha * left,
    };
  }
  isInView({ x, y }) {
    return x > -60 && y > -60 && x < this.width + 60 && y < this.height + 60;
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
    const { open } = this.look;
    const bent = open && this.spots.size ? this.change : 0;
    const quiet = /* @__PURE__ */ new Map();
    const strong = [];
    const twins = [];
    for (const dot of dots.values()) {
      const { id, on, twin } = dot.mark;
      const other = twin ? dots.get(twin) : void 0;
      if (other && !bent && id < other.mark.id) twins.push([dot, other]);
      on.forEach((star, i) => {
        const to = dots.get(star);
        if (!to || (bent && (star !== open || !this.spots.has(id)))) return;
        if (this.isStrong(id, star)) return void strong.push([to, dot]);
        const quieter = (i && !bent ? 0.3 : 1) * (bent ? 1 : 0.5 + 0.5 * this.stars.get(id).named);
        const strength = Math.round(Math.min(dot.alpha, to.alpha) * quieter * 20) / 20;
        if (strength < 0.05) return;
        const list = quiet.get(strength);
        if (list) list.push([to, dot]);
        else quiet.set(strength, [[to, dot]]);
      });
    }
    paint.lineWidth = 0.9;
    paint.strokeStyle = ink.thread;
    for (const [strength, pairs] of quiet) {
      paint.globalAlpha = ink.threadStrength * strength;
      paint.beginPath();
      for (const [from, to] of pairs) paintThread(paint, from, to, bent);
      paint.stroke();
    }
    paint.lineWidth = 1.2;
    paint.strokeStyle = ink.name;
    paint.globalAlpha = 0.6;
    paint.beginPath();
    for (const [from, to] of strong) paintThread(paint, from, to, bent);
    paint.stroke();
    paint.strokeStyle = ink.needs;
    paint.lineWidth = 1.4;
    const stars = twins.length ? [...dots.values()].filter(({ mark }) => isLarge(mark)) : [];
    for (const [from, to] of twins) {
      paint.globalAlpha = Math.min(from.alpha * from.glow, to.alpha * to.glow);
      paint.beginPath();
      paintBow(
        paint,
        {
          ...from,
          r: from.r + 3,
        },
        {
          ...to,
          r: to.r + 3,
        },
        stars,
      );
      paint.stroke();
    }
  }
  /** Every line stops before a name, as on a printed chart, and leaves no stub between a star and its own name. */
  renderGaps(dots) {
    const { paint } = this;
    paint.globalCompositeOperation = "destination-out";
    paint.fillStyle = paint.strokeStyle = "#000";
    paint.lineWidth = 12;
    for (const { name, alpha } of this.names.values()) {
      const of = dots.get(name.id);
      if (!of) continue;
      paint.globalAlpha = alpha;
      const { x, y, w, h } = grow(
        {
          x: of.x + name.dx,
          y: of.y + name.dy,
          w: name.w,
          h: name.h,
        },
        GAP.x,
        GAP.y,
      );
      paint.beginPath();
      paint.roundRect(x, y, w, h, 6);
      paint.fill();
      if (hasLine(name)) continue;
      paint.beginPath();
      paint.moveTo(of.x, of.y);
      paint.lineTo(Math.max(x, Math.min(of.x, x + w)), Math.max(y, Math.min(of.y, y + h)));
      paint.stroke();
    }
    paint.globalCompositeOperation = "source-over";
  }
  /** The threads of what is pointed at or chosen. Around an open star the ones of a row are enough. */
  isStrong(note, star) {
    return (
      note === this.pointed ||
      note === this.look.selected ||
      (star === this.pointed && !this.spots.size)
    );
  }
  renderRings(dots) {
    const { paint, ink } = this;
    for (const dot of dots.values()) {
      if (!dot.glow || !this.isInView(dot)) continue;
      const r = dot.r * 3 + 14;
      paint.globalAlpha = dot.alpha * dot.glow * ink.halo;
      paint.drawImage(this.halo, dot.x - r, dot.y - r, r * 2, r * 2);
    }
    for (const [id, strength] of [
      [this.look.selected, 0.95],
      [this.pointed, 0.5],
    ]) {
      const dot = id ? dots.get(id) : void 0;
      if (!dot || id === this.look.open || (id === this.look.selected && strength === 0.5))
        continue;
      paintRing(paint, ink, dot.x, dot.y, dot.r + (dot.mark.needs ? 9 : 5.5), strength);
    }
  }
  renderNames(dots, isMoving) {
    const placed =
      this.placed ??
      (this.spots.size ? this.namesOfRows(dots) : this.namesOnTheMap(dots, isMoving));
    this.placed = isMoving ? null : placed;
    for (const shown of this.names.values()) shown.stays = false;
    let isNew = false;
    for (const name of placed) {
      const key = `${name.side} ${hasLine(name)} ${name.id}`;
      const old = this.names.get(key);
      if (old)
        Object.assign(old, {
          name,
          stays: true,
        });
      else {
        isNew = true;
        this.names.set(key, {
          name,
          alpha: this.still ? 1 : 0,
          stays: true,
          waits: false,
        });
      }
    }
    if (isNew && !isMoving && placed.some(({ id }) => id === this.pointed)) this.tellPointed();
    const boxes = /* @__PURE__ */ new Map();
    for (const [key, shown] of this.names) {
      const { id, dx, dy, w, h } = shown.name;
      const dot = id === MORE ? this.moreDot() : dots.get(id);
      const isThere = shown.stays || !this.still;
      if (dot && isThere)
        boxes.set(shown, {
          x: dot.x + dx,
          y: dot.y + dy,
          w,
          h,
        });
      else this.names.delete(key);
    }
    this.makeRoom(boxes);
    const { paint, ink } = this;
    paint.textBaseline = "middle";
    for (const [{ name, alpha }, box] of boxes) {
      const { id, side, lines } = name;
      const dot = id === MORE ? this.moreDot() : dots.get(id);
      const isQuiet =
        !(this.isMeant(id) || this.look.lit?.has(id) || dot.mark.needs) &&
        !(isLarge(dot.mark) && !this.near && !this.look.lit);
      paint.globalAlpha = alpha * Math.min(1, dot.r * 2);
      if (hasLine(name)) this.renderLeader(dot, box);
      const align = side.startsWith("left")
        ? "right"
        : side.startsWith("below") || side.startsWith("above")
          ? "center"
          : "left";
      const colour = isQuiet ? ink.quiet : ink.name;
      paintName(paint, ink, box, {
        lines,
        font: this.font(dot.mark),
        align,
        colour,
      });
    }
    return isNew || [...this.names.values()].some(({ alpha, stays }) => alpha !== Number(stays));
  }
  /** No name lies across another or is there twice: a new one waits for the one that leaves. */
  makeRoom(boxes) {
    const leaving = [...boxes].filter(([{ stays }]) => !stays);
    const isGoing = new Set(leaving.map(([{ name }]) => name.id));
    const there = [];
    for (const [shown, box] of boxes) {
      if (!shown.stays) continue;
      shown.waits =
        shown.alpha === 0 &&
        (isGoing.has(shown.name.id) || leaving.some(([, other]) => overlap(box, other)));
      if (!shown.waits) there.push(box);
    }
    for (const [shown, box] of leaving)
      if (there.some((other) => overlap(box, other))) boxes.delete(shown);
      else there.push(box);
  }
  renderLeader(dot, box) {
    const { paint, ink } = this;
    const { ax, ay, bx, by } = leader(dot, box);
    paint.strokeStyle = ink.quiet;
    paint.lineWidth = 1;
    paint.beginPath();
    paint.moveTo(ax, ay);
    paint.lineTo(bx, by);
    paint.stroke();
  }
  namesOnTheMap(dots, isMoving) {
    const wishes = [];
    const forms = /* @__PURE__ */ new Map();
    const where = (isMoving ? [] : [...this.stars.values()].map((star) => this.where(star))).reduce(
      (sum, { x, y }) => sum + x * 7 + y,
      0,
    );
    const { rest } = this;
    const isSame = !isMoving && rest?.where === where;
    const before = isSame
      ? rest.places
      : new Map(
          [...this.names.values()].flatMap(({ name, stays }) => (stays ? [[name.id, name]] : [])),
        );
    this.pictures++;
    for (const [i, { dot, rank }] of this.byImportance(dots).entries()) {
      const { mark, x, y, r } = dot;
      const kind = KINDS[rank];
      const groups = kind === "calm" ? GROUPS.calm : GROUPS.others;
      if (isMoving && !before.has(mark.id) && (i + this.pictures) % groups) continue;
      const reach = r + (mark.needs ? 5 : 0) + (kind === "chosen" ? 5 : 0);
      const [first, ...shorter] = this.formsOf(mark, kind);
      forms.set(mark.id, [first, ...shorter]);
      const vague = forms.get(mark.id).findIndex(({ lines }) => isLikeAnother(lines, mark.shared));
      wishes.push({
        id: mark.id,
        x,
        y,
        r: reach,
        w: first.w,
        h: first.h,
        kind,
        shorter,
        vague: vague > 0 ? vague : void 0,
      });
    }
    const inView = [...dots.values()].filter((dot) => this.isInView(dot));
    const threads = [];
    for (const { mark, x, y, alpha } of inView) {
      if (alpha <= 0.3) continue;
      const twin = mark.twin && mark.id < mark.twin && dots.get(mark.twin);
      if (twin)
        threads.push({
          from: mark.id,
          to: twin.mark.id,
          isPair: true,
          ax: x,
          ay: y,
          bx: twin.x,
          by: twin.y,
        });
      mark.on.forEach((star, i) => {
        const to = dots.get(star);
        if (to && (i === 0 || mark.id === this.look.selected))
          threads.push({
            from: mark.id,
            to: star,
            ax: x,
            ay: y,
            bx: to.x,
            by: to.y,
          });
      });
    }
    if (!isMoving) this.missed = /* @__PURE__ */ new Map();
    const free = this.free;
    const labels = placeLabels(wishes, {
      dots: inView.flatMap(({ mark, x, y, r, alpha }) => {
        const isBig = isLarge(mark) && this.stars.get(mark.id).big > 0.5;
        if (alpha <= 0.3 && !isBig) return [];
        const kept = isBig || this.isChosen(mark.id);
        return [
          {
            id: mark.id,
            x,
            y,
            r: mark.needs ? r + 5 : r,
            kept,
          },
        ];
      }),
      threads,
      controls: this.controls,
      most: MOST_NAMES,
      missed: this.missed,
      isMoving,
      isSame,
      area: grow(free, -13),
      before,
    });
    if (!isMoving && !isSame) {
      const places = new Map(labels.map((label) => [label.id, label]));
      this.rest = {
        where,
        places,
      };
    }
    return labels.map(({ x, y, w, h, ...place }) => {
      const { id, form } = place;
      const dot = dots.get(id);
      const { lines } = forms.get(id)[form] ?? forms.get(id)[0];
      return {
        ...place,
        dx: x - dot.x,
        dy: y - dot.y,
        w,
        h,
        lines,
      };
    });
  }
  /** How a name can be written, the longest first. One word of a sentence says nothing. */
  formsOf(mark, kind) {
    const forms = FORMS[isLarge(mark) ? "large" : "small"];
    return (this.width < PHONE ? forms.slice(-2) : kind === "calm" ? forms.slice(0, 1) : forms)
      .map(({ widest, lines: most }) => {
        const { lines, w } = this.wrap(mark, widest, most);
        return {
          lines,
          w,
          h: lines.length * lineHeight(mark),
        };
      })
      .filter(({ lines }, i) => !i || lines.length > 1 || lines[0].includes(" "));
  }
  isChosen(id) {
    return id === this.look.selected || id === this.pointed;
  }
  namesOfRows(dots) {
    const names = [];
    for (const [id, { side, width, lines: most }] of this.spots) {
      const mark = id === MORE ? this.moreDot().mark : dots.get(id)?.mark;
      if (!mark) continue;
      const { lines, w } = this.wrap(mark, width, most);
      const h = lines.length * lineHeight(mark);
      const dy = side ? -h / 2 : mark.size + 8;
      const gap = 14 + (mark.needs && this.isChosen(id) ? 5 : 0);
      const dx = side === "right" ? gap : side === "left" ? -gap - w : -w / 2;
      names.push({
        id,
        dx,
        dy,
        w,
        h,
        lines,
        side: side ?? "below",
        farther: 0,
        over: 0,
        form: 0,
      });
    }
    return names;
  }
  /** The last row says how many more there are. */
  moreDot() {
    const { x, y } = this.spots.get(MORE) ?? {
      x: -1e3,
      y: 0,
    };
    const name = this.more ? `and ${this.more} more` : "back to the first ones";
    return {
      mark: {
        shared: 0,
        hint: "",
        size: 0,
        bright: 1,
        needs: false,
        twin: null,
        on: [],
        notes: 0,
        id: MORE,
        kind: "note",
        name,
      },
      x,
      y,
      r: 1,
      alpha: 1,
      glow: 0,
    };
  }
  font(mark) {
    if (!isLarge(mark)) return `450 ${this.spots.size ? 13.5 : 13}px ${NAME_FONT}`;
    const more = this.free.w < NARROW ? 1 : 3;
    return `600 ${(13 + Math.min(more, mark.size / 5)).toFixed(1)}px ${NAME_FONT}`;
  }
  wrap(mark, widest, lines) {
    const font = this.font(mark);
    const key = `${font}|${Math.round(widest)}|${lines}|${mark.shared}|${mark.name}`;
    let known = this.wrapped.get(key);
    if (!known) {
      this.paint.font = font;
      const width = (text) => this.paint.measureText(text).width;
      const broken = balance(mark.name, widest, lines, width, mark.shared);
      known = {
        lines: broken,
        w: Math.ceil(Math.max(...broken.map(width))),
      };
      if (this.wrapped.size > 4e3) this.wrapped.clear();
      this.wrapped.set(key, known);
    }
    return known;
  }
  /** Which stars may have a name now, the most important first. */
  byImportance(dots) {
    const left = {
      needs: this.early,
      found: this.early,
    };
    const isPhone = this.width < PHONE;
    const rank = (dot) => {
      const { mark, alpha } = dot;
      const { id } = mark;
      if (this.isChosen(id)) return 0;
      if (this.isUnderButtons(dot) || this.isCut(dot)) return 1e400;
      if (!isLarge(mark) && this.change < 1) return 1e400;
      if (isLarge(mark)) return this.stars.get(id).big > 0.5 ? 1 : 1e400;
      if (mark.kind === "session" || alpha < 0.5) return 1e400;
      const isFound = this.best.has(id) || this.near?.has(id);
      if (this.look.lit && !isFound && !this.look.lit.has(id)) return 1e400;
      if (mark.needs) return left.needs-- > 0 ? (mark.twin ? 2 : 3) : 1e400;
      if (isFound) return left.found-- > 0 ? 4 : 5;
      return isPhone ? 1e400 : 5;
    };
    const { x, y, w, h } = this.free;
    return [...dots.values()]
      .map((dot) => ({
        dot,
        rank: rank(dot),
        place: this.stars.get(dot.mark.id).rank,
      }))
      .filter(
        ({ dot, rank }) => rank < 1e400 && dot.x > x && dot.x < x + w && dot.y > y && dot.y < y + h,
      )
      .sort((a, b) => a.rank - b.rank || a.place - b.place);
  }
  destroy() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.width = 0;
  }
};
/** By the rank of `byImportance`. */
const KINDS = ["chosen", "large", "disagrees", "waits", "found", "calm"];
/** The row below the last one that has room. */
const MORE = "more";
const lineHeight = (mark) => (isLarge(mark) ? 18 : 16);
function isSame(a, b) {
  return (
    a.size === b.size && [...a].every(([id, { x, y }]) => b.get(id)?.x === x && b.get(id)?.y === y)
  );
}
export { Sky };
