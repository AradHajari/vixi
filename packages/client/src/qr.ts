// QR code geometry for the WhatsApp link screen: web draws it as <svg>, mobile with react-native-svg.
import QRCode from "qrcode";

export interface QrMatrix {
  /** Modules per side (without the quiet zone). */
  size: number;
  /** One SVG path (unit = 1 module, quiet zone of `margin` modules included) drawing every dark module. */
  path: string;
  /** viewBox side length: size + 2 * margin. */
  viewBox: number;
}

/** Pure-JS QR encoding (no canvas, no native module), so the same code runs in the browser and React Native. */
export function qrMatrix(text: string, margin = 2): QrMatrix {
  const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
  const size = qr.modules.size;
  const data = qr.modules.data;
  let path = "";
  for (let y = 0; y < size; y++) {
    let x = 0;
    while (x < size) {
      if (!data[y * size + x]) { x++; continue; }
      const start = x;
      while (x < size && data[y * size + x]) x++;
      path += `M${start + margin} ${y + margin}h${x - start}v1h${start - x}z`;
    }
  }
  return { size, path, viewBox: size + margin * 2 };
}
