export interface Mark {
  id: string;
  kind: "project" | "subject" | "note" | "session";
  name: string;
  shared: number;
  hint: string;
  size: number;
  bright: number;
  needs: boolean;
  twin: string | null;
  on: string[];
  notes: number;
}

/** The part of Nightbook's map that this site uses. */
export class Sky {
  constructor(
    canvas: HTMLCanvasElement,
    told: {
      point: (at: { mark: Mark } | null) => void;
      pick: (mark: Mark | null) => void;
      moved: () => void;
    },
    hasCaption: boolean,
  );
  readonly pointedMark: Mark | null;
  setTheme(theme: "dark" | "light", sky: string): void;
  setStill(still: boolean): void;
  setFontsReady(): void;
  setCovered(covered: { left: number; right: number; top: number; bottom: number }): void;
  setLook(look: { selected: string | null; lit: null; open: string | null }): void;
  show(
    graph: { large: Mark[]; small: Mark[] },
    places: Record<string, readonly number[]>,
    talks: Mark[],
    filling: boolean,
  ): void;
  resize(width: number, height: number, density: number): void;
  hover(x: number, y: number): void;
  click(x: number, y: number, isTouch?: boolean): void;
  pick(mark: Mark | null): void;
  point(mark: Mark | null): void;
  step(dx: number, dy: number): Mark | null;
}
