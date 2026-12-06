import type { Metadata } from "next";
import { AuthShell } from "@/components/shells";
import { connectorDef } from "@/lib/connectors/catalog";
import { appReturnLink } from "@/lib/connectors/oauth";

export const metadata: Metadata = { title: "Connection" };
export const dynamic = "force-dynamic";

interface Params {
  app?: string;
  status?: string;
  reason?: string;
  rt?: string;
  op?: string;
}

/**
 * Where the browser lands after an app's consent screen. When the connection was started from the
 * desktop app, it is sent back there (`vixi://connections/done`), which shows the result in place.
 */
export default async function ConnectionDonePage({ searchParams }: { searchParams: Promise<Params> }) {
  const { app, status, reason, rt, op } = await searchParams;
  const ok = status === "connected";
  const name = (app && connectorDef(app)?.name) || "The app";
  const back = appReturnLink(rt, op, ok);
  return (
    <AuthShell
      title={ok ? `${name} is connected` : "That didn't connect"}
      subtitle={
        ok
          ? "Vixi can use it now. You can close this tab and go back to Vixi."
          : (reason?.slice(0, 300) ?? "Go back to Vixi and try again.")
      }
    >
      {back ? (
        <>
          <meta httpEquiv="refresh" content={`0;url=${back}`} />
          <a className="btn btn-primary btn-block" href={back}>
            Open Vixi
          </a>
        </>
      ) : null}
    </AuthShell>
  );
}
