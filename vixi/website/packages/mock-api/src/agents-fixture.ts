// Ids shared by the mock's todo/automation fixtures (time.ts) and its agents (user-agents.ts), so a seeded task or routine
// points at an agent that exists. docs/AGENTS.md.
export const MOCK_AGENTS = {
  scout: { id: "agent_scout", name: "Scout", emoji: "🔭", role: "Watches my inbox and flags what needs me" },
  ledger: { id: "agent_ledger", name: "Ledger", emoji: "📒", role: "Keeps my bills and subscriptions in order" },
  atlas: { id: "agent_atlas", name: "Atlas", emoji: "🧭", role: "Plans trips and bookings" },
} as const;
