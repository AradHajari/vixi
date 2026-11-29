import { describe, expect, it } from "vitest";
import { googleDisabledMessage, googleDisabledService } from "../src/services/google-errors";

const disabled = JSON.stringify({ error: { code: 403, message: "Gmail API has not been used in project 123456 ... https://console.developers.google.com/apis/api/gmail", status: "PERMISSION_DENIED",
  details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "SERVICE_DISABLED", metadata: { service: "gmail.googleapis.com", consumer: "projects/123456" } }] } });

describe("google disabled-API errors", () => {
  it("maps SERVICE_DISABLED to a plain message with no project number or URL", () => {
    const svc = googleDisabledService(disabled);
    expect(svc).toBe("Gmail");
    const msg = googleDisabledMessage(svc!);
    expect(msg).toMatch(/^Gmail is not switched on for Vixi AI yet/);
    expect(msg).not.toMatch(/123456|https?:/);
  });
  it("leaves other 403s alone", () => {
    expect(googleDisabledService(JSON.stringify({ error: { status: "PERMISSION_DENIED", message: "insufficient scope" } }))).toBeNull();
    expect(googleDisabledService("nope")).toBeNull();
  });
});
