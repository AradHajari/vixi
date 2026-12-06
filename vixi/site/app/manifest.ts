import type { MetadataRoute } from "next";

export const dynamic = "force-static";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Vixi AI",
    short_name: "Vixi",
    description: "Vixi is a personal AI agent from Vixi AI.",
    start_url: "/",
    display: "browser",
    background_color: "#FFFFFF",
    theme_color: "#0B0B10",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
