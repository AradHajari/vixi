import { wireDemoPlayer } from "../lib/demo-player";

for (const player of document.querySelectorAll<HTMLElement>("[data-demo-video]"))
  wireDemoPlayer(player);
