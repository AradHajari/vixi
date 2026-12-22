import { assetFor, type DownloadId, fetchLatestRelease } from "../lib/releases";

interface UserAgentData {
  getHighEntropyValues(hints: string[]): Promise<{ architecture?: string }>;
}

const links = (id: DownloadId) =>
  document.querySelectorAll<HTMLAnchorElement>(`a[data-download="${id}"]`);

/** Chrome tells an Intel Mac apart. Other browsers do not, and get the Apple silicon build first. */
async function preferIntelMac() {
  const data = (navigator as Navigator & { userAgentData?: UserAgentData }).userAgentData;
  if (document.documentElement.dataset.os !== "mac" || !data) return;
  const { architecture } = await data.getHighEntropyValues(["architecture"]);
  if (architecture !== "x86") return;
  for (const link of document.querySelectorAll<HTMLAnchorElement>("[data-hero-download]"))
    if (link.dataset.download === "macArm") link.dataset.download = "macIntel";
}

/** Points each button at its file in the newest release. Until then they open the release page. */
async function fillDownloads() {
  await preferIntelMac().catch(() => {});
  const release = await fetchLatestRelease();
  const megabytes = new Intl.NumberFormat(document.documentElement.lang, {
    style: "unit",
    unit: "megabyte",
    maximumFractionDigits: 0,
  });
  for (const id of ["macArm", "macIntel", "windows", "linux", "linuxDeb", "android"] as const) {
    const asset = assetFor(release, id);
    if (!asset) continue;
    for (const link of links(id)) {
      link.href = asset.browser_download_url;
      const size = link.querySelector<HTMLElement>("[data-download-size]");
      if (size) size.textContent = ` · ${megabytes.format(asset.size / 1_000_000)}`;
    }
  }
  const version = document.querySelector<HTMLElement>("[data-version]");
  if (!version) return;
  const text = version.querySelector<HTMLElement>("[data-version-text]")!;
  text.textContent = (version.dataset.version ?? "").replace(
    "{version}",
    release.tag_name.replace(/^v/, ""),
  );
  version.querySelector<HTMLAnchorElement>("a")!.href = release.html_url;
  version.classList.remove("opacity-0");
}

void fillDownloads().catch(() => {});
