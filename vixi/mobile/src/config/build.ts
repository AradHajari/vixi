import { resolveEnv, type EnvInput } from './env'

declare const __VIXI_BUILD__: EnvInput & { version: string }

/** The environment baked in at build time by vite.config.ts (same inputs as capacitor.config.ts). */
export const BUILD = __VIXI_BUILD__
export const ENV = resolveEnv(BUILD)
