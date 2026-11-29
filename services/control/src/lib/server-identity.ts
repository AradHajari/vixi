// What this server is, for code that has no Ctx at hand (plan.ts, org.ts, user agents). Set once by buildApp.
import type { Env } from "../env";

/** Agent users (AI teammates) get mailbox-style addresses on this domain; people can't sign up with it. */
export let AGENT_EMAIL_DOMAIN = "work.vixi.invalid";
/** SELF_HOSTED: no plans and no billing; every account has every feature, every model and no spend or seat limit. */
export let selfHosted = false;
/** How our outgoing requests name this server (its address and a contact) to the sites they call. */
export let webUrl = "http://localhost";
export let contactEmail = "admin@localhost";

export function configureServer(env: Pick<Env, "AGENT_EMAIL_DOMAIN" | "SELF_HOSTED" | "HERMES_WEB_URL" | "EMAIL_REPLY_TO">) {
  AGENT_EMAIL_DOMAIN = env.AGENT_EMAIL_DOMAIN;
  selfHosted = env.SELF_HOSTED;
  webUrl = env.HERMES_WEB_URL.replace(/\/$/, "");
  contactEmail = env.EMAIL_REPLY_TO;
}
