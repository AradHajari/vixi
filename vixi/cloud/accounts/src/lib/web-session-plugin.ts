import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import { consumeWebSession } from "./web-session-code";

/**
 * `GET /api/auth/vixi/web-session?code=…`: the other half of `POST /api/me/web-session`. Lives
 * inside Better Auth because only an auth endpoint can create a session and set its signed cookie.
 * A missing, expired or already used code never creates a session; it lands on the sign-in page.
 */
export function vixiWebSession(): BetterAuthPlugin {
  return {
    id: "vixi-web-session",
    endpoints: {
      vixiWebSession: createAuthEndpoint(
        "/vixi/web-session",
        { method: "GET", query: z.object({ code: z.string().max(128) }) },
        async (ctx) => {
          const claimed = await consumeWebSession(ctx.query.code);
          if (!claimed) throw ctx.redirect("/sign-in?error=link_expired");
          const found = await ctx.context.internalAdapter.findUserById(claimed.userId);
          if (!found) throw ctx.redirect("/sign-in?error=link_expired");
          const created = await ctx.context.internalAdapter.createSession(found.id);
          await setSessionCookie(ctx, { session: created, user: found });
          ctx.setHeader("Cache-Control", "no-store");
          ctx.setHeader("Referrer-Policy", "no-referrer");
          throw ctx.redirect(claimed.next);
        },
      ),
    },
  };
}
