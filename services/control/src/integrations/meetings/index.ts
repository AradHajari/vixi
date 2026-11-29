// Meeting teammate wiring (E3.8): the approval listener (follow-up emails, CRM updates) is process-wide and registered
// once; the calendar auto-join job runs from services/reaper.ts.
import { onApprovalSettled } from "../../services/approvals";
import { onMeetingApproval } from "./service";

export { meetingRoutes } from "./routes";
export { mdeps, setMeetingDeps } from "./deps";
export { runMeetingAutoJoin } from "./service";

let registered = false;
export function initMeetings() {
  if (registered) return;
  registered = true;
  onApprovalSettled((c, a) => onMeetingApproval(c, a));
}
