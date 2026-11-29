// The fake Classroom/Canvas APIs: seed shape, mounting under /lms in the mock control server, edu LMS routes.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLmsFake, LMS_MOCK_TOKENS } from "./lms";
import { createMockServer } from "./server";

const server = createMockServer({ apiPort: 0, edgePort: 0, provisionMs: 50, wakeMs: 50, chunkMs: 1 });
let apiUrl = "";
beforeAll(async () => { ({ apiUrl } = await server.start()); });
afterAll(async () => { await server.stop(); });

const get = (url: string, token?: string) => fetch(url, { headers: token ? { authorization: `Bearer ${token}` } : {} });

describe("lms fake", () => {
  it("seeds Period 3 Algebra: 6 students, a quiz with 6 PDF/PNG submissions on both providers", () => {
    const f = createLmsFake();
    expect(f.state.g.courses[0]!.name).toBe("Period 3 Algebra");
    expect(f.state.g.students).toHaveLength(6);
    expect(f.state.g.submissions.filter((s) => s.courseWorkId === "cw-quad")).toHaveLength(6);
    expect(new Set([...f.state.g.files.values()].map((x) => x.mimeType))).toEqual(new Set(["application/pdf", "image/png", "application/vnd.google-apps.document", "application/vnd.google-apps.form"]));
    expect(f.state.c.submissions.filter((s) => s.assignment_id === 301)).toHaveLength(6);
    expect(new Set([...f.state.c.files.values()].map((x) => x["content-type"]))).toEqual(new Set(["application/pdf", "image/png"]));
    for (const x of f.state.c.files.values()) expect(x.data.length).toBeLessThan(4096);
  });

  it("is mounted under /lms on the mock control API and requires the mock tokens", async () => {
    expect((await get(`${apiUrl}/lms/classroom/v1/courses`)).status).toBe(401);
    const r = await get(`${apiUrl}/lms/classroom/v1/courses?pageSize=1`, LMS_MOCK_TOKENS.classroom);
    const j = (await r.json()) as { courses: Array<{ name: string }>; nextPageToken?: string };
    expect(j.courses.map((c) => c.name)).toEqual(["Period 3 Algebra"]);
    expect(j.nextPageToken).toBe("1");
    const c = await get(`${apiUrl}/lms/canvas/api/v1/courses?per_page=1`, LMS_MOCK_TOKENS.canvas);
    expect(c.headers.get("link")).toContain(`${apiUrl}/lms/canvas/api/v1/courses?per_page=1&page=2>; rel="next"`);
    const sub = (await (await get(`${apiUrl}/lms/canvas/api/v1/courses/101/assignments/301/submissions`, LMS_MOCK_TOKENS.canvas)).json()) as Array<{ attachments: Array<{ url: string }> }>;
    const dl = await fetch(sub[0]!.attachments[0]!.url);
    expect(dl.headers.get("content-type")).toBe("application/pdf");
    expect((await fetch(`${apiUrl}/lms/_mock/reset`, { method: "POST" })).status).toBe(200);
  });

  it("serves contract §2.5 status and courses for signed-in users", async () => {
    expect((await get(`${apiUrl}/v1/edu/lms/status`)).status).toBe(401);
    const s = await fetch(`${apiUrl}/v1/auth/signup`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "teach@example.com", password: "password123", name: "T", device: { name: "t", platform: "web", publicKey: "A".repeat(43) } }),
    });
    const { accessToken } = (await s.json()) as { accessToken: string };
    expect((await get(`${apiUrl}/v1/edu/lms/status`, accessToken)).status).toBe(200);
    const courses = (await (await get(`${apiUrl}/v1/edu/lms/canvas/courses`, accessToken)).json()) as Array<{ id: string; name: string }>;
    expect(courses[0]).toMatchObject({ id: "101", name: "Period 3 Algebra" });
  });
});
