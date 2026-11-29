// Siri "Add todo" / "What's next" (plugins/ios/TavixIntents.swift) for the Expo app. The intents run without the app's
// JS, so "Add todo" queues text in UserDefaults and this drains it (POST /v1/todos, planned for today) on launch and
// foreground; "What's next" answers from a snapshot this keeps fresh whenever the time cache changes. iOS only.
import { PhoneKitNative } from "@hermes/phonekit";
import { Platform } from "react-native";
import { addTodo, getTime } from "./store";
import { localDay, timeSnapshot } from "./core";

const ios = Platform.OS === "ios";

export async function drainSiriTodos() {
  if (!ios) return;
  let items: string[] = [];
  try { items = (await PhoneKitNative?.takePendingTodos?.()) ?? []; } catch { return; }
  for (const raw of items) {
    const title = String(raw).trim().slice(0, 500);
    if (title) await addTodo({ title, plannedFor: localDay() });
  }
}

let t: ReturnType<typeof setTimeout> | null = null;
export function writeSiriSnapshot() {
  if (!ios || !PhoneKitNative?.setTimeSnapshot) return;
  if (t) clearTimeout(t);
  t = setTimeout(() => {
    const s = getTime();
    const json = JSON.stringify(timeSnapshot(Object.values(s.events), Object.values(s.todos)));
    void PhoneKitNative?.setTimeSnapshot?.(json)?.catch(() => undefined);
  }, 2000);
}
