/**
 * LiteLLM admin client (master key). Only server processes (web and provisioner) hold the master
 * key; agents and desktops get a per-user virtual key, limited to the plan models and a daily budget.
 */

export interface KeySettings {
  alias: string;
  userId: string;
  plan: string;
  models: readonly string[];
  dailyUsd: number;
}

export interface ModelKeyAdmin {
  generate(s: KeySettings): Promise<string>;
  update(key: string, s: KeySettings): Promise<void>;
  /** Delete by alias; deleting a missing key is not an error. */
  deleteByAlias(alias: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

export class LiteLLMError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class LiteLLMAdmin implements ModelKeyAdmin {
  constructor(
    private readonly baseUrl: string,
    private readonly masterKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetchImpl(new URL(path, this.baseUrl), {
      method,
      headers: { authorization: `Bearer ${this.masterKey}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    if (!res.ok) throw new LiteLLMError(res.status, `LiteLLM ${method} ${path} answered ${res.status}: ${text.slice(0, 300)}`);
    return (text ? JSON.parse(text) : {}) as T;
  }

  private body(s: KeySettings) {
    return {
      key_alias: s.alias,
      user_id: s.userId,
      models: [...s.models],
      max_budget: s.dailyUsd,
      budget_duration: "1d",
      metadata: { vixi_user_id: s.userId, vixi_plan: s.plan },
    };
  }

  async generate(s: KeySettings): Promise<string> {
    const out = await this.call<{ key?: string }>("POST", "/key/generate", this.body(s));
    if (!out.key) throw new LiteLLMError(500, "LiteLLM /key/generate returned no key");
    return out.key;
  }

  async update(key: string, s: KeySettings): Promise<void> {
    await this.call("POST", "/key/update", { key, ...this.body(s) });
  }

  async deleteByAlias(alias: string): Promise<void> {
    try {
      await this.call("POST", "/key/delete", { key_aliases: [alias] });
    } catch (err) {
      if (err instanceof LiteLLMError && (err.status === 404 || err.status === 400)) return;
      throw err;
    }
  }

  async exists(key: string): Promise<boolean> {
    try {
      await this.call("GET", `/key/info?key=${encodeURIComponent(key)}`);
      return true;
    } catch (err) {
      if (err instanceof LiteLLMError && (err.status === 404 || err.status === 400 || err.status === 401)) return false;
      throw err;
    }
  }
}
