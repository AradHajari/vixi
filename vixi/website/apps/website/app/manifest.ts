import type { MetadataRoute } from "next";
import { BRAND } from "@vixi/ui/lib/brand";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Vixi AI",
    short_name: "Vixi AI",
    description: BRAND.oneLiner,
    start_url: "/app",
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#0b0b10",
    icons: [
      { src: "/brand/tavix-app-icon.svg", type: "image/svg+xml", sizes: "any" },
      { src: "/icon-192.png", type: "image/png", sizes: "192x192" },
      { src: "/icon-512.png", type: "image/png", sizes: "512x512" },
      { src: "/icon-maskable-512.png", type: "image/png", sizes: "512x512", purpose: "maskable" },
    ],
  };
}
