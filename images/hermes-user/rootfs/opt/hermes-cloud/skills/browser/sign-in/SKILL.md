---
name: browser-sign-in
description: "A website needs a login, 2FA code or CAPTCHA: hand the tab to the user (default), fill a saved site login (browser_vault) or save one in a secure sheet."
triggers: ["log in to the website for me", "sign in to my account on", "it asks for a password", "save my login for", "2fa code", "captcha", "the site wants me to verify", "use my saved login", "sign in to github", "log in for me", "it wants me to sign in"]
tools: [browser_handoff, browser_vault, request_credential]
related: [browser-cloud, browser-my-browser, accounts-custom-api]
version: 2.2.2
---
# Site sign-ins (cloud browser)

On `vixi_login_wall` in `browser_exec`, follow its step. Otherwise, in order:

1. **Saved login**: `browser_vault {action:"list"}`, then on login page `browser_vault {action:"fill", handle}` (fills password only on matching site; rejects look-alikes). Type username & submit. On `login_page_unavailable`, don't retry fill — follow `next`.
2. **Handoff (default)**: `browser_handoff {message:"Sign in to <site> here, then tap Done"}` and end turn (passwords & SSO). Resume on `"Done with the page."`.
3. **Save login** (only if asked or recurring/scheduled): `browser_vault {action:"save_login"}` on login page. Follow `next`; on `save_declined`, use `browser_handoff`.
4. **2FA code**: `browser_vault {action:"enter_code"}` on code page (secure sheet or saved TOTP); submit if needed; on decline, `browser_handoff`.
5. **CAPTCHA / passkey / tap**: `browser_handoff {message:"Solve the check here, then tap Done"}`.

## Chat passwords & fallbacks
- If Auto prompt allows typing passwords: `fill_input` in `browser_exec` **only on that site**; never repeat, save, or memorize. Otherwise never type it — call `save_login` once. Never store/repeat pasted 2FA/recovery codes.
- User's browser is usually signed in (`browser/my-browser`). API keys: `request_credential` (`accounts/custom-api`). Post-login buys/posts/sends: `browser/cloud`.
