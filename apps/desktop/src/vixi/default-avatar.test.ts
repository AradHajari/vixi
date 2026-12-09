import { describe, expect, it } from 'vitest'

import { resolvePortalAgentAvatar } from '@/store/portal-agent-avatar'

describe('default agent avatar', () => {
  it('flags only the default agent with nothing chosen', () => {
    expect(resolvePortalAgentAvatar('default', {}, {}).builtInDefault).toBe(true)
    expect(resolvePortalAgentAvatar('writer', {}, {}).builtInDefault).toBe(false)
    expect(resolvePortalAgentAvatar('default', { default: { index: 7 } }, {}).builtInDefault).toBe(false)
    expect(resolvePortalAgentAvatar('default', {}, {}, { image: 'data:image/png;base64,x' }).builtInDefault).toBe(false)
    expect(resolvePortalAgentAvatar('default', {}, {}, { shape: 'orb:12' }).builtInDefault).toBe(false)
  })
})
