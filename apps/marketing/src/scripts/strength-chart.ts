import { YEAR, strengthChart } from "../lib/strength";

for (const chart of document.querySelectorAll<HTMLElement>("[data-strength-chart]")) {
  const plot = chart.querySelector<SVGSVGElement>("[data-plot]")!;
  const presets = [...chart.querySelectorAll<HTMLButtonElement>("[data-days]")];
  const paths = (["curve", "area", "marks"] as const).map(
    (name) => [name, chart.querySelector(`[data-${name}]`)!] as const,
  );
  const sum = chart.querySelector("[data-sum]")!;
  let mentions = presets
    .find((preset) => preset.ariaPressed === "true")!
    .dataset.days!.split(",")
    .map(Number);

  const show = (days: number[], pressed?: HTMLButtonElement) => {
    mentions = days;
    const drawn = strengthChart(mentions);
    for (const [name, path] of paths) path.setAttribute("d", drawn[name]);
    sum.textContent = drawn.sum;
    for (const preset of presets) preset.setAttribute("aria-pressed", String(preset === pressed));
  };
  for (const preset of presets)
    preset.addEventListener("click", () =>
      show(preset.dataset.days!.split(",").map(Number), preset),
    );
  plot.addEventListener("click", (event) => {
    const box = plot.getBoundingClientRect();
    show([...mentions, ((event.clientX - box.left) / box.width) * YEAR]);
  });
}
