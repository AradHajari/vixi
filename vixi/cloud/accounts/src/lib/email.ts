import { Resend } from "resend";
import { logger } from "./logger";

/**
 * Transactional email. With RESEND_API_KEY set, mail goes through Resend; without it (local dev
 * and tests) each message is written to the log, where the end-to-end test reads links and codes.
 */

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

export class ConsoleMailer implements Mailer {
  readonly sent: Mail[] = [];
  async send(mail: Mail): Promise<void> {
    this.sent.push(mail);
    // One structured line so tools (and the e2e test) can pick out links and codes.
    logger.info({ mail: { to: mail.to, subject: mail.subject, text: mail.text } }, "email (console mailer)");
  }
}

export class ResendMailer implements Mailer {
  private readonly client: Resend;
  constructor(
    apiKey: string,
    private readonly from: string,
  ) {
    this.client = new Resend(apiKey);
  }
  async send(mail: Mail): Promise<void> {
    const { error } = await this.client.emails.send({
      from: this.from,
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
    });
    if (error) throw new Error(`Resend rejected the message: ${error.message}`);
  }
}

let mailer: Mailer | undefined;

export function getMailer(): Mailer {
  if (!mailer) {
    const key = process.env.RESEND_API_KEY?.trim();
    mailer = key
      ? new ResendMailer(key, process.env.EMAIL_FROM ?? "Vixi AI <hello@tavix.dev>")
      : new ConsoleMailer();
  }
  return mailer;
}

export function setMailerForTests(m: Mailer | undefined): void {
  mailer = m;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** A calm, single-column message: one paragraph, one action. */
function layout(opts: { heading: string; body: string; action?: { label: string; url: string }; code?: string }): string {
  const action = opts.action
    ? `<p style="margin:28px 0"><a href="${escapeHtml(opts.action.url)}" style="background:#0B0B10;color:#FFFFFF;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:500;display:inline-block">${escapeHtml(opts.action.label)}</a></p>`
    : "";
  const code = opts.code
    ? `<p style="margin:28px 0;font:600 32px/1 ui-monospace,Menlo,monospace;letter-spacing:0.2em">${escapeHtml(opts.code)}</p>`
    : "";
  // Colours from vixi/brand/tokens.json (light: ink #0B0B10, muted #6E6E73, paper #FFFFFF).
  return `<!doctype html><html><body style="margin:0;background:#FFFFFF;color:#0B0B10;font:16px/1.5 Inter,-apple-system,Segoe UI,sans-serif">
<div style="max-width:480px;margin:0 auto;padding:40px 24px">
<p style="font-weight:700;letter-spacing:0.08em;margin:0 0 32px">VIXI AI</p>
<h1 style="font:600 26px/1.15 'Inter Tight',Inter,sans-serif;letter-spacing:-0.03em;margin:0 0 16px">${escapeHtml(opts.heading)}</h1>
<p style="margin:0">${escapeHtml(opts.body)}</p>${action}${code}
<p style="color:#6E6E73;font-size:13px;margin-top:40px">If you didn't ask for this, you can ignore this email.</p>
</div></body></html>`;
}

export const emails = {
  verify(to: string, url: string): Mail {
    return {
      to,
      subject: "Confirm your email for Vixi AI",
      text: `Confirm your email to finish setting up Vixi AI:\n\n${url}\n\nThe link works for 24 hours.`,
      html: layout({
        heading: "Confirm your email",
        body: "Tap the button to confirm this address and finish setting up Vixi AI. The link works for 24 hours.",
        action: { label: "Confirm email", url },
      }),
    };
  },
  resetPassword(to: string, url: string): Mail {
    return {
      to,
      subject: "Reset your Vixi AI password",
      text: `Use this link to choose a new password:\n\n${url}\n\nThe link works for one hour.`,
      html: layout({
        heading: "Reset your password",
        body: "Use the button to choose a new password. The link works for one hour.",
        action: { label: "Choose a new password", url },
      }),
    };
  },
  otp(to: string, otp: string, type: "sign-in" | "email-verification" | "forget-password" | "change-email"): Mail {
    const purpose =
      type === "sign-in"
        ? "sign in to Vixi AI"
        : type === "forget-password"
          ? "reset your password"
          : type === "change-email"
            ? "confirm your new email"
            : "confirm your email";
    return {
      to,
      subject: `Your Vixi AI code: ${otp}`,
      text: `Your code to ${purpose} is ${otp}. It works for 5 minutes.`,
      html: layout({ heading: "Your code", body: `Enter this code to ${purpose}. It works for 5 minutes.`, code: otp }),
    };
  },
  deleteAccount(to: string, url: string): Mail {
    return {
      to,
      subject: "Confirm deleting your Vixi AI account",
      text: `Use this link to permanently delete your Vixi AI account and your Vixi's data:\n\n${url}\n\nIf you didn't ask for this, ignore this email and nothing changes.`,
      html: layout({
        heading: "Delete your account",
        body: "This permanently deletes your account, your Vixi and everything it stored. It can't be undone.",
        action: { label: "Delete my account", url },
      }),
    };
  },
  invite(to: string, org: string, inviter: string, url: string): Mail {
    return {
      to,
      subject: `${inviter} invited you to ${org} on Vixi AI`,
      text: `${inviter} invited you to join ${org} on Vixi AI. Your own Vixi stays private; ${org} sets its policy and shares team skills with it.\n\nAccept the invitation:\n\n${url}\n\nThe invitation works for 7 days.`,
      html: layout({
        heading: `Join ${org}`,
        body: `${inviter} invited you to join ${org} on Vixi AI. Your own Vixi stays private; ${org} sets its policy and shares team skills with it. The invitation works for 7 days.`,
        action: { label: "See the invitation", url },
      }),
    };
  },
};

/** Send without letting a mail outage break the auth request; failures are logged. */
export function sendInBackground(mail: Mail): void {
  getMailer()
    .send(mail)
    .catch((err: unknown) => logger.error({ err, to: mail.to, subject: mail.subject }, "email send failed"));
}
