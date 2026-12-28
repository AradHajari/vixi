import type { Mark } from "../lib/nightbook-sky";
import { currentTheme, subscribeToTheme } from "../ui/theme";

/** Nightbook's own map with made-up data. The page keeps the wheel and the finger: nothing here zooms or drags. */
async function drawMap(box: HTMLElement) {
  const [{ Sky }, { default: map }] = await Promise.all([
    import("../lib/nightbook-sky"),
    import("../data/nightbook-map.json"),
  ]);
  const canvas = box.querySelector("canvas")!;
  const said = box.querySelector<HTMLElement>("[data-said]")!;
  const legend = said.innerHTML;
  const marks = map.map((mark, i): Mark => ({
    shared: 0,
    needs: false,
    twin: null,
    on: [],
    notes: 0,
    ...mark,
    kind: mark.kind as Mark["kind"],
    id: String(i),
  }));
  const isLarge = ({ kind }: Mark) => kind !== "note";
  const [large, small] = [marks.filter(isLarge), marks.filter((mark) => !isLarge(mark))];
  let open: Mark | null = null;
  let picked: Mark | null = null;

  const say = (mark: Mark | null) => {
    if (!mark) {
      said.innerHTML = legend;
      return;
    }
    const name = document.createElement("strong");
    // A note is said whole: on the map its name can be cut.
    name.textContent = isLarge(mark) ? mark.name : mark.hint;
    said.replaceChildren(
      name,
      isLarge(mark) ? ` ${mark.hint}` : mark.needs ? " Waits for you." : "",
    );
  };
  const pick = (mark: Mark | null) => {
    if (!mark || isLarge(mark)) {
      open = mark?.id === open?.id ? null : mark;
      picked = null;
    } else {
      picked = mark.id === picked?.id ? null : mark;
      if (open && !mark.on.includes(open.id)) open = null;
    }
    sky.setLook({ selected: picked?.id ?? null, lit: null, open: open?.id ?? null });
    say(picked ?? open);
  };
  const sky = new Sky(
    canvas,
    { point: (at) => say(at?.mark ?? picked ?? open), pick, moved: () => {} },
    false,
  );

  const paint = () =>
    sky.setTheme(currentTheme(), getComputedStyle(box).getPropertyValue("--sky").trim());
  sky.setStill(matchMedia("(prefers-reduced-motion: reduce)").matches);
  paint();
  subscribeToTheme(paint);
  new ResizeObserver(() => {
    sky.setCovered({ left: 0, right: 0, top: 0, bottom: said.offsetHeight });
    sky.resize(canvas.clientWidth, canvas.clientHeight, devicePixelRatio);
  }).observe(canvas);
  const places = Object.fromEntries(map.map(({ at }, i) => [i, at]));
  sky.show({ large, small }, places, [], false);
  void document.fonts.ready.then(() => sky.setFontsReady());

  const at = (event: MouseEvent) => {
    const { left, top } = canvas.getBoundingClientRect();
    return [event.clientX - left, event.clientY - top] as const;
  };
  canvas.addEventListener("pointermove", (event) => {
    if (event.pointerType === "mouse") sky.hover(...at(event));
  });
  canvas.addEventListener("pointerleave", () => sky.point(null));
  canvas.addEventListener("click", (event) =>
    sky.click(...at(event), matchMedia("(pointer: coarse)").matches),
  );

  const steps: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };
  const keys = box.querySelector<HTMLElement>("[data-map-keys]")!;
  keys.addEventListener("keydown", (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const step = steps[event.key];
    if (step) sky.step(...step);
    else if (event.key === "Enter" && sky.pointedMark) sky.pick(sky.pointedMark);
    else if (event.key === "Escape") {
      if (picked ?? open) pick(null);
      sky.point(null);
    } else return;
    event.preventDefault();
  });
  keys.addEventListener("blur", () => sky.point(null));
}

const box = document.querySelector<HTMLElement>("[data-nightbook-map]");
if (box) {
  const near = new IntersectionObserver(
    ([entry]) => {
      if (!entry?.isIntersecting) return;
      near.disconnect();
      void drawMap(box);
    },
    { rootMargin: "400px" },
  );
  near.observe(box);
}
