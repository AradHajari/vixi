import { describe, expect, it } from 'vitest'

import { vixiCliCommands } from './vixi-cli-commands'

describe('vixiCliCommands', () => {
  it('keeps only the vixi commands, never hermes ones', () => {
    const bin = '/Applications/Vixi.app/Contents/Resources/agent-payload/bin'
    const commands = {
      hermes: `${bin}/hermes`,
      'hermes-acp': `${bin}/hermes-acp`,
      vixi: `${bin}/vixi`,
      'vixi-acp': `${bin}/vixi-acp`,
      vixiish: `${bin}/vixiish`
    }

    expect(vixiCliCommands(commands)).toEqual({ vixi: `${bin}/vixi`, 'vixi-acp': `${bin}/vixi-acp` })
  })
})
