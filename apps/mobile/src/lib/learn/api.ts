// The education API on the app's one HermesClient, plus a tiny load/refresh hook and PDF export (contract §2.1).
import { HermesApiError, isUpgradeRequired } from "@hermes/client";
import { eduApi } from "@hermes/client/edu";
import type { ExportKind } from "@hermes/protocol";
import { File, Paths } from "expo-file-system";
import * as Print from "expo-print";
import { useFocusEffect } from "expo-router";
import * as Sharing from "expo-sharing";
import { useCallback, useEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import { hermes } from "../hermes";
import { sanitizeServerCopy } from "@/lib/policy";

export const edu = eduApi(hermes);

/** 403 upgrade_required: the feature (AI grading) needs Plus or Pro. */
export { isUpgradeRequired };

/** 403 schools_only: classes (join codes, school orgs) are Vixi AI for schools. */
export const isSchoolsOnly = (e: unknown) => e instanceof HermesApiError && e.code === "schools_only";
export const SCHOOLS_ONLY_TEXT = "Classes are part of Vixi AI for schools. Contact our team to set one up for your school.";

export function errorText(e: unknown): string {
  if (e instanceof HermesApiError) {
    if (e.status === 0 || e.code === "network") return "Can't reach Vixi AI. Check your connection.";
    if (e.code === "schools_only") return SCHOOLS_ONLY_TEXT;
    return sanitizeServerCopy(e.message, Platform.OS, e.code);
  }
  return e instanceof Error ? sanitizeServerCopy(e.message, Platform.OS) : "Something went wrong.";
}

/** Loads `fn` on mount and whenever the screen regains focus (cheap, keeps lists fresh after pushes). */
export function useEdu<T>(fn: () => Promise<T>, deps: unknown[] = [], opts: { refocus?: boolean } = {}) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const seq = useRef(0);
  const load = useCallback(async () => {
    const my = ++seq.current;
    setLoading(true);
    try {
      const v = await fnRef.current();
      if (my === seq.current) { setData(v); setError(null); }
    } catch (e) {
      if (my === seq.current) setError(errorText(e));
    } finally {
      if (my === seq.current) setLoading(false);
    }
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, deps);
  const first = useRef(true);
  useFocusEffect(useCallback(() => {
    if (first.current) { first.current = false; return; }
    if (opts.refocus !== false) void load();
  }, [load, opts.refocus]));
  return { data, error, loading, reload: load, setData };
}

/** Grades as CSV (teacher batch grading): saved to the cache and handed to the share sheet. */
export async function exportGradesCsv(assignmentId: string, title: string): Promise<string | null> {
  const csv = await edu.exportText("grades", assignmentId, "csv");
  if (Platform.OS === "web") return null;
  const f = new File(Paths.cache, `${title.replace(/[^\w .-]+/g, "_").slice(0, 60) || "grades"}.csv`);
  if (f.exists) f.delete();
  f.create();
  f.write(csv);
  if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(f.uri, { mimeType: "text/csv", UTI: "public.comma-separated-values-text", dialogTitle: "Export grades" });
  return f.uri;
}

/**
 * Export as PDF on the phone: the server's print HTML (`format=html`) through expo-print, then the share sheet.
 * Returns the file uri (null on web, where it opens the print dialog).
 */
export async function exportPdf(kind: ExportKind, id: string, opts: { key?: boolean; title?: string } = {}): Promise<string | null> {
  const html = await edu.exportText(kind, id, "html", opts.key ?? false);
  if (Platform.OS === "web") { await Print.printAsync({ html }); return null; }
  const { uri } = await Print.printToFileAsync({ html });
  if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(uri, { mimeType: "application/pdf", UTI: "com.adobe.pdf", dialogTitle: opts.title ?? "Export PDF" });
  return uri;
}
