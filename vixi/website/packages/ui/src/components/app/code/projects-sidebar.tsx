"use client";
// The Projects section of the sidebar, for everyone. The panel code (and the Add a project dialog) loads lazily.
import { lazy, Suspense } from "react";

const Body = lazy(() => import("./projects-sidebar-body"));

export function ProjectsSidebar() {
  return <Suspense fallback={null}><Body /></Suspense>;
}
