// oxlint-disable effecttsgo/node-builtin-import -- standalone module with no Effect runtime, like the package's CLI and core
import * as NodeFSP from "node:fs/promises";

const CHUNK = 1 << 20;
/** Longer lines are tool output or inline images, never something the user typed. */
const MAX_LINE = 4 << 20;

/**
 * Complete newline-terminated lines of `path` between two byte offsets, opened read-only. Returns
 * the offset just past the last complete line, where a later read of a growing file resumes.
 */
export const readLines = async (
  path: string,
  range: { readonly start: number; readonly end: number },
  onLine: (line: Buffer) => void,
): Promise<number> => {
  const file = await NodeFSP.open(path, "r");
  try {
    let consumed = range.start;
    let position = range.start;
    let pending: Array<Buffer> = [];
    let pendingSize = 0;
    while (position < range.end) {
      const buffer = Buffer.allocUnsafe(Math.min(CHUNK, range.end - position));
      const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) break;
      const chunk = buffer.subarray(0, bytesRead);
      let from = 0;
      for (let at = chunk.indexOf(10); at >= 0; at = chunk.indexOf(10, from)) {
        const tail = chunk.subarray(from, at);
        if (pendingSize + tail.length <= MAX_LINE) {
          onLine(pending.length === 0 ? tail : Buffer.concat([...pending, tail]));
        }
        pending = [];
        pendingSize = 0;
        from = at + 1;
        consumed = position + from;
      }
      const rest = chunk.subarray(from);
      pendingSize += rest.length;
      if (pendingSize <= MAX_LINE) pending.push(rest);
      else pending = [];
      position += bytesRead;
    }
    return consumed;
  } finally {
    await file.close();
  }
};
