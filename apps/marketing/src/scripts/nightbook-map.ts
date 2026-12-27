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
  const marks = map.marks.map((mark, i): Mark => ({
    needs: false,
    bright: 1,
    thread: null,
    twin: null,
    project: mark.kind === "project" ? mark.name : null,
    ...mark,
    kind: mark.kind as Mark["kind"],
    id: String(i),
  }));
  let picked: Mark | null = null;

  const say = (mark: Mark | null) => {
    if (!mark) {
      said.innerHTML = legend;
      return;
    }
    const name = document.createElement("strong");
    name.textContent = mark.kind === "project" ? mark.name : (mark.project ?? "Everywhere");
    const text = mark.hint || `${mark.name}, folded to keep the map calm.`;
    said.replaceChildren(name, ` ${text}`, mark.needs ? " Waits for you." : "");
  };
  const pick = (mark: Mark | null) => {
    picked = mark?.id === picked?.id ? null : mark;
    const project = picked?.kind === "project" ? picked.project : null;
    const lit = project
      ? new Set(marks.filter((other) => other.project === project).map((other) => other.id))
      : null;
    sky.setLook({ selected: picked?.id ?? null, lit });
    say(picked);
  };
  const sky = new Sky(canvas, { point: (at) => say(at?.mark ?? picked), pick });

  const paint = () =>
    sky.setTheme(currentTheme(), getComputedStyle(box).getPropertyValue("--sky").trim());
  sky.setStill(matchMedia("(prefers-reduced-motion: reduce)").matches);
  paint();
  subscribeToTheme(paint);
  new ResizeObserver(() => {
    sky.setCovered({ left: 0, right: 0, top: 0, bottom: said.offsetHeight });
    sky.resize(canvas.clientWidth, canvas.clientHeight, devicePixelRatio);
  }).observe(canvas);
  sky.show({ marks, bounds: map.bounds, ring: null, places: {} }, false);
  void document.fonts.ready.then(() => sky.setFontsReady());

  const at = (event: MouseEvent) => {
    const { left, top } = canvas.getBoundingClientRect();
    return [event.clientX - left, event.clientY - top] as const;
  };
  canvas.addEventListener("pointermove", (event) => {
    if (event.pointerType === "mouse") sky.hover(...at(event));
  });
  canvas.addEventListener("pointerleave", () => sky.point(null));
  canvas.addEventListener("click", (event) => sky.click(...at(event)));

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
    else if (event.key === "Enter" && sky.pointedMark) pick(sky.pointedMark);
    else if (event.key === "Escape") {
      if (picked) pick(null);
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
