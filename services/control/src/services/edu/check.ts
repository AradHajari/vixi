// Server-side answer checking (contract §2.1): the shared implementation from `@hermes/client/edu`, so the instant
// check in the clients and the authoritative check here agree. `short` answers return `needsJudge` (model judge).
export {
  checkAnswer, type CheckResult, expectedText, mathEquivalent, mathListEquivalent, normalizeText, parseNumber, sameText,
} from "@hermes/client/edu";
