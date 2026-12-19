import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export interface ModelFile {
  /** Local file name inside the model directory. */
  readonly name: string;
  /** Path relative to the base URL. */
  readonly remote: string;
  readonly sha256: string;
  readonly size: number;
}

const hasExpectedSize = (path: string, size: number): boolean => {
  try {
    return NodeFS.statSync(path).size === size;
  } catch {
    return false;
  }
};

/** Files are verified once, when they are written; afterwards a size match counts as present. */
export const missingModelFiles = (
  dir: string,
  files: ReadonlyArray<ModelFile>,
): ReadonlyArray<ModelFile> =>
  files.filter((file) => !hasExpectedSize(NodePath.join(dir, file.name), file.size));

/**
 * Streams each missing file to `<name>.<pid>.partial`, checks its size and SHA-256, then renames
 * it into place. A mismatch deletes the partial file and throws, so nothing unverified is ever
 * loaded.
 */
export const downloadModelFiles = async (options: {
  readonly dir: string;
  readonly baseUrl: string;
  readonly files: ReadonlyArray<ModelFile>;
  readonly onProgress?: ((done: number, total: number) => void) | undefined;
}): Promise<void> => {
  const missing = missingModelFiles(options.dir, options.files);
  if (missing.length === 0) return;
  NodeFS.mkdirSync(options.dir, { recursive: true });
  const total = missing.reduce((sum, file) => sum + file.size, 0);
  let done = 0;
  for (const file of missing) {
    const target = NodePath.join(options.dir, file.name);
    const partial = `${target}.${process.pid}.partial`;
    const url = new URL(
      file.remote,
      options.baseUrl.endsWith("/") ? options.baseUrl : `${options.baseUrl}/`,
    );
    try {
      const response = await fetch(url, { redirect: "follow" });
      if (!response.ok || response.body === null) {
        throw new Error(`Downloading ${file.name} failed: HTTP ${response.status}.`);
      }
      const hash = NodeCrypto.createHash("sha256");
      const handle = await NodeFS.promises.open(partial, "w");
      let size = 0;
      try {
        for await (const chunk of response.body) {
          size += chunk.byteLength;
          if (size > file.size) throw new Error(`${file.name} is larger than expected.`);
          hash.update(chunk);
          await handle.write(chunk);
          done += chunk.byteLength;
          options.onProgress?.(done, total);
        }
        await handle.sync();
      } finally {
        await handle.close();
      }
      const digest = hash.digest("hex");
      if (size !== file.size || digest !== file.sha256) {
        throw new Error(
          `${file.name} failed verification (expected ${file.size} bytes, sha256 ${file.sha256}; got ${size} bytes, sha256 ${digest}).`,
        );
      }
      NodeFS.renameSync(partial, target);
    } catch (error) {
      NodeFS.rmSync(partial, { force: true });
      throw error;
    }
  }
};
