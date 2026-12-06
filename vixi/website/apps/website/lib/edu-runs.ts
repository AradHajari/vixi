/**
 * Recorded runs of the real Vixi AI app for the education pages: short muted loops (≤ 1.5 MB each), one per page.
 * Files live in public/edu/runs/<id>.{webm,mp4,jpg} (+ optional <id>.vtt captions). See docs/brand/EDU-RUNS.md.
 *
 * `recorded: false` = the page shows the live code-built demo in the same slot instead (RunVideo's fallback), so it
 * looks complete either way. Flip it to true when a recording of the current app lands.
 *
 * Recorded 2026-10-17 from the chat-first personal app against the mock (scripts/record-edu-runs.mjs): everything
 * happens in the chat (cards and overlays), with no Learn tab, study-set pages or class UI. /for/schools is a contact
 * page and has no run.
 */
export type EduRunId = "student-study" | "teacher-grading" | "hub-overview";

export type EduRun = { id: EduRunId; recorded: boolean; captions?: boolean };

export const EDU_RUNS: Record<EduRunId, EduRun> = {
  "hub-overview": { id: "hub-overview", recorded: true, captions: true },
  "student-study": { id: "student-study", recorded: true, captions: true },
  "teacher-grading": { id: "teacher-grading", recorded: true, captions: true },
};

export const runFiles = (id: EduRunId) => ({
  webm: `/edu/runs/${id}.webm`,
  mp4: `/edu/runs/${id}.mp4`,
  poster: `/edu/runs/${id}.jpg`,
  vtt: `/edu/runs/${id}.vtt`,
});
