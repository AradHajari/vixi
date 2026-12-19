/**
 * Optional dense vectors. Memory works fully without them (FTS5 + trigram + entity linker + PPR);
 * when an embedder is present, vectors are stored as symmetric int8 and scanned brute-force,
 * which needs no native SQLite vector extension.
 */
export interface EmbedAdapter {
  readonly model: string;
  readonly dim: number;
  readonly embed: (texts: ReadonlyArray<string>) => Promise<ReadonlyArray<Float32Array>>;
}

export interface QuantizedVector {
  readonly scale: number;
  readonly bytes: Int8Array;
}

/** L2-normalizes, then maps [-max, max] onto [-127, 127]. */
export const quantize = (vector: Float32Array): QuantizedVector => {
  let norm = 0;
  for (const value of vector) norm += value * value;
  norm = Math.sqrt(norm) || 1;
  let max = 0;
  for (const value of vector) max = Math.max(max, Math.abs(value / norm));
  const scale = max === 0 ? 1 : max / 127;
  const bytes = new Int8Array(vector.length);
  for (let index = 0; index < vector.length; index += 1) {
    bytes[index] = Math.round(vector[index]! / norm / scale);
  }
  return { scale, bytes };
};

/** Cosine of two quantized, pre-normalized vectors. */
export const cosineInt8 = (a: QuantizedVector, b: QuantizedVector): number => {
  const length = Math.min(a.bytes.length, b.bytes.length);
  let dot = 0;
  for (let index = 0; index < length; index += 1) dot += a.bytes[index]! * b.bytes[index]!;
  return dot * a.scale * b.scale;
};

export const fromBlob = (blob: Uint8Array, scale: number): QuantizedVector => ({
  scale,
  bytes: new Int8Array(blob.buffer, blob.byteOffset, blob.byteLength),
});

export const toBlob = (vector: QuantizedVector): Uint8Array =>
  new Uint8Array(vector.bytes.buffer, vector.bytes.byteOffset, vector.bytes.byteLength);
