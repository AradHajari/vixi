import { z } from "zod";

// Self-hosted mode: server discovery, first-run setup and the owner's settings. See services/control/src/routes/self-hosted.ts.

export const Edition = z.enum(["cloud", "self-hosted"]);
export type Edition = z.infer<typeof Edition>;

/** Who may create an account after the owner: nobody, people with an invite, or anyone. */
export const RegistrationMode = z.enum(["single-user", "invite-only", "open"]);
export type RegistrationMode = z.infer<typeof RegistrationMode>;

/** `GET <origin>/.well-known/vixi.json`: public, so a client can find a server's endpoints from its address alone. */
export const VixiDiscovery = z.object({
  service: z.literal("vixi"),
  edition: Edition,
  version: z.string(),
  apiUrl: z.string(),
  /** `wss://` or `ws://`. */
  edgeUrl: z.string(),
  webUrl: z.string(),
  registrationMode: RegistrationMode,
  needsSetup: z.boolean(),
});
export type VixiDiscovery = z.infer<typeof VixiDiscovery>;

export const LlmProvider = z.enum(["openai", "anthropic", "gemini", "openrouter", "ollama"]);
export type LlmProvider = z.infer<typeof LlmProvider>;

export const LlmProviderInput = z.object({
  provider: LlmProvider,
  apiKey: z.string().min(1).max(500).optional(),
  baseUrl: z.url({ protocol: /^https?$/ }).max(500).optional(),
  model: z.string().min(1).max(200).optional(),
});
export type LlmProviderInput = z.infer<typeof LlmProviderInput>;

/** What the owner sees about a provider. Never carries the key. */
export const LlmProviderStatus = z.object({
  provider: LlmProvider,
  configured: z.boolean(),
  source: z.enum(["env", "settings"]),
  baseUrl: z.string().optional(),
  model: z.string().optional(),
});
export type LlmProviderStatus = z.infer<typeof LlmProviderStatus>;

export const SetupInitRequest = z.object({
  setupToken: z.string().min(1).max(500),
  email: z.email().max(254),
  password: z.string().min(8).max(200),
  name: z.string().min(1).max(100).optional(),
  registrationMode: RegistrationMode,
  llm: LlmProviderInput.optional(),
  /** The signing-in device (DeviceInfo), as on every sign-in. Required: the session in the answer is bound to its key. */
  device: z.object({ name: z.string().min(1).max(80), platform: z.enum(["ios", "android", "web", "desktop"]), publicKey: z.string() }),
});
export type SetupInitRequest = z.infer<typeof SetupInitRequest>;

export const SelfHostedSettings = z.object({
  registrationMode: RegistrationMode,
  llm: z.array(LlmProviderStatus),
});
export type SelfHostedSettings = z.infer<typeof SelfHostedSettings>;

export const SelfHostedSettingsPatch = z.object({
  registrationMode: RegistrationMode.optional(),
  llm: LlmProviderInput.optional(),
});
export type SelfHostedSettingsPatch = z.infer<typeof SelfHostedSettingsPatch>;

export const SelfHostedUser = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string().optional(),
  role: z.enum(["owner", "member"]),
  createdAt: z.string(),
});
export type SelfHostedUser = z.infer<typeof SelfHostedUser>;
