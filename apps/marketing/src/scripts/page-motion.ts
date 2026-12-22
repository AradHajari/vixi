import { applyTheme, THEME_KEY } from "../ui/theme";

const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Adds `is-in` the first time an element shows, or at once if it is already scrolled past. */
function showOnce(selector: string, options: IntersectionObserverInit) {
  const elements = document.querySelectorAll(selector);
  if (still) {
    for (const element of elements) element.classList.add("is-in");
    return;
  }
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting && entry.boundingClientRect.bottom > 0) continue;
      entry.target.classList.add("is-in");
      observer.unobserve(entry.target);
    }
  }, options);
  for (const element of elements) observer.observe(element);
}

/** Snap-scrolling card rows with previous and next buttons (`components/landing/gallery.tsx`). */
function wireGallery(gallery: HTMLElement) {
  const row = gallery.querySelector<HTMLElement>("[data-gallery-row]");
  const previous = gallery.querySelector<HTMLButtonElement>("[data-gallery-step='-1']");
  const next = gallery.querySelector<HTMLButtonElement>("[data-gallery-step='1']");
  if (!row || !previous || !next) return;
  const update = () => {
    previous.disabled = row.scrollLeft < 8;
    next.disabled = row.scrollLeft + row.clientWidth > row.scrollWidth - 8;
  };
  const step = (direction: number) => {
    const card = row.firstElementChild as HTMLElement | null;
    const distance = (card?.offsetWidth ?? row.clientWidth * 0.8) + 20;
    row.scrollBy({ left: direction * distance, behavior: still ? "auto" : "smooth" });
  };
  previous.addEventListener("click", () => step(-1));
  next.addEventListener("click", () => step(1));
  row.addEventListener("scroll", update, { passive: true });
  new ResizeObserver(update).observe(row);
}

/** A looping video that loads near the viewport, plays while visible, and can be paused. */
function wireVideo(video: HTMLVideoElement) {
  const button = video.parentElement?.querySelector<HTMLButtonElement>("[data-video-toggle]");
  let paused = still;
  const observer = new IntersectionObserver(
    ([entry]) => {
      if (entry?.isIntersecting && !paused) void video.play().catch(() => {});
      else video.pause();
    },
    { threshold: 0.4 },
  );
  const nearby = new IntersectionObserver(
    ([entry]) => {
      if (!entry?.isIntersecting) return;
      if (video.dataset.poster) video.poster = video.dataset.poster;
      nearby.disconnect();
    },
    { rootMargin: "600px" },
  );
  nearby.observe(video);
  observer.observe(video);
  if (!button) return;
  const label = () => {
    button.dataset.paused = String(paused);
    button.setAttribute(
      "aria-label",
      (paused ? button.dataset.playLabel : button.dataset.pauseLabel) ?? "",
    );
  };
  label();
  button.addEventListener("click", () => {
    paused = !paused;
    if (paused) video.pause();
    else void video.play().catch(() => {});
    label();
  });
}

function wireCopyButton(button: HTMLButtonElement) {
  const label = button.querySelector<HTMLElement>("[data-copy-label]") ?? button;
  const idle = label.textContent;
  let timer = 0;
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(button.dataset.copy ?? "");
    } catch {
      return;
    }
    label.textContent = button.dataset.copied ?? idle;
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      label.textContent = idle;
    }, 1600);
  });
}

document.documentElement.dataset.motion = still ? "still" : "on";
showOnce(".reveal, .reveal-inner", { rootMargin: "0px 0px 6% 0px" });
showOnce(".ev", { threshold: 0.6 });
for (const gallery of document.querySelectorAll<HTMLElement>("[data-gallery]"))
  wireGallery(gallery);
for (const video of document.querySelectorAll<HTMLVideoElement>("video[data-in-view]"))
  wireVideo(video);
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-copy]"))
  wireCopyButton(button);

matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (event) => {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(THEME_KEY);
  } catch {}
  if (!saved) document.documentElement.dataset.theme = event.matches ? "dark" : "light";
});
addEventListener("storage", (event) => {
  if (event.key !== THEME_KEY) return;
  if (event.newValue === "light" || event.newValue === "dark") applyTheme(event.newValue);
});
