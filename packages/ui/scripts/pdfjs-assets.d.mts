export declare const PDFJS_ASSET_DIRS: string[];
export declare function pdfjsDist(): { root: string; version: string };
export declare function copyPdfjsAssets(destRoot: string): string;
/** Vite plugin (typed loosely so this package doesn't depend on vite). */
export declare function pdfjsAssets(): {
  name: string;
  configResolved(config: { root: string; build: { outDir: string } }): void;
  configureServer(server: { middlewares: { use(fn: (req: { url?: string }, res: unknown, next: () => void) => void): void } }): void;
  closeBundle(): void;
};
