import type { VercelConfig } from "@vercel/config/v1";

export const config: VercelConfig = {
  git: {
    deploymentEnabled: false,
  },
  installCommand:
    "npm install -g vite-plus && vp exec -w -- env pnpm_config_store_dir=.pnpm-store vp install --filter '@t3tools/marketing...'",
  buildCommand: "vp run --filter @t3tools/marketing build",
  outputDirectory: "dist",
  trailingSlash: false,
  headers: [
    {
      source: "/install.sh",
      headers: [
        { key: "Content-Type", value: "text/x-shellscript; charset=utf-8" },
        { key: "Cache-Control", value: "public, max-age=300" },
      ],
    },
    {
      source: "/install.ps1",
      headers: [
        { key: "Content-Type", value: "text/plain; charset=utf-8" },
        { key: "Cache-Control", value: "public, max-age=300" },
      ],
    },
  ],
  redirects: [
    { source: "/app", destination: "https://web.tavix.dev", permanent: true },
    { source: "/mobile", destination: "/download#phone", permanent: false },
    // Addresses from earlier versions of the site.
    { source: "/downloads", destination: "/download", permanent: true },
    { source: "/privacy", destination: "/privacy-policy", permanent: true },
    { source: "/terms", destination: "/terms-of-service", permanent: true },
    { source: "/help", destination: "/support", permanent: true },
    { source: "/nightbook", destination: "/memory", permanent: true },
  ],
};
