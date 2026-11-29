// The instance's chat stream carries `approval.request` events written by the agent runtime. The server (here, the one
// place every client's stream passes through) shapes them once (@hermes/protocol shapeApprovalRequest): `sensitive` +
// `kind` so apps know when Allow needs Face ID / Touch ID, the real command on plugin cards, `auto_key` on Auto-mode cards,
// no permanent "always" where it would be unsafe, and a plain headline (`what`). Everything else is forwarded byte for
// byte; a frame is held back only when it arrives split across chunks. Never throws: on any doubt the original bytes go through.
import { shapeApprovalRequest } from "@hermes/protocol";

const MARKER = Buffer.from("approval.request");
const MAX_PENDING = 1024 * 1024;

function annotateFrame(frame: Buffer): Buffer {
  try {
    const text = frame.toString("utf8");
    const lines = text.split("\n");
    const eventLine = lines.find((l) => l.startsWith("event:"))?.slice(6).trim();
    const dataIdx = lines.findIndex((l) => l.startsWith("data:"));
    if (dataIdx < 0 || lines.filter((l) => l.startsWith("data:")).length !== 1) return frame;
    const cr = lines[dataIdx]!.endsWith("\r") ? "\r" : "";
    const o = JSON.parse(lines[dataIdx]!.slice(5).trim()) as Record<string, unknown>;
    if (!o || typeof o !== "object") return frame;
    if ((eventLine ?? String(o.type ?? o.event ?? "")) !== "approval.request") return frame;
    lines[dataIdx] = `data: ${JSON.stringify(shapeApprovalRequest(o))}${cr}`;
    return Buffer.from(lines.join("\n"), "utf8");
  } catch { return frame; }
}

/** Feed response chunks in; get the chunks to write out. `flush()` at the end of the stream returns what is left. */
export class ApprovalAnnotator {
  private pending: Buffer | null = null;

  push(chunk: Buffer): Buffer[] {
    const buf = this.pending ? Buffer.concat([this.pending, chunk]) : chunk;
    // Fast path: whole frames only and no approval in sight.
    const end = Math.max(buf.lastIndexOf("\n\n"), buf.lastIndexOf("\r\n\r\n") >= 0 ? buf.lastIndexOf("\r\n\r\n") + 2 : -1);
    if (end < 0) {
      if (buf.length > MAX_PENDING) { this.pending = null; return [buf]; }
      this.pending = buf;
      return [];
    }
    const head = buf.subarray(0, end + 2);
    const rest = buf.subarray(end + 2);
    this.pending = rest.length ? Buffer.from(rest) : null;
    if (head.indexOf(MARKER) < 0) return [head];
    // Re-frame only the frames that mention the event; separators are kept as they were.
    const out: Buffer[] = [];
    let from = 0;
    const s = head.toString("latin1"); // 1:1 byte mapping so indexes line up with the buffer
    const re = /\r?\n\r?\n/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) {
      const frame = head.subarray(from, m.index);
      out.push(frame.indexOf(MARKER) >= 0 ? annotateFrame(frame) : frame, head.subarray(m.index, m.index + m[0].length));
      from = m.index + m[0].length;
    }
    if (from < head.length) out.push(head.subarray(from));
    return [Buffer.concat(out)];
  }

  flush(): Buffer[] {
    const p = this.pending;
    this.pending = null;
    return p && p.length ? [p] : [];
  }
}
