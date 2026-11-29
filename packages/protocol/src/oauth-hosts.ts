/**
 * Hosts that serve an OAuth/sign-in page. One list shared by the control service (a test asserts every provider
 * authUrl host is covered) and the mobile shell (these open in the in-app browser / Custom Tab, never an app intent
 * such as Gmail). A host matches itself and its subdomains, over https only.
 */
export const OAUTH_HOSTS: readonly string[] = [
  "accounts.google.com", "login.microsoftonline.com", "login.live.com", "appleid.apple.com",
  "github.com", "gitlab.com", "slack.com", "api.notion.com", "www.notion.so", "discord.com",
  "www.dropbox.com", "account.box.com", "app.asana.com", "linear.app", "todoist.com", "zoom.us",
  "auth.atlassian.com", "www.figma.com", "www.strava.com", "www.reddit.com", "x.com", "twitter.com",
  "airtable.com", "auth.calendly.com", "app.hubspot.com", "cloud.ouraring.com", "miro.com", "www.canva.com",
  "login.salesforce.com", "appcenter.intuit.com", "login.xero.com", "oauth.pipedrive.com", "login.mailchimp.com",
  "app.intercom.com", "auth.monday.com", "app.clickup.com", "account.docusign.com", "account-d.docusign.com",
  "api.typeform.com", "accounts.spotify.com", "www.linkedin.com", "www.facebook.com", "connect.stripe.com",
];

/** True for https URLs on a known OAuth host (or its subdomains). */
export function isOAuthUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return false;
    return OAUTH_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith("." + h));
  } catch { return false; }
}
