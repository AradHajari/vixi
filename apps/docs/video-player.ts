import { wireDemoPlayer } from "../marketing/src/lib/demo-player";

/** How long the controls stay over a playing video once the pointer rests. A finger needs time to reach them. */
const REST_MS = 700;
const TOUCH_REST_MS = 1600;

const PLAY =
  '<path class="play" d="M4 2.4v11.2a.6.6 0 0 0 .92.5l8.6-5.6a.6.6 0 0 0 0-1L4.92 1.9A.6.6 0 0 0 4 2.4z"/>';
const CONTROLS = `
  <button type="button" class="demo-video-start" tabindex="-1" aria-hidden="true">
    <svg viewBox="0 0 16 16" fill="currentColor">${PLAY}</svg>
  </button>
  <div class="demo-video-bar" hidden>
    <button type="button" data-play aria-label="Play">
      <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">${PLAY}<path class="pause" d="M3.5 2h3v12h-3zM9.5 2h3v12h-3z"/></svg>
    </button>
    <input type="range" min="0" max="1" step="any" value="0" aria-label="Position">
    <output>0:00</output>
    <button type="button" data-speed aria-label="Speed, 1×">1×</button>
    <button type="button" data-full aria-label="Full screen">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4"/></svg>
    </button>
  </div>`;

function fadeWhenIdle(player: HTMLElement, video: HTMLVideoElement) {
  let timer = 0;
  const rest = () => player.toggleAttribute("data-idle", !video.paused);
  const wake = (event: Event) => {
    const touch = event instanceof PointerEvent && event.pointerType !== "mouse";
    clearTimeout(timer);
    player.removeAttribute("data-idle");
    if (!video.paused) timer = window.setTimeout(rest, touch ? TOUCH_REST_MS : REST_MS);
  };
  for (const name of ["pointermove", "input", "keydown", "focusin"])
    player.addEventListener(name, wake);
  for (const name of ["play", "pause", "ended"]) video.addEventListener(name, wake);
  player.addEventListener("pointerleave", (event) => {
    // Lifting a finger counts as leaving too.
    if (event.pointerType !== "mouse") return;
    clearTimeout(timer);
    rest();
  });

  // On a touch screen the first tap brings the controls back; only the next one pauses.
  let onlyWake = false;
  player.addEventListener("pointerdown", (event) => {
    onlyWake = event.pointerType !== "mouse" && player.hasAttribute("data-idle");
    wake(event);
  });
  player.addEventListener(
    "click",
    (event) => {
      if (onlyWake) event.stopPropagation();
      onlyWake = false;
    },
    { capture: true },
  );
}

function upgrade() {
  for (const video of document.querySelectorAll<HTMLVideoElement>("video[data-demo]")) {
    video.removeAttribute("data-demo");
    const player = document.createElement("div");
    player.className = "demo-video";
    video.replaceWith(player);
    player.append(video);
    player.insertAdjacentHTML("beforeend", CONTROLS);
    fadeWhenIdle(player, video);
    wireDemoPlayer(player);
    player.querySelector(".demo-video-start")?.addEventListener("click", () => void video.play());
  }
}

// Blume swaps pages in place, so this runs again after each one.
document.addEventListener("astro:page-load", upgrade);
upgrade();
