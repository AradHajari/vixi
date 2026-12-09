export function platformDefaultHermesHome(
  home: string,
  env?: NodeJS.ProcessEnv,
  platform?: NodeJS.Platform,
): string

/** Vixi: the default home of a Hermes Agent install (protected, never used by Vixi). */
export function hermesInstallHome(home: string, env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): string

export function resolveDesktopUserData(defaultPath: string, env?: NodeJS.ProcessEnv): string

export interface HermesHomeOptions {
  home: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  directoryExists?: (directory: string) => boolean
  readWindowsHome?: () => string | null
  /** Vixi: a packaged app ignores an inherited HERMES_HOME outside its own home. */
  packaged?: boolean
}

export function resolveDesktopHermesHome(options: HermesHomeOptions): string
