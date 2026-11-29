// Errors of the Shopify engine. Tool calls turn them into `{ok:false, error:{code,message}}`; HTTP routes map them to HttpError.
export class ShopifyError extends Error {
  constructor(public code: string, message: string, public extra: Record<string, unknown> = {}) {
    super(message);
    this.name = "ShopifyError";
  }
}

/** `code` of any error that carries one (transport errors, ShopifyError). */
export const errorCode = (e: unknown): string | undefined =>
  e && typeof e === "object" && typeof (e as { code?: unknown }).code === "string" ? (e as { code: string }).code : undefined;
