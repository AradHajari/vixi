// Vixi: the bundled commands the app puts on PATH (~/.local/bin). Only its own `vixi*` commands: a `hermes`
// link would run on a Hermes install's home (~/.hermes) and could shadow the user's own Hermes.
// vixi/UPSTREAM-EDITS.md (main.ts call site).
import path from 'node:path'

const VIXI_COMMAND = /^vixi(?:[-.]|$)/i

export function vixiCliCommands(commands: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(commands).filter(([, source]) => VIXI_COMMAND.test(path.basename(source))))
}
