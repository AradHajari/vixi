// For upstream tests of a Nous surface that Vixi builds switch off: they keep exercising upstream's
// code with the switches on, while the Vixi defaults are covered by vixi/desktop/services.test.mjs and
// the src/vixi tests. Use:
//   vi.mock('@vixi/services', async real => (await import('@/vixi/testing')).nousServicesOn(await real()))
// The real module comes from the mock factory: importing '@vixi/services' here would wait on the mock.
import type * as Services from '@vixi/services'

type ServicesModule = typeof Services

export function nousServicesOn(module: unknown): ServicesModule {
  const real = module as ServicesModule
  const switches = Object.fromEntries(Object.keys(real.VIXI_SWITCHES).map(name => [name, true]))

  return { ...real, VIXI_SWITCHES: switches as unknown as ServicesModule['VIXI_SWITCHES'] }
}
