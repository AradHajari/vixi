const SPEEDS = [1, 2, 4, 8];

const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

/** The last video started. Only one plays at a time. */
let current: HTMLVideoElement | undefined;

/** Makes a player's own controls work, in place of the browser's. The docs use it too (apps/docs/video-player.ts). */
export function wireDemoPlayer(player: HTMLElement) {
  const video = player.querySelector("video")!;
  const bar = player.querySelector<HTMLElement>(".demo-video-bar")!;
  const play = player.querySelector<HTMLButtonElement>("[data-play]")!;
  const speed = player.querySelector<HTMLButtonElement>("[data-speed]")!;
  const full = player.querySelector<HTMLButtonElement>("[data-full]")!;
  const position = player.querySelector("input")!;
  const time = player.querySelector("output")!;
  video.controls = false;
  bar.hidden = false;

  const show = () => {
    if (video.currentTime) player.dataset.started = "";
    const part = video.duration ? video.currentTime / video.duration : 0;
    position.value = String(part);
    position.style.setProperty("--done", `${part * 100}%`);
    position.setAttribute("aria-valuetext", clock(video.currentTime));
    time.textContent = video.duration
      ? `${clock(video.currentTime)} / ${clock(video.duration)}`
      : clock(0);
  };
  const toggle = () => {
    if (video.paused) void video.play();
    else video.pause();
  };
  const playing = () => {
    player.toggleAttribute("data-playing", !video.paused);
    play.setAttribute("aria-label", video.paused ? "Play" : "Pause");
  };

  video.addEventListener("play", () => {
    if (current !== video) current?.pause();
    current = video;
  });
  play.addEventListener("click", toggle);
  video.addEventListener("click", toggle);
  for (const name of ["play", "pause", "ended"]) video.addEventListener(name, playing);
  for (const name of ["timeupdate", "loadedmetadata", "seeked"]) video.addEventListener(name, show);
  position.addEventListener("input", () => {
    const part = Number(position.value);
    const seek = () => {
      video.currentTime = part * video.duration;
    };
    if (video.duration) {
      seek();
      return;
    }
    video.addEventListener("loadedmetadata", seek, { once: true });
    video.preload = "metadata";
  });
  speed.addEventListener("click", () => {
    video.playbackRate = SPEEDS[(SPEEDS.indexOf(video.playbackRate) + 1) % SPEEDS.length]!;
    speed.textContent = `${video.playbackRate}×`;
    speed.setAttribute("aria-label", `Speed, ${video.playbackRate}×`);
  });
  full.addEventListener("click", () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (player.requestFullscreen) void player.requestFullscreen();
    // iPhones show only a video itself in full screen, and only once it has started loading.
    else {
      const enter = () =>
        (
          video as HTMLVideoElement & { webkitEnterFullscreen?: () => void }
        ).webkitEnterFullscreen?.();
      if (video.readyState) enter();
      else {
        video.addEventListener("loadedmetadata", enter, { once: true });
        void video.play();
      }
    }
  });
}
