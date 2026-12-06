import { Capacitor, CapacitorHttp, type HttpResponse } from '@capacitor/core'

/**
 * Requests to the Vixi API go through the native HTTP stack: the bootstrap runs on the app's
 * own origin (capacitor://localhost, https://localhost), so a WebView fetch would need CORS on
 * every API route. Bearer tokens never touch cookies here.
 */

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
    readonly headers: Record<string, string>,
  ) {
    super(`HTTP ${status}`)
    this.name = 'HttpError'
  }
}

/** Thrown when the request could not reach the server at all. */
export class NetworkError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : 'Network request failed')
    this.name = 'NetworkError'
  }
}

export interface Request {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  url: string
  headers?: Record<string, string>
  /** JSON body. */
  data?: unknown
  /** application/x-www-form-urlencoded body (OAuth token requests). */
  form?: Record<string, string>
  timeoutMs?: number
}

export interface Response {
  status: number
  data: unknown
  headers: Record<string, string>
}

function lowerHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(headers ?? {})) out[k.toLowerCase()] = v
  return out
}

function parseBody(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

export async function request(req: Request): Promise<Response> {
  const headers: Record<string, string> = { Accept: 'application/json', ...req.headers }
  if (req.form) headers['Content-Type'] = 'application/x-www-form-urlencoded'
  else if (req.data !== undefined) headers['Content-Type'] = 'application/json'
  let res: HttpResponse | Response
  try {
    if (Capacitor.isNativePlatform()) {
      res = await CapacitorHttp.request({
        method: req.method,
        url: req.url,
        headers,
        // Native encodes a plain object for the form content type.
        data: req.form ?? req.data,
        connectTimeout: req.timeoutMs ?? 15_000,
        readTimeout: req.timeoutMs ?? 30_000,
        responseType: 'text',
      })
    } else {
      const r = await fetch(req.url, {
        method: req.method,
        headers,
        body: req.form ? new URLSearchParams(req.form).toString() : req.data === undefined ? null : JSON.stringify(req.data),
        credentials: 'omit',
      })
      res = { status: r.status, data: await r.text(), headers: Object.fromEntries(r.headers.entries()) }
    }
  } catch (e) {
    throw new NetworkError(e)
  }
  const response: Response = { status: res.status, data: parseBody(res.data), headers: lowerHeaders(res.headers) }
  if (response.status >= 400) throw new HttpError(response.status, response.data, response.headers)
  return response
}
