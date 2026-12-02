"use client";
/**
 * The route table of the app, for shells (Tauri, Capacitor). The web app serves the same pages through thin Next.js
 * files under apps/website/app/app; apps/website/lib/app-routes.test.ts fails when the two lists drift apart.
 * Every page is lazy so cold start loads only the chat.
 */
import { lazy, Suspense, useEffect, type ComponentType, type ReactNode } from "react";
import { useRouter, useSearchParams } from "../platform/router";
import { matchRoute, type RouteDef } from "./match";
import { legacyLearnTarget, studyHref } from "../components/learn/overlay/target";

type Loader = () => Promise<{ default: ComponentType }>;
const page = <K extends string>(load: () => Promise<Record<K, ComponentType<never>>>, name: K): Loader => async () => ({ default: (await load())[name] as ComponentType });

function Redirect({ to }: { to: string }) {
  const r = useRouter();
  useEffect(() => { r.replace(to); }, [r, to]);
  return null;
}
function LegacyLearn({ rest }: { rest: string }) {
  const sp = useSearchParams();
  const t = legacyLearnTarget(rest.split("/").filter(Boolean), sp);
  return <Redirect to={t ? studyHref(t) : "/app"} />;
}
function ConnectBrowserRoute() {
  const sp = useSearchParams();
  const C = lazyConnectBrowser;
  return <C code={(sp.get("code") ?? "").trim()} name={(sp.get("name") ?? "").trim().slice(0, 80)} />;
}
const lazyConnectBrowser = lazy(async () => ({ default: (await import("../components/app/connect-browser")).ConnectBrowser as ComponentType<{ code: string; name: string }> }));

const L = (load: Loader) => lazy(load);
export const Chat = L(page(() => import("../components/app/chat"), "Chat"));
const Activity = L(page(() => import("../components/app/activity"), "Activity"));
const CalendarPage = L(page(() => import("../components/calendar/calendar-page"), "CalendarPage"));
const AutomationsPage = L(page(() => import("../components/automations/automations-page"), "AutomationsPage"));
const AutomationDetailPage = L(page(() => import("../components/automations/automations-page"), "AutomationDetailPage"));
const TasksPage = L(page(() => import("../components/tasks/tasks-page"), "TasksPage"));
const AgentsPage = L(page(() => import("../components/agents/agents-page"), "AgentsPage"));
const AgentDetailPage = L(page(() => import("../components/agents/agents-page"), "AgentDetailPage"));
const BillingPage = L(page(() => import("../components/app/billing"), "BillingPage"));
const CodeWorkbench = L(page(() => import("../components/app/code/workbench"), "CodePage"));
const Connections = L(page(() => import("../components/app/connections"), "Connections"));
const Devices = L(page(() => import("../components/app/devices"), "Devices"));
const Files = L(page(() => import("../components/app/files-page"), "FilesPage"));
const KnowsPage = L(page(() => import("../components/app/knows-page"), "KnowsPage"));
const PaymentsPage = L(page(() => import("../components/app/payments-page"), "PaymentsPage"));
const WorkspacePage = L(page(() => import("../components/app/workspaces/workspace-page"), "WorkspacePage"));
const SettingsView = L(page(() => import("../components/app/settings"), "SettingsView"));
const NotFoundPage = L(page(() => import("../components/app/not-found"), "AppNotFound"));
const SchoolConsole = L(page(() => import("../components/learn/school/console"), "SchoolConsole"));
const PrintRoute = L(async () => { const m = await import("../components/learn/print/print-page"); const C = m.PrintPage as ComponentType<{ kind: string; id: string }>; function PrintRouteView() { const p = usePathParams(); return <C kind={p.kind ?? ""} id={p.id ?? ""} />; } return { default: PrintRouteView }; });
const ChatPrint = L(async () => { const m = await import("../components/learn/print/chat-print"); const C = m.ChatPrint as ComponentType<{ id: string }>; function ChatPrintView() { const p = usePathParams(); return <C id={decodeURIComponent(p.id ?? "")} />; } return { default: ChatPrintView }; });
const WorkHome = L(page(() => import("../components/work-app/home"), "WorkHome"));
const AdminIndex = L(page(() => import("../components/work-app/admin"), "AdminIndex"));
const AdminPage = L(page(() => import("../components/work-app/admin"), "AdminPage"));
const ApprovalsPage = L(page(() => import("../components/work-app/approvals"), "ApprovalsPage"));
const AskPage = L(page(() => import("../components/work-app/ask"), "AskPage"));
const JoinOrg = L(page(() => import("../components/work-app/join"), "JoinOrg"));
const Onboarding = L(page(() => import("../components/work-app/onboarding"), "Onboarding"));
const SpaceDetail = L(page(() => import("../components/work-app/spaces"), "SpaceDetail"));
const Spaces = L(page(() => import("../components/work-app/spaces"), "SpacesPage"));
const Teammates = L(page(() => import("../components/work-app/teammates"), "TeammatesPage"));
const TeammateNew = L(page(() => import("../components/work-app/teammate-new"), "NewTeammate"));
const TeammateDetail = L(page(() => import("../components/work-app/teammate-detail"), "TeammateDetail"));
const Workflows = L(page(() => import("../components/work-app/workflows"), "WorkflowsPage"));
const WorkflowNew = L(page(() => import("../components/work-app/workflow-new"), "NewWorkflow"));
const WorkflowDetail = L(page(() => import("../components/work-app/workflow-detail"), "WorkflowDetail"));
const WorkRoot = lazy(async () => ({ default: (await import("../components/work-app/work-root")).WorkRoot as ComponentType<{ children: ReactNode }> }));

import { useParams as usePathParams } from "../platform/router";

export interface AppRoute extends RouteDef<ReactNode> { work?: boolean }

/** Paths mirror apps/website/app/app/**. */
export const APP_ROUTES: AppRoute[] = [
  { path: "/app", element: <Chat /> },
  { path: "/app/activity", element: <Activity /> },
  { path: "/app/agents", element: <AgentsPage /> },
  { path: "/app/agents/:id", element: <AgentDetailPage /> },
  { path: "/app/automations", element: <AutomationsPage /> },
  { path: "/app/automations/:id", element: <AutomationDetailPage /> },
  { path: "/app/billing", element: <BillingPage /> },
  { path: "/app/calendar", element: <CalendarPage /> },
  { path: "/app/code", element: <CodeWorkbench /> },
  { path: "/app/connect/browser", element: <ConnectBrowserRoute /> },
  { path: "/app/connections", element: <Connections /> },
  { path: "/app/devices", element: <Devices /> },
  { path: "/app/files", element: <Files /> },
  { path: "/app/memory", element: <KnowsPage /> },
  { path: "/app/knows", element: <Redirect to="/app/memory" /> }, // the name people and old links guess
  { path: "/app/payments", element: <PaymentsPage /> },
  { path: "/app/settings", element: <SettingsView /> },
  { path: "/app/settings/school", element: <SchoolConsole /> },
  { path: "/app/tasks", element: <TasksPage /> },
  { path: "/app/learn", element: <Redirect to="/app" /> },
  { path: "/app/learn/print/chat/:id", element: <ChatPrint /> },
  { path: "/app/learn/print/:kind/:id", element: <PrintRoute /> },
  { path: "/app/learn/*rest", element: <LegacyRoute /> },
  { path: "/app/w/:id", element: <WorkspacePage /> },
  { path: "/app/work", element: <WorkHome />, work: true },
  { path: "/app/work/admin", element: <AdminIndex />, work: true },
  { path: "/app/work/admin/:section", element: <AdminPage />, work: true },
  { path: "/app/work/approvals", element: <ApprovalsPage />, work: true },
  { path: "/app/work/ask", element: <AskPage />, work: true },
  { path: "/app/work/join", element: <JoinOrg />, work: true },
  { path: "/app/work/onboarding", element: <Onboarding />, work: true },
  { path: "/app/work/spaces", element: <Spaces />, work: true },
  { path: "/app/work/spaces/:id", element: <SpaceDetail />, work: true },
  { path: "/app/work/teammates", element: <Teammates />, work: true },
  { path: "/app/work/teammates/new", element: <TeammateNew />, work: true },
  { path: "/app/work/teammates/:id", element: <TeammateDetail />, work: true },
  { path: "/app/work/workflows", element: <Workflows />, work: true },
  { path: "/app/work/workflows/new", element: <WorkflowNew />, work: true },
  { path: "/app/work/workflows/:id", element: <WorkflowDetail />, work: true },
  { path: "/app/*rest", element: <NotFoundPage /> },
];

function LegacyRoute() {
  const p = usePathParams();
  return <LegacyLearn rest={p.rest ?? ""} />;
}

/** Renders the page for `pathname` inside the right layout, or `notFound`. */
export function AppRoutes({ pathname, notFound }: { pathname: string; notFound: ReactNode }) {
  const m = matchRoute(APP_ROUTES, pathname);
  if (!m) return <>{notFound}</>;
  const body = <Suspense fallback={null}>{m.route.element}</Suspense>;
  return m.route.work ? <Suspense fallback={null}><WorkRoot>{body}</WorkRoot></Suspense> : body;
}
