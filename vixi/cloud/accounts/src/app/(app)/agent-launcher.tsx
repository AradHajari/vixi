"use client";

/* eslint-disable @next/next/no-img-element -- static mascot art */
import { useCallback, useEffect, useRef, useState } from "react";
import { Notice } from "@/components/form-bits";

type Status = "running" | "sleeping" | "provisioning" | "none";
interface AgentInfo {
  url: string | null;
  status: Status;
  plan: string;
}
type View =
  | { kind: "loading" }
  | { kind: "unverified" }
  | { kind: "provisioning" }
  | { kind: "waking" }
  | { kind: "ready"; url: string; waited: boolean }
  | { kind: "error"; message: string };

const POLL_MS = 2500;

async function getAgent(): Promise<{ ok: true; info: AgentInfo } | { ok: false; status: number; message: string }> {
  const res = await fetch("/api/me/agent", { cache: "no-store" });
  const body = (await res.json().catch(() => ({}))) as AgentInfo & { message?: string };
  if (!res.ok) return { ok: false, status: res.status, message: body.message ?? "We couldn't reach your Vixi." };
  return { ok: true, info: body };
}

/**
 * "Open Vixi": finds the person's agent and gets it ready. First visit creates it (a minute or
 * so), a sleeping one is woken, and a running one opens straight away. After a wait, it opens
 * on its own; otherwise one tap.
 */
export function AgentLauncher({ firstName, emailVerified }: { firstName: string; emailVerified: boolean }) {
  const [view, setView] = useState<View>(emailVerified ? { kind: "loading" } : { kind: "unverified" });
  const waited = useRef(false);
  const stopped = useRef(false);

  const wake = useCallback(async (): Promise<void> => {
    setView({ kind: "waking" });
    waited.current = true;
    for (let i = 0; i < 40 && !stopped.current; i++) {
      const res = await fetch("/api/me/agent/wake", { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as AgentInfo & { message?: string };
      if (res.status === 200 && body.url) {
        setView({ kind: "ready", url: body.url, waited: true });
        return;
      }
      if (res.status !== 202) {
        setView({ kind: "error", message: body.message ?? "We couldn't wake your Vixi." });
        return;
      }
      const retry = Number(res.headers.get("retry-after") ?? "3");
      await new Promise((r) => setTimeout(r, Math.min(10, Math.max(1, retry)) * 1000));
    }
  }, []);

  const tick = useCallback(async (): Promise<boolean> => {
    const res = await getAgent();
    if (!res.ok) {
      setView(res.status === 403 ? { kind: "unverified" } : { kind: "error", message: res.message });
      return true;
    }
    const { info } = res;
    if (info.status === "running" && info.url) {
      setView({ kind: "ready", url: info.url, waited: waited.current });
      return true;
    }
    if (info.status === "sleeping") {
      await wake();
      return true;
    }
    waited.current = true;
    setView({ kind: "provisioning" });
    return false;
  }, [wake]);

  useEffect(() => {
    if (!emailVerified) return;
    stopped.current = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const loop = async () => {
      const done = await tick();
      if (!done && !stopped.current) timer = setTimeout(() => void loop(), POLL_MS);
    };
    void loop();
    return () => {
      stopped.current = true;
      if (timer) clearTimeout(timer);
    };
  }, [emailVerified, tick]);

  useEffect(() => {
    if (view.kind === "ready" && view.waited) window.location.assign(view.url);
  }, [view]);

  return (
    <div className="flex flex-col items-center text-center pt-6 sm:pt-12">
      <Mascot view={view} />
      <div className="max-w-[460px] w-full rise" aria-live="polite">
        {view.kind === "loading" ? <Heading title={`Hi ${firstName}`} body="Finding your Vixi." /> : null}
        {view.kind === "unverified" ? (
          <>
            <Heading title="Confirm your email" body="Open the link we emailed you. Then come back here and we'll set up your Vixi." />
          </>
        ) : null}
        {view.kind === "provisioning" ? (
          <>
            <Heading title="Setting up your Vixi" body="This takes about a minute the first time. You can leave this page open; it opens Vixi when it's ready." />
            <div className="prism-progress mt-8" aria-hidden="true" />
          </>
        ) : null}
        {view.kind === "waking" ? (
          <>
            <Heading title="Waking Vixi" body="Vixi rests when you're away. It'll be ready in a few seconds." />
            <div className="prism-progress mt-8" aria-hidden="true" />
          </>
        ) : null}
        {view.kind === "ready" ? (
          <>
            <Heading title={`Hi ${firstName}`} body="Your Vixi is ready." />
            <a href={view.url} className="btn btn-primary mt-8 px-8 text-[16px]">
              Open Vixi
            </a>
            <p className="muted text-[13px] mt-4 break-all">{new URL(view.url).host}</p>
          </>
        ) : null}
        {view.kind === "error" ? (
          <>
            <Heading title="Something's not right" body="We'll keep trying in the background." />
            <div className="mt-6">
              <Notice kind="error">{view.message}</Notice>
            </div>
            <button type="button" className="btn btn-secondary mt-6" onClick={() => window.location.reload()}>
              Try again
            </button>
          </>
        ) : null}
      </div>
    </div>
  );
}

function Heading({ title, body }: { title: string; body: string }) {
  return (
    <>
      <h1 className="display text-[40px] sm:text-[52px]">{title}</h1>
      <p className="muted text-[18px] mt-3">{body}</p>
    </>
  );
}

function Mascot({ view }: { view: View }) {
  const pose = view.kind === "waking" ? "sleep" : view.kind === "provisioning" ? "build" : view.kind === "ready" ? "wave" : "hello2";
  return (
    <img
      src={`/brand/mascot/${pose}.webp`}
      alt=""
      width={168}
      height={168}
      className="float mb-6 select-none"
      draggable={false}
    />
  );
}
