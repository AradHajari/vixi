export interface Mark {
  id: string;
  kind: "project" | "note" | "more" | "session";
  x: number;
  y: number;
  size: number;
  name: string;
  hint: string;
  needs: boolean;
  bright: number;
  thread: string | null;
  twin: string | null;
  project: string | null;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The part of Nightbook's map that this site uses. */
export class Sky {
  constructor(
    canvas: HTMLCanvasElement,
    told: { point: (at: { mark: Mark } | null) => void; pick: (mark: Mark | null) => void },
  );
  readonly pointedMark: Mark | null;
  setTheme(theme: "dark" | "light", sky: string): void;
  setStill(still: boolean): void;
  setFontsReady(): void;
  setCovered(covered: { left: number; right: number; top: number; bottom: number }): void;
  setLook(look: { selected: string | null; lit: ReadonlySet<string> | null }): void;
  show(scene: { marks: Mark[]; bounds: Box; ring: null; places: object }, filling: boolean): void;
  resize(width: number, height: number, density: number): void;
  hover(x: number, y: number): void;
  click(x: number, y: number): void;
  point(mark: Mark | null): void;
  step(dx: number, dy: number): Mark | null;
}
