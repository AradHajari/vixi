// Vixi AI for Work mock data: the "Acme Robotics" demo org (40 people, 4 teams, 3 AI teammates), its documents and
// the canned answers the mock knowledge engine gives. Deterministic: no randomness, times relative to "now".
import type { SourceProvider, WorkflowNodeType as NodeType } from "@hermes/protocol";

/** A labelled draft graph (the mock's sentence → workflow compiler builds these, then converts them to protocol graphs). */
export interface FlowNode { id: string; type: NodeType; config: { label: string; [k: string]: unknown }; next: string[] }
export interface FlowGraph { nodes: FlowNode[] }
import type { Role } from "@hermes/protocol";

export interface FixturePerson { key: string; name: string; email: string; role: Role; team: "Sales" | "Eng" | "Finance" | "People" | "Leadership"; title: string }

const P = (key: string, name: string, team: FixturePerson["team"], title: string, role: Role = "member"): FixturePerson => ({
  key, name, team, title, role, email: `${name.toLowerCase().split(" ")[0]}.${name.toLowerCase().split(" ").slice(-1)[0]}@acme-robotics.com`,
});

/** 39 people; the signed-up user is the 40th. */
export const PEOPLE: FixturePerson[] = [
  P("alex", "Alex Morgan", "Leadership", "CEO", "owner"),
  P("maya", "Maya Goldberg", "Leadership", "COO", "admin"),
  P("sean", "Sean Murphy", "Leadership", "Head of Security", "security_admin"),
  P("julia", "Julia Weber", "Leadership", "Finance & billing admin", "billing_admin"),
  P("dana", "Dana Whitfield", "Sales", "VP Sales"),
  P("marcus", "Marcus Lee", "Sales", "Account executive"),
  P("sofia", "Sofia Alvarez", "Sales", "Account executive"),
  P("jordan", "Jordan Price", "Sales", "Sales engineer"),
  P("aisha", "Aisha Bello", "Sales", "SDR"),
  P("tom", "Tom Becker", "Sales", "Sales ops"),
  P("rina", "Rina Takahashi", "Sales", "Customer success"),
  P("leo", "Leo Martins", "Sales", "Partner (viewer)", "viewer"),
  P("grace", "Grace Okafor", "Sales", "Account executive"),
  P("sam", "Sam Patel", "Sales", "SDR"),
  P("ravi", "Ravi Kumar", "Eng", "CTO", "admin"),
  P("elena", "Elena Petrova", "Eng", "Engineering manager"),
  P("noah", "Noah Kim", "Eng", "Robotics engineer"),
  P("chen", "Chen Wei", "Eng", "Platform engineer"),
  P("fatima", "Fatima Zahra", "Eng", "Firmware engineer"),
  P("oliver", "Oliver Brown", "Eng", "SRE"),
  P("mateo", "Mateo Rossi", "Eng", "Perception engineer"),
  P("hannah", "Hannah Schmidt", "Eng", "QA lead"),
  P("kwame", "Kwame Mensah", "Eng", "Backend engineer"),
  P("isabel", "Isabel Costa", "Eng", "Product designer"),
  P("yuki", "Yuki Sato", "Eng", "Controls engineer"),
  P("ben", "Ben Carter", "Eng", "Data engineer"),
  P("lucas", "Lucas Dubois", "Eng", "Mobile engineer"),
  P("mia", "Mia Johansson", "Eng", "Product manager"),
  P("priya", "Priya Raman", "Finance", "Head of Finance"),
  P("daniel", "Daniel Novak", "Finance", "Controller"),
  P("emily", "Emily Chen", "Finance", "AP specialist"),
  P("omar", "Omar Haddad", "Finance", "FP&A analyst"),
  P("laura", "Laura Fischer", "Finance", "Payroll"),
  P("victor", "Victor Andersen", "Finance", "Procurement"),
  P("nora", "Nora Quinn", "People", "Head of People"),
  P("jamal", "Jamal Wright", "People", "IT & workplace"),
  P("chloe", "Chloe Martin", "People", "Recruiter"),
  P("ana", "Ana Silva", "People", "People partner"),
  P("peter", "Peter Walsh", "People", "Warehouse lead (viewer)", "viewer"),
];

export interface FixtureDoc {
  id: string; title: string; space: string; owner: string; provider: SourceProvider; daysAgo: number;
  classification: "public" | "internal" | "confidential" | "restricted"; snippet: string; url: string;
  /** Source ACL: everyone in the org, or these groups / people only. */
  acl: { org?: boolean; groups?: string[]; people?: string[] };
}

export const DOCS: FixtureDoc[] = [
  { id: "doc_travel_2026", title: "Travel & Expense Policy 2026", space: "company", owner: "daniel", provider: "notion", daysAgo: 41, classification: "internal", acl: { org: true },
    snippet: "Meals per diem is $90/day when travelling for work. Submit receipts in Ramp within 30 days of the trip.", url: "https://notion.so/acme/travel-expense-2026" },
  { id: "doc_travel_2025", title: "Travel & Expense Policy 2025 (archived)", space: "company", owner: "daniel", provider: "notion", daysAgo: 402, classification: "internal", acl: { org: true },
    snippet: "Meals per diem is $75/day. Receipts within 45 days.", url: "https://notion.so/acme/travel-expense-2025" },
  { id: "doc_navan", title: "Booking travel with Navan", space: "company", owner: "nora", provider: "drive", daysAgo: 64, classification: "internal", acl: { org: true },
    snippet: "Book flights at least 14 days ahead. Economy for flights under 6 hours; premium economy above that.", url: "https://drive.google.com/acme/navan" },
  { id: "doc_pto", title: "Time off & holidays", space: "company", owner: "nora", provider: "notion", daysAgo: 12, classification: "internal", acl: { org: true },
    snippet: "Full-time employees get 20 days of paid time off plus 10 company holidays. Up to 5 unused days carry over.", url: "https://notion.so/acme/time-off" },
  { id: "doc_rippling", title: "How to request time off in Rippling", space: "company", owner: "ana", provider: "drive", daysAgo: 88, classification: "internal", acl: { org: true },
    snippet: "Open Rippling → Time off → Request. Your manager gets a notification and approves it.", url: "https://drive.google.com/acme/rippling-pto" },
  { id: "doc_soc2", title: "Security overview for customers", space: "security", owner: "sean", provider: "drive", daysAgo: 20, classification: "internal", acl: { org: true },
    snippet: "Customer data is encrypted at rest with AES-256 and in transit with TLS 1.2 or newer. Keys are managed in AWS KMS.", url: "https://drive.google.com/acme/security-overview" },
  { id: "doc_soc2_report", title: "SOC 2 Type II report 2025 (summary)", space: "security", owner: "sean", provider: "drive", daysAgo: 95, classification: "confidential", acl: { org: true },
    snippet: "The SOC 2 Type II report covers January 1 to December 31, 2025 with no exceptions. Share only under NDA.", url: "https://drive.google.com/acme/soc2-2025" },
  { id: "doc_deploy", title: "Runbook: deploying robot-os", space: "eng", owner: "oliver", provider: "confluence", daysAgo: 9, classification: "internal", acl: { groups: ["Eng"] },
    snippet: "Deploys run with `make release` once CI is green. Canary to 5% of the fleet for 30 minutes before full rollout.", url: "https://acme.atlassian.net/wiki/runbooks/deploy" },
  { id: "doc_oncall", title: "On-call handbook", space: "eng", owner: "elena", provider: "confluence", daysAgo: 30, classification: "internal", acl: { groups: ["Eng"] },
    snippet: "The on-call rotation lives in PagerDuty. Acknowledge pages within 5 minutes; open an incident channel for Sev-1 and Sev-2.", url: "https://acme.atlassian.net/wiki/runbooks/on-call" },
  { id: "doc_pricing", title: "Pricing & discount guidelines", space: "company", owner: "dana", provider: "notion", daysAgo: 18, classification: "internal", acl: { org: true },
    snippet: "Discounts up to 15% need a sales manager's approval. Above 15% go to Deal Desk in #deal-desk. Annual prepay adds 5%.", url: "https://notion.so/acme/pricing-guidelines" },
  { id: "doc_handbook", title: "Company handbook", space: "company", owner: "nora", provider: "drive", daysAgo: 150, classification: "internal", acl: { org: true },
    snippet: "Budget questions go to your team's budget owner in Finance. Spend over $10,000 needs the Head of Finance. New laptops arrive within 3 working days.", url: "https://drive.google.com/acme/handbook" },
  { id: "doc_laptop", title: "Getting a new laptop", space: "company", owner: "jamal", provider: "notion", daysAgo: 210, classification: "internal", acl: { org: true },
    snippet: "Ask in #it-help or use the IT form. Laptops ship within 5 working days.", url: "https://notion.so/acme/new-laptop" },
  { id: "doc_fy27_budget", title: "FY27 budget model", space: "finance", owner: "priya", provider: "drive", daysAgo: 3, classification: "confidential", acl: { groups: ["Finance"], people: ["alex", "maya"] },
    snippet: "FY27 operating budget by team, hiring plan and runway scenarios.", url: "https://drive.google.com/acme/fy27-budget" },
  { id: "doc_board_q3", title: "Q3 board deck", space: "board", owner: "alex", provider: "drive", daysAgo: 22, classification: "restricted", acl: { people: ["alex", "maya", "priya"] },
    snippet: "Board materials for the Q3 meeting.", url: "https://drive.google.com/acme/board-q3" },
  { id: "doc_comp", title: "Salary bands 2026", space: "people", owner: "nora", provider: "drive", daysAgo: 60, classification: "confidential", acl: { groups: ["People", "Finance"] },
    snippet: "Salary bands by level and location.", url: "https://drive.google.com/acme/salary-bands" },
];

/** Canned answers: the first topic whose pattern matches wins. `[n]` refers to the n-th doc id. */
export interface Topic {
  match: RegExp; answer: string; docs: string[]; confidence: number; verifiedQuestion?: string; conflict?: string;
  /** Docs the asker can't open that are relevant (a restricted hint, if the space is discoverable). */
  hidden?: string[];
}
export const TOPICS: Topic[] = [
  { match: /per ?diem|travel|expense|meal/i, docs: ["doc_travel_2026", "doc_navan"], confidence: 0.92, verifiedQuestion: "What is our travel per diem?",
    conflict: "The 2025 travel policy says $75/day; the 2026 one says $90/day. I used 2026.",
    answer: "The meals per diem is **$90 a day** when you travel for work [1].\n\n- Book flights through Navan at least 14 days ahead; economy for flights under 6 hours [2].\n- Submit receipts in Ramp within 30 days of the trip [1]." },
  { match: /\bpto\b|time off|vacation|holiday|leave days/i, docs: ["doc_pto", "doc_rippling"], confidence: 0.9,
    answer: "Full-time employees get **20 days of paid time off** plus 10 company holidays [1]. Up to 5 unused days carry over to next year [1].\n\nTo book time off, open Rippling → Time off → Request; your manager approves it [2]." },
  { match: /soc ?2|encrypt|security review|pen ?test|aes/i, docs: ["doc_soc2", "doc_soc2_report"], confidence: 0.95, verifiedQuestion: "Do we have SOC 2 Type II?",
    answer: "Yes. Acme has a **SOC 2 Type II** report covering January 1 to December 31, 2025, with no exceptions [2]. Share it only under NDA [2].\n\nCustomer data is encrypted at rest with AES-256 and in transit with TLS 1.2 or newer; keys live in AWS KMS [1]." },
  { match: /deploy|release|on-?call|incident|pager/i, docs: ["doc_deploy", "doc_oncall"], confidence: 0.88,
    answer: "Deploys run with `make release` once CI is green, then canary to 5% of the fleet for 30 minutes before the full rollout [1].\n\nIf something breaks: the on-call engineer is in PagerDuty, acknowledges within 5 minutes and opens an incident channel for Sev-1 and Sev-2 [2]." },
  { match: /discount|pricing|deal desk|prepay/i, docs: ["doc_pricing"], confidence: 0.86,
    answer: "Discounts up to **15%** need your sales manager's approval [1]. Anything above 15% goes to Deal Desk in #deal-desk [1]. Annual prepay can add another 5% [1]." },
  { match: /laptop|computer|it help/i, docs: ["doc_laptop"], confidence: 0.6, verifiedQuestion: "How do I request a new laptop?",
    answer: "Ask in #it-help or fill in the IT form; laptops ship within 5 working days [1]. This page hasn't been reviewed in a while, so check with Jamal if it's urgent." },
  { match: /budget|forecast|fy ?27|headcount|runway|hiring plan/i, docs: ["doc_handbook"], hidden: ["doc_fy27_budget"], confidence: 0.35,
    answer: "I couldn't find the budget numbers in the spaces you can open. The handbook says budget questions go to your team's budget owner in Finance, and spend over $10,000 needs the Head of Finance [1]." },
];

export const NO_ANSWER = "I couldn't find a good answer in the spaces you can open. I've logged this as a knowledge gap so the right owner can write it down.";

// ---------- starter kits ----------
const node = (id: string, type: NodeType, label: string, next: string[], extra: Record<string, unknown> = {}): FlowNode => ({ id, type, config: { label, ...extra }, next });
/** A straight line of steps; `branch` adds a "no" path from a condition node to a later step. */
export function chain(steps: Array<[NodeType, string, Record<string, unknown>?]>): FlowGraph {
  return { nodes: steps.map(([type, label, extra], i) => node(`n${i + 1}`, type, label, i < steps.length - 1 ? [`n${i + 2}`] : [], extra)) };
}
/** Adds a skip edge (condition "no" branch) from `from` to `to`. */
export function withBranch(g: FlowGraph, from: string, to: string): FlowGraph {
  return { nodes: g.nodes.map((n) => (n.id === from ? { ...n, next: [...n.next, to], config: { ...n.config, branches: ["yes", "no"] } } : n)) };
}

/** Shadow proposals a new teammate makes after "watching" a week of work, per kit (generic fallback). */
export const KIT_PROPOSALS: Record<string, Array<{ title: string; tool: string; summary: string }>> = {
  "crm-hygiene": [
    { title: "Update next step on Bolt Logistics", tool: "hubspot.update_deal", summary: "Next step → \"Send security questionnaire by Friday\" (from Marcus's email on Tuesday)." },
    { title: "Add Mei Lin to Bolt Logistics", tool: "hubspot.create_contact", summary: "Head of Operations; she joined Wednesday's call." },
    { title: "Move Kestrel Farms to Negotiation", tool: "hubspot.update_deal", summary: "Pricing was discussed on the call; legal review started." },
    { title: "Set Orbit Health close date to Nov 14", tool: "hubspot.update_deal", summary: "Their buyer said the PO goes out the week of Nov 10." },
    { title: "Log call notes on Nimbus Retail", tool: "hubspot.add_note", summary: "Summary of the Gong call: three objections, two follow-ups." },
  ],
};
export const GENERIC_PROPOSALS = [
  "Answer \"what's the guest Wi-Fi password?\" in #ask-acme", "Reply to Jordan about the demo robot booking", "Draft the follow-up for the Kestrel call",
  "File \"gripper calibration drift\" in Linear", "Remind Omar about the missing Uber receipt", "Summarize #proj-falcon for Mia",
  "Add the Q4 kickoff to the team calendar", "Link duplicate issues ENG-412 and ENG-398", "Draft the welcome DM for Ines", "Update the onboarding checklist for Tariq",
];
