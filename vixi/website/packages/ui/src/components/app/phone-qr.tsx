"use client";
import { appOrigin } from "../../platform/host";
// A QR code that opens Vixi AI on a phone (same sign-in page as this browser). Inline generator: @hermes/client/qr.
import { useEffect, useState } from "react";
import { useT } from "../i18n/provider";
import { qrMatrix } from "@hermes/client/qr";
import "./live/live.css";

export function PhoneQr({ path = "/app", size = 132 }: { path?: string; size?: number }) {
  const t = useT("app.phoneQr");
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => setUrl(`${appOrigin()}${path}`), [path]);
  if (!url) return <div className="dv-qr" aria-hidden><div style={{ width: size, height: size }} /></div>;
  const q = qrMatrix(url);
  return (
    <span className="dv-qr vx-fade">
      <svg viewBox={`0 0 ${q.viewBox} ${q.viewBox}`} width={size} height={size} role="img" aria-label={t("label", { url })} data-testid="phone-qr" data-qr={url} shapeRendering="crispEdges">
        <rect width={q.viewBox} height={q.viewBox} fill="#fff" />
        <path d={q.path} fill="#000" />
      </svg>
    </span>
  );
}
