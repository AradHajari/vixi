/** A Google 403 "API not enabled on the project" is Vixi's setup gap, not the user's sign-in: say so in plain words
 *  and never pass on Google's raw body (it names the cloud project and an ops-only console link). */
const SERVICE_NAMES: Record<string, string> = {
  "gmail.googleapis.com": "Gmail",
  "calendar-json.googleapis.com": "Google Calendar",
  "drive.googleapis.com": "Google Drive",
  "people.googleapis.com": "Google Contacts",
  "classroom.googleapis.com": "Google Classroom",
  "youtube.googleapis.com": "YouTube",
};

interface GoogleErrorBody {
  error?: {
    status?: string;
    errors?: Array<{ reason?: string }>;
    details?: Array<{ reason?: string; metadata?: { service?: string } }>;
  };
}

/** The friendly service name when `body` is a Google SERVICE_DISABLED / accessNotConfigured error, else null. */
export function googleDisabledService(body: unknown): string | null {
  let j: GoogleErrorBody | null = null;
  if (typeof body === "string") { try { j = JSON.parse(body) as GoogleErrorBody; } catch { return null; } }
  else if (body && typeof body === "object") j = body as GoogleErrorBody;
  const e = j?.error;
  if (!e || typeof e !== "object") return null;
  const detail = e.details?.find((d) => d?.reason === "SERVICE_DISABLED");
  if (!detail && !e.errors?.some((x) => x?.reason === "accessNotConfigured")) return null;
  return SERVICE_NAMES[detail?.metadata?.service ?? ""] ?? "That Google service";
}

export const googleDisabledMessage = (service: string) =>
  `${service} is not switched on for Vixi AI yet. This is on our side, not your account, so there is no need to reconnect.`;
