// A picked/pasted/dropped image as a report screenshot: longest side at most 1600 px, JPEG, under the server's base64 cap.
import { SCREENSHOT_MAX_B64 } from "./report-problem";

const MAX_SIDE = 1600;

/** Re-encodes any image the browser can decode; null when it can't be decoded or stays too large. */
export async function toReportImage(file: Blob): Promise<{ mime: "image/jpeg"; base64: string } | null> {
  if (!file.type.startsWith("image/")) return null;
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(file); } catch { return null; }
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height, 1));
    const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    const g = canvas.getContext("2d");
    if (!g) return null;
    g.fillStyle = "#fff"; // transparent PNG areas would turn black in a JPEG
    g.fillRect(0, 0, w, h);
    g.drawImage(bmp, 0, 0, w, h);
    for (let q = 0.82; q >= 0.4 - 1e-9; q -= 0.15) {
      const base64 = canvas.toDataURL("image/jpeg", q).split(",")[1] ?? "";
      if (base64 && base64.length <= SCREENSHOT_MAX_B64) return { mime: "image/jpeg", base64 };
    }
    return null;
  } finally { bmp.close(); }
}
