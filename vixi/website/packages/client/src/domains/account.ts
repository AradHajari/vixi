// Auth, account, payments, billing, IAP, control room, and admin client methods (BE-22).
import type {
  ApprovalState, AuthResult, ClientConfig, CodingEngine, ComputerNode, Connection, CredentialRequest, DataExport, Device, DeviceInfo, InstanceState,
  NodeApproval, NodeApprovalProof, PairInfo, ReviewMode, SessionApprovalMode, Settings, SsoDiscovery, StartersReply, User,
  ApprovePaymentBody, Billing, LimitRaise, BillingInterval, BillingInvoice, PaidPlanId, Payment, PaymentMethod, PlanId, PurchaseIntentResult, RouteKind,
  SubscribeBody, SubscribeResult, SubscriptionProvider, UsageReport,
  OrgUsageMember, OrgUsageSummary, PlanUsage, UsageItems, UsageQuery, UsageSummary,
  NotifyPrefPatch, NotifyPrefs, BrowserInput, BrowserView,
  FileInfo, FileLink, FileLinkExpiryDays, ListFilesOptions,
  ContextMeter, ModelChoiceState, SessionModelTier, SiteLoginRow, SocialProvider,
  SelfHostedSettings, SelfHostedSettingsPatch, SelfHostedUser, SetupInitRequest,
} from "@hermes/protocol";
import { FILES_EDGE_PATH, parseBrowserFrame, parseBrowserView, refreshSigningString, usageQueryString } from "@hermes/protocol";
import { readSse } from "../sse";
import { resilientSse, type KickSource, type StreamConn } from "../resilient-stream";
import { WorkApi } from "../work";
import { FactoryApi } from "../factory";
import { TimeApi } from "../time";
import { ShopifyApi } from "../shopify";
import { uploadFile, type UploadOptions, type UploadSource } from "../files";
import { mediaJobPath, type MediaJob, type TitleCard } from "../media";
import { type BrowserFrame } from "../activity";
import { changeActionResult, cleanChanges, type ChangeActionResult, type ChangeDiff, type ChangeRecord } from "../changes";
import { mergePairedComputers } from "../computers";
import { SwarmLiveApi } from "../helper-live";
import { AccountEvents } from "../account-events";
import { ScreensApi, type StreamScreensOptions } from "../screens";
import {
  abortableSleep, approvalOf, BROWSER_PATH, CHAT_IDLE_MS, cleanSession, deviceTimeZone, filePath, followCursor,
  HermesApiError, HISTORY_REDIRECTED, HOLD_DEFAULT_MS, HOLD_MAX_MS, INSTANCE_UNAVAILABLE, KNOW,
  qs, renewRetryMs, SOCKET_PING_MS, StreamStalledError, TELEGRAM_LINK_PATH, toChatEvent, toError,
  TOKEN_RENEW_AHEAD_MS, TOKENS_KEY, unwrapSession, VIEWING_REPEAT_MS, WHATSAPP_LINK_PATH, withRunActive,
  type ApprovalChoice, type ApprovalAnswerResult, type ApprovalRequest, type ArchivedFact,
  type BackgroundProcess, type BackgroundTurnStamp, type ChatEvent, type ClientOptions, type ConnectionStart,
  type ConnectorRequest, type CreateWorkspaceBody, type FactMetaPatch, type FinishedBackgroundProcess,
  type MemNode, type MemoryExport, type MemoryImportResult, type MemoryOverview, type MemoryReviewStatus,
  type MemorySearchResult, type Origin, type ResetScope, type RunnerPlacement, type SeqChatEvent,
  type Session, type SessionActivity, type SessionBranch, type SessionDevices, type SessionMessage,
  type SessionRewind, type SessionSearchHit, type SessionState, type SessionWorkspace, type SkillLeaf,
  type SkillNode, type StoredApproval, type TelegramLink, type Tokens, type Undo, type UnknownConnectionStart,
  type UpdateWorkspaceBody, type WhatsAppLink, type WorkspaceBrief, type WorkspaceBriefVersion,
  type WorkspaceDetail, type WorkspaceSuggestion, type WorkspaceSummary, type AttachOpts,
} from "../types";

import { ClientBase } from "./base";

export class AccountDomain extends ClientBase {
  // ---------- auth ----------
  config() { return this.request<ClientConfig>("api", "/v1/config", { auth: false }); }
  /** First run of a self-hosted server: creates the owner and signs in. 403 bad_setup_token, 409 setup_complete. */
  async setupInit(body: Omit<SetupInitRequest, "device">) {
    const r = await this.request<AuthResult>("api", "/v1/setup/init", { method: "POST", auth: false, json: { ...body, device: await this.deviceInfo() } });
    await this.save(r);
    return r;
  }
  /** The owner's server settings and people (self-hosted only; 403 for members, 404 on Vixi Cloud). */
  selfHostedSettings() { return this.request<SelfHostedSettings>("api", "/v1/self-hosted/settings"); }
  updateSelfHostedSettings(patch: SelfHostedSettingsPatch) { return this.request<SelfHostedSettings>("api", "/v1/self-hosted/settings", { method: "PATCH", json: patch }); }
  async selfHostedUsers() { return (await this.request<{ users: SelfHostedUser[] }>("api", "/v1/self-hosted/users")).users; }
  async signup(email: string, password: string, name: string) {
    const r = await this.request<AuthResult>("api", "/v1/auth/signup", { method: "POST", auth: false, json: { email, password, name, device: await this.deviceInfo() } });
    await this.save(r);
    return r;
  }
  async login(email: string, password: string) {
    const r = await this.request<AuthResult>("api", "/v1/auth/login", { method: "POST", auth: false, json: { email, password, device: await this.deviceInfo() } });
    await this.save(r);
    return r;
  }
  magicStart(email: string) {
    const headers: Record<string, string> = this.opts.devEchoKey ? { "x-hermes-dev-key": this.opts.devEchoKey } : {};
    return this.request<{ sent: boolean; devCode?: string }>("api", "/v1/auth/magic/start", { method: "POST", auth: false, json: { email }, headers });
  }
  async magicVerify(email: string, code: string, name?: string) {
    const r = await this.request<AuthResult>("api", "/v1/auth/magic/verify", { method: "POST", auth: false, json: { email, code, name, device: await this.deviceInfo() } });
    await this.save(r);
    return r;
  }
  /** Forgot password: the code from `magicStart(email)` proves the inbox; sets `password` and signs in (other sessions end). */
  async resetPassword(email: string, code: string, password: string) {
    const r = await this.request<AuthResult>("api", "/v1/auth/password/reset", { method: "POST", auth: false, json: { email, code, password, device: await this.deviceInfo() } });
    await this.save(r);
    return r;
  }
  /** Passkey sign-in options (discoverable: no email needed). Pass them to `startAuthentication`. */
  passkeySignInOptions() { return this.request<Record<string, unknown>>("api", "/v1/auth/passkey/options", { method: "POST", auth: false, json: {} }); }
  async passkeySignIn(response: unknown) {
    const r = await this.request<AuthResult>("api", "/v1/auth/passkey/verify", { method: "POST", auth: false, json: { response, device: await this.deviceInfo() } });
    await this.save(r);
    return r;
  }
  /** Signed in: emails a code that confirms the account address (keeps the password; see `verifyEmail`). */
  verifyEmailStart() {
    return this.request<{ sent: boolean; verified?: boolean; devCode?: string }>("api", "/v1/auth/email/verify/start", { method: "POST", json: {}, headers: this.devHeaders() });
  }
  async verifyEmail(code: string) {
    const r = await this.request<{ user: User }>("api", "/v1/auth/email/verify", { method: "POST", json: { code } });
    this.user = r.user;
    return r.user;
  }
  /**
   * Sets or changes the password. Proof: `current` password, `code` from `sendReauthCode("password")`, or `proof` (a passkey
   * step-up assertion). A recent sign-in on this device needs none. 403 `reauth_required` lists the ways in `details.methods`.
   */
  async setPassword(password: string, proof: { current?: string; code?: string; proof?: unknown } = {}) {
    const r = await this.request<{ user: User }>("api", "/v1/me/password", { method: "POST", json: { password, ...proof } });
    this.user = r.user;
    return r.user;
  }
  /** Emails a 6-digit step-up code for one sensitive action (`"passkey"`: confirming it's you to add or remove a passkey in place). */
  sendReauthCode(purpose: "delete" | "password" | "auto" | "passkey") {
    return this.request<{ sent: boolean; devCode?: string }>("api", "/v1/me/reauth-code", { method: "POST", json: { purpose }, headers: this.devHeaders() });
  }
  /**
   * Confirms it's the person IN PLACE (no sign-out): the account `password`, or the `code` from `sendReauthCode("passkey")`.
   * This device then counts as freshly confirmed for about 10 minutes (what adding or removing a passkey asks for).
   * 403 `reauth_required` when wrong; 403 `sso_required` for an account its company holds to single sign-on.
   */
  confirmIdentity(proof: { password: string } | { code: string }) {
    return this.request<{ recent: true; via: "password" | "email_code" }>("api", "/v1/me/reauth/confirm", { method: "POST", json: proof });
  }
  /** Confirm with Google: the page to open (popup or system browser). Poll `reauthRecent()` until it says true. */
  startGoogleReauth() { return this.request<{ url: string }>("api", "/v1/me/reauth/google/start", { method: "POST", json: {} }); }
  /** Whether THIS device confirmed it's the person within the last ~10 minutes (sign-in, Google, password or code). */
  async reauthRecent() { return (await this.request<{ recent?: boolean }>("api", "/v1/me/reauth")).recent === true; }
  private devHeaders(): Record<string, string> { return this.opts.devEchoKey ? { "x-hermes-dev-key": this.opts.devEchoKey } : {}; }
  /** Enterprise SSO: does this work email sign in through its organization's identity provider? */
  ssoDiscover(email: string) { return this.request<SsoDiscovery>("api", `/v1/sso/discover?email=${encodeURIComponent(email)}`, { auth: false }); }
  /**
   * Enterprise SSO start URL for a full-page navigation; it finishes at /auth/callback like Google (then `oauthExchange`).
   * The start carries this device's public key: the server binds the one-time exchange to it, so only this device can finish
   * the sign-in (a link minted for another device is refused). `startUrl` is the one `ssoDiscover` returned, if any.
   */
  async ssoStartUrl(slug: string, loginHint?: string, startUrl?: string | null, opts: { app?: boolean } = {}) {
    const u = new URL(startUrl || `${this.opts.directApiUrl ?? this.opts.apiUrl}/v1/sso/${encodeURIComponent(slug)}/start`);
    const d = await this.deviceInfo();
    u.searchParams.set("platform", d.platform);
    u.searchParams.set("name", d.name);
    u.searchParams.set("publicKey", d.publicKey);
    if (opts.app) u.searchParams.set("app", "1");
    if (loginHint && !u.searchParams.has("login_hint")) u.searchParams.set("login_hint", loginHint);
    return u.toString();
  }
  /** Google/Apple start: sends this device's public key, to which the server binds the exchange (see `ssoStartUrl`). */
  /** `app: true` (installed apps): the server finishes at `tavix://auth/callback?exchange=…` instead of the web callback. */
  async oauthStart(provider: "google" | "apple", opts: { app?: boolean } = {}) { return this.request<{ url: string }>("api", `/v1/auth/oauth/${provider}/start`, { method: "POST", auth: false, json: { device: await this.deviceInfo(), ...(opts.app ? { app: true } : {}) } }); }
  /** Finishes a Google/Apple sign-in: trades the one-time `exchange` from /auth/callback for tokens. */
  async oauthExchange(exchange: string) {
    const r = await this.request<AuthResult>("api", "/v1/auth/oauth/exchange", { method: "POST", auth: false, json: { exchange, device: await this.deviceInfo() } });
    await this.save(r);
    return r;
  }
  async logout() {
    try { await this.request("api", "/v1/auth/logout", { method: "POST" }); } catch { /* already gone */ }
    await this.clear();
  }

  /** Renames one of your devices or paired computers. */
  renameDevice(id: string, name: string) { return this.request<Device>("api", `/v1/devices/${encodeURIComponent(id)}`, { method: "PATCH", json: { name } }); }
  /** Signs out every device of the account (this one included) and clears local credentials. */
  async logoutAll() {
    await this.request("api", "/v1/auth/logout-all", { method: "POST" });
    await this.clear();
  }

  // ---------- account ----------
  async me() {
    const r = await this.request<{ user: User; instance: InstanceState; settings: Settings }>("api", "/v1/me");
    this.user = r.user;
    return r;
  }
  /**
   * Permanently delete the signed-in account and its data (App Store guideline 5.1.1(v)). The caller must prove intent
   * by sending the account email; the server answers 204 and ends every session, so the local session is cleared too.
   */
  async deleteAccount(confirmEmail: string, proof: { password?: string; code?: string } = {}) {
    await this.request<void>("api", "/v1/me", { method: "DELETE", json: { email: confirmEmail.trim(), ...proof } });
    await this.clear();
  }
  /** Emails a 6-digit code that, with the account email, authorises deleting the account (for accounts without a password). */
  async sendDeleteCode() {
    const headers: Record<string, string> = this.opts.devEchoKey ? { "x-hermes-dev-key": this.opts.devEchoKey } : {};
    return this.request<{ sent: boolean; devCode?: string }>("api", "/v1/me/delete-code", { method: "POST", json: {}, headers });
  }
  /** "Download your data": starts (or returns the preparing) export; `account_export` realtime events follow it. */
  requestDataExport() { return this.request<DataExport>("api", "/v1/account/export", { method: "POST", json: {} }); }
  /** The current export, or null. */
  dataExport() { return this.request<DataExport | null>("api", "/v1/account/export"); }
  /** The zip as a Response (read `.blob()`; the file name is in content-disposition). */
  downloadDataExport(id: string) { return this.raw("api", `/v1/account/export/${encodeURIComponent(id)}/download`); }
  /** Work join screens: same as `verifyEmailStart` (emails a code that confirms the signed-in address). */
  sendVerifyEmailCode() { return this.verifyEmailStart(); }
  /** The account's devices. `includeRevoked`: removed ones too (`revokedAt` set), so old messages can still name them. */
  devices(opts: { includeRevoked?: boolean } = {}) { return this.request<Device[]>("api", opts.includeRevoked ? "/v1/devices?include=revoked" : "/v1/devices"); }
  revokeDevice(id: string) { return this.request<void>("api", `/v1/devices/${encodeURIComponent(id)}`, { method: "DELETE" }); }
  /** VAPID public key for browser web push; null when the deployment has no web push (404). */
  async vapidPublicKey(): Promise<string | null> {
    try { return (await this.request<{ publicKey: string }>("api", "/v1/push/vapid", { auth: false })).publicKey; }
    catch (e) { if (e instanceof HermesApiError && e.status === 404) return null; throw e; }
  }
  /** Registers this device's push token (notifications on for this device). `webpush` token = JSON PushSubscription.
   * `localEventReminders: true`: the app schedules calendar reminders itself, so control skips `event_reminder` pushes here. */
  setPushToken(token: string, provider: "expo" | "apns" | "fcm" | "webpush", opts: { localEventReminders?: boolean } = {}) {
    const id = this.deviceId;
    if (!id) throw new Error("Not signed in");
    return this.request<void>("api", `/v1/devices/${encodeURIComponent(id)}/push-token`, { method: "POST", json: { token, provider, ...(opts.localEventReminders !== undefined ? { localEventReminders: opts.localEventReminders } : {}) } });
  }
  /** Drops this device's push token (notifications off for this device). */
  clearPushToken() {
    const id = this.deviceId;
    if (!id) return Promise.resolve();
    return this.request<void>("api", `/v1/devices/${encodeURIComponent(id)}/push-token`, { method: "DELETE" });
  }
  instance() { return this.request<InstanceState>("api", "/v1/instance"); }
  wake() { return this.request<InstanceState>("api", "/v1/instance/wake", { method: "POST", json: {} }); }
  sleep(force = false) { return this.request<InstanceState>("api", "/v1/instance/sleep", { method: "POST", json: { force } }); }
  settings() { return this.request<Settings>("api", "/v1/settings"); }
  updateSettings(patch: Partial<Settings>) { return this.request<Settings>("api", "/v1/settings", { method: "PATCH", json: patch }); }
  /** Chat notification settings (docs/NOTIFICATIONS.md); `projectChats` maps the chats of projects with an override. */
  notifyPrefs() { return this.request<NotifyPrefs & { projectChats?: Record<string, string> }>("api", "/v1/settings/notify"); }
  /** One notification setting: global / events, or a workspace / project / chat override (`on: null` = inherit). */
  setNotifyPref(patch: NotifyPrefPatch) { return this.request<NotifyPrefs>("api", "/v1/settings/notify", { method: "PATCH", json: patch }); }
  /** Saves this device's time zone when the account's differs (the last-used device wins, like a phone's calendar), and
   *  asks the instance to apply it now. null when nothing changed. No user action: reminders and schedules follow it. */
  async syncTimeZone(current: Pick<Settings, "timeZone">): Promise<Settings | null> {
    const z = deviceTimeZone();
    if (!z || z === current.timeZone) return null;
    const s = await this.updateSettings({ timeZone: z });
    void this.refreshInstanceSettings().catch(() => undefined);
    return s;
  }
  codingEngine() { return this.request<{ engine: CodingEngine; needsChoice: boolean; connected: { claude_code: boolean; codex: boolean } }>("api", "/v1/coding/engine"); }
  connections() { return this.request<Connection[]>("api", "/v1/connections"); }
  /** Empty-chat starters for this user (catalog at once; `refreshing` → refetch once for the personalised ones). */
  starters(q: { locale?: string; tz?: string } = {}) {
    const p = new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => !!e[1])).toString();
    return this.request<StartersReply>("api", `/v1/starters${p ? `?${p}` : ""}`);
  }
  /** `access`: a capability id to allow on a connected account (least privilege: write access is asked for when needed). */
  // credentials: the API sets an HttpOnly cookie that binds the OAuth callback to this browser (a web connect then needs no
  // "Connect X to account …?" confirmation; the installed apps' system browser gets that page instead).
  startConnection(id: string, body: { access?: string } = {}) { return this.request<ConnectionStart>("api", `/v1/connections/${encodeURIComponent(id)}/start`, { method: "POST", json: body, credentials: "include" }); }
  /** Telegram own-bot flow: the token from @BotFather (checked live); returns the link that sends Start to the bot. */
  telegramOwnToken(flowId: string, token: string) { return this.request<{ bot: string; startLink: string }>("api", "/v1/connections/telegram/token", { method: "POST", json: { flowId, token } }); }
  /** Ends an in-progress connect flow (closed popup/dialog) so a late provider callback can't connect; returns the card's state. */
  cancelConnection(id: string, flowId: string) { return this.request<{ state: Connection["state"] }>("api", `/v1/connections/${encodeURIComponent(id)}/cancel`, { method: "POST", json: { flowId } }); }
  /** The flow's own outcome: connecting (pending), connected, or not_connected with `error` (denied, failed, cancelled, expired). Telegram adds its step. */
  pollConnection(id: string, flowId: string) { return this.request<{ state: Connection["state"]; account?: string; error?: string; step?: "token" | "start"; bot?: string }>("api", `/v1/connections/${encodeURIComponent(id)}/poll`, { method: "POST", json: { flowId } }); }
  completeConnection(id: string, body: { flowId?: string; token?: string; values?: Record<string, string> }) { return this.request<Connection>("api", `/v1/connections/${encodeURIComponent(id)}/complete`, { method: "POST", json: body }); }
  disconnect(id: string) { return this.request<void>("api", `/v1/connections/${encodeURIComponent(id)}`, { method: "DELETE" }); }
  /** Connector request hub (I3): ask for an app Vixi does not offer yet. One row per person and service, so asking twice is harmless. */
  requestConnector(body: { service: string; reason: string; url?: string }) { return this.request<ConnectorRequest>("api", "/v1/connector-requests", { method: "POST", json: body }); }
  connectorRequests() { return this.request<ConnectorRequest[]>("api", "/v1/connector-requests"); }
  // WhatsApp linked device: the QR comes from the user's own instance (through the edge; wakes it if asleep).
  whatsappLinkStart() { return this.request<WhatsAppLink>("edge", WHATSAPP_LINK_PATH, { method: "POST", json: {} }); }
  whatsappLinkStatus() { return this.request<WhatsAppLink>("edge", WHATSAPP_LINK_PATH); }
  /** Cancels a pairing in progress, or unlinks the linked phone (the instance reports `not_connected` to control). */
  whatsappUnlink() { return this.request<WhatsAppLink>("edge", WHATSAPP_LINK_PATH, { method: "DELETE" }); }
  // Telegram account (the user's own, Telethon QR login on their instance). 2FA: the cloud password goes
  // straight to the instance over the edge, used once (never to the control plane, never stored).
  telegramLinkStart() { return this.request<TelegramLink>("edge", TELEGRAM_LINK_PATH, { method: "POST", json: {} }); }
  telegramLinkStatus() { return this.request<TelegramLink>("edge", TELEGRAM_LINK_PATH); }
  telegramLinkPassword(password: string) { return this.request<TelegramLink>("edge", `${TELEGRAM_LINK_PATH}/password`, { method: "POST", json: { password } }); }
  telegramUnlink() { return this.request<TelegramLink>("edge", TELEGRAM_LINK_PATH, { method: "DELETE" }); }
  credentialRequests(status = "pending") { return this.request<CredentialRequest[]>("api", `/v1/credential-requests?status=${status}`); }
  fulfilCredential(id: string, values: Record<string, string>) { return this.request<{ secretRef: string }>("api", `/v1/credential-requests/${encodeURIComponent(id)}/fulfil`, { method: "POST", json: { values } }); }
  /** "Continue with Google / Apple" on a website login: nothing is saved; the user signs in on the site in the browser view (QA-160). */
  socialCredential(id: string, provider: SocialProvider, site?: string) { return this.request<void>("api", `/v1/credential-requests/${encodeURIComponent(id)}/social`, { method: "POST", json: site ? { provider, site } : { provider } }); }
  /** Saved site logins with how each signs in (password or a social account); no secrets. */
  siteLogins() { return this.request<SiteLoginRow[]>("api", "/v1/site-logins"); }
  removeSiteLogin(id: string) { return this.request<void>("api", `/v1/site-logins/${encodeURIComponent(id)}`, { method: "DELETE" }); }
  declineCredential(id: string) { return this.request<void>("api", `/v1/credential-requests/${encodeURIComponent(id)}/decline`, { method: "POST", json: {} }); }
  vault() { return this.request<Array<{ id: string; service: string; name: string; createdAt: string; lastUsedAt: string | null }>>("api", "/v1/vault"); }
  deleteVaultItem(id: string) { return this.request<void>("api", `/v1/vault/${encodeURIComponent(id)}`, { method: "DELETE" }); }
  // ---------- payments v2 (docs/PAYMENTS.md) ----------
  paymentMethods() { return this.request<PaymentMethod[]>("api", "/v1/payment-methods"); }
  /** `usage: "off_session"` when the card is for a plan (renewals charge it without the user present). */
  setupPaymentMethod(surface: "web" | "mobile", usage?: "on_session" | "off_session") {
    return this.request<{ setupIntentId: string; clientSecret: string; customerId: string; ephemeralKey?: string }>("api", "/v1/payment-methods/setup", { method: "POST", json: usage ? { surface, usage } : { surface } });
  }
  /** `fakeCard` only in fake-processor mode. */
  syncPaymentMethod(setupIntentId: string, fakeCard?: "visa" | "visa_3ds" | "declined") { return this.request<PaymentMethod>("api", "/v1/payment-methods/sync", { method: "POST", json: { setupIntentId, fakeCard } }); }
  setDefaultPaymentMethod(id: string) { return this.request<PaymentMethod[]>("api", `/v1/payment-methods/${encodeURIComponent(id)}/default`, { method: "POST", json: {} }); }
  removePaymentMethod(id: string) { return this.request<void>("api", `/v1/payment-methods/${encodeURIComponent(id)}`, { method: "DELETE" }); }
  payments(opts: { status?: string; limit?: number } = {}) {
    const q = new URLSearchParams();
    if (opts.status) q.set("status", opts.status);
    if (opts.limit) q.set("limit", String(opts.limit));
    const qs = q.toString();
    return this.request<Payment[]>("api", `/v1/payments${qs ? `?${qs}` : ""}`);
  }
  payment(id: string) { return this.request<Payment>("api", `/v1/payments/${encodeURIComponent(id)}`); }
  approvePayment(id: string, body: ApprovePaymentBody) { return this.request<Payment>("api", `/v1/payments/${encodeURIComponent(id)}/approve`, { method: "POST", json: body }); }
  /** After 3-D Secure. `fake3ds` only in fake-processor mode (docs/PAYMENTS.md). */
  syncPayment(id: string, body: { fake3ds?: "complete" | "fail" } = {}) { return this.request<Payment>("api", `/v1/payments/${encodeURIComponent(id)}/sync`, { method: "POST", json: body }); }
  declinePayment(id: string) { return this.request<Payment>("api", `/v1/payments/${encodeURIComponent(id)}/decline`, { method: "POST", json: {} }); }
  /** Cancel an approved payment the merchant hasn't completed yet (authorized / processing): token revoked, cap released. */
  cancelPayment(id: string) { return this.request<Payment>("api", `/v1/payments/${encodeURIComponent(id)}/cancel`, { method: "POST", json: {} }); }
  refundPayment(id: string, body: { amountMinor?: number; reason?: string } = {}) { return this.request<Payment>("api", `/v1/payments/${encodeURIComponent(id)}/refund`, { method: "POST", json: body }); }
  passkeys() { return this.request<Array<{ id: string; name: string; createdAt: string; lastUsedAt: string | null }>>("api", "/v1/passkeys"); }
  passkeyRegisterOptions(name?: string) { return this.request<Record<string, unknown>>("api", "/v1/passkeys/register/options", { method: "POST", json: { name } }); }
  passkeyRegisterVerify(response: unknown) { return this.request<{ id: string; name: string; createdAt: string; lastUsedAt: string | null }>("api", "/v1/passkeys/register/verify", { method: "POST", json: { response } }); }
  /** WebAuthn request options whose challenge binds this payment, route (+ card for network_token), timestamp and (when
   *  raising a spending limit with the approval) the new limits. */
  passkeyAssertOptions(paymentId: string, route: RouteKind, paymentMethodId: string | null, ts: number, raise?: LimitRaise | null) {
    return this.request<Record<string, unknown>>("api", "/v1/passkeys/assert/options", { method: "POST", json: { paymentId, route, paymentMethodId, ts, ...(raise ? { raise } : {}) } });
  }
  /** Removing needs a recent confirmation (see `confirmIdentity`) or a passkey step-up assertion as `proof`. */
  deletePasskey(id: string, proof?: unknown) { return this.request<void>("api", `/v1/passkeys/${encodeURIComponent(id)}`, { method: "DELETE", ...(proof ? { json: { proof } } : {}) }); }
  /** Mobile: registers this device's biometric-bound payment key (Ed25519 public key, base64url). */
  registerPaymentKey(publicKey: string) { return this.request<{ ok: true }>("api", "/v1/devices/payment-key", { method: "POST", json: { publicKey } }); }
  /** Legacy alias (old screens): same as payments(). */
  mandates() { return this.payments(); }
  ledger() { return this.request<unknown[]>("api", "/v1/ledger"); }
  // ---------- plans + billing (docs/BILLING.md) ----------
  billing() { return this.request<Billing>("api", "/v1/billing"); }
  /** Starts a plan on a saved card (1-month free trial when eligible). Confirm `clientSecret` (if any), then `syncBilling()`. */
  subscribe(body: SubscribeBody) { return this.request<SubscribeResult>("api", "/v1/billing/subscribe", { method: "POST", json: body }); }
  changePlan(plan: PlanId, interval: BillingInterval) { return this.request<SubscribeResult>("api", "/v1/billing/change", { method: "POST", json: { plan, interval } }); }
  cancelPlan() { return this.request<Billing>("api", "/v1/billing/cancel", { method: "POST", json: {} }); }
  resumePlan() { return this.request<Billing>("api", "/v1/billing/resume", { method: "POST", json: {} }); }
  setBillingPaymentMethod(paymentMethodId: string) { return this.request<Billing>("api", "/v1/billing/payment-method", { method: "PUT", json: { paymentMethodId } }); }
  /** After the bank confirmed (3-D Secure); `fake3ds` only with the test processor. */
  syncBilling(body: { fake3ds?: "complete" | "fail" } = {}) { return this.request<Billing>("api", "/v1/billing/sync", { method: "POST", json: body }); }
  invoices() { return this.request<BillingInvoice[]>("api", "/v1/billing/invoices"); }
  billingUsage(days = 30) { return this.request<UsageReport>("api", `/v1/billing/usage?days=${days}`); }
  /** Settings → Usage: the signed-in person's cost by kind of work, day, chat/automation and tier. */
  usageSummary(q: UsageQuery = {}) { return this.request<UsageSummary>("api", `/v1/usage${usageQueryString(q)}`); }
  usageItems(q: UsageQuery & { cursor?: string | null; limit?: number } = {}) { return this.request<UsageItems>("api", `/v1/usage/items${usageQueryString(q)}`); }
  /** The plan's daily AI allowance and where the person stands (docs/BILLING.md "Plan usage limits"). */
  planUsage() { return this.request<PlanUsage>("api", "/v1/usage/plan"); }
  /** Organization view (needs `usage.read`): everyone's usage, one member's, or the detail lines (optionally one member's). */
  orgUsageSummary(q: UsageQuery = {}) { return this.request<OrgUsageSummary>("api", `/v1/orgs/current/usage${usageQueryString(q)}`); }
  orgMemberUsage(userId: string, q: UsageQuery = {}) {
    return this.request<UsageSummary & { member: Omit<OrgUsageMember, "cost" | "requests" | "share" | "byCategory"> }>("api", `/v1/orgs/current/usage/members/${encodeURIComponent(userId)}${usageQueryString(q)}`);
  }
  orgUsageItems(q: UsageQuery & { cursor?: string | null; limit?: number; member?: string } = {}) {
    const qs = usageQueryString(q);
    const m = q.member ? `${qs ? "&" : "?"}member=${encodeURIComponent(q.member)}` : "";
    return this.request<UsageItems>("api", `/v1/orgs/current/usage/items${qs}${m}`);
  }
  /** Stripe-hosted page for billing details (address, tax ID); for a plan billed by a store: that store's subscriptions page. */
  billingPortal() { return this.request<{ url: string; kind?: "stripe_portal" | "apple_settings" | "google_play" }>("api", "/v1/billing/portal", { method: "POST", json: {} }); }
  // ---------- in-app purchases (docs/runbooks/in-app-purchases.md) ----------
  /** Before a store purchase: 409 `already_subscribed` (see `alreadySubscribedSource`) when another store provides the plan. */
  purchaseIntent(provider: SubscriptionProvider, plan: PaidPlanId) { return this.request<PurchaseIntentResult>("api", "/v1/billing/purchase-intent", { method: "POST", json: { provider, plan } }); }
  /** StoreKit 2: `Transaction.jwsRepresentation` after purchase / restore / on launch. */
  verifyApplePurchase(signedTransaction: string) { return this.request<Billing>("api", "/v1/billing/apple/verify", { method: "POST", json: { signedTransaction } }); }
  /** Play Billing: the purchase's product id + purchase token. */
  verifyGooglePurchase(productId: string, purchaseToken: string) { return this.request<Billing>("api", "/v1/billing/google/verify", { method: "POST", json: { productId, purchaseToken } }); }
  approveNode(code: string) { return this.request<{ deviceId: string; name: string }>("api", "/v1/nodes/pair/approve", { method: "POST", json: { code } }); }
  /** What a pending pairing code (computer or browser) would connect, so the approve screen can name it. 404 when expired/unknown. */
  pairInfo(code: string) { return this.request<PairInfo>("api", `/v1/nodes/pair/info?code=${encodeURIComponent(code)}`); }
  /** "Not now" on an approve screen: the requesting computer or browser stops waiting at once. 404 on older servers (ignore). */
  denyPairing(code: string) { return this.request<{ ok: true }>("api", "/v1/nodes/pair/deny", { method: "POST", json: { code } }); }
  /** The requester gave up (Cancel on its code screen): the code stops working at once. No sign-in needed. */
  cancelPairing(pairingId: string) { return this.request<{ ok: true }>("api", "/v1/nodes/pair/cancel", { method: "POST", json: { pairingId } }); }
  /** Sends a problem report (shake-to-report). `id` is also the Idempotency-Key, so sending twice stores one. */
  sendFeedback(id: string, body: Record<string, unknown>) {
    return this.request<{ id: string; received: boolean }>("api", "/v1/feedback", { method: "POST", json: { id, ...body }, headers: { "idempotency-key": id } });
  }
  audit() { return this.request<unknown[]>("api", "/v1/audit"); }

  // ---------- control room: your computers, remote approvals, emergency stop (docs/handoffs/control-room-server-todo.md) ----------
  /** Your paired computers and browsers with their live state (instance). `computer_status` is absent on older instances. */
  async computers(): Promise<ComputerNode[]> {
    // The account's devices count too: the plan limit is on them, and a Mac paired but never connected is not live.
    const [nodes, devices] = await Promise.all([this.nodes(), this.devices().catch(() => null)]);
    return mergePairedComputers(nodes, devices);
  }
  /** The instance's own list of connected computers and browsers (no paired-but-offline rows: see `computers`, DeviceStore). */
  async nodes(): Promise<ComputerNode[]> {
    const r = await this.request<{ nodes?: ComputerNode[] }>("edge", "/u/hermes-cloud/nodes");
    return Array.isArray(r?.nodes) ? r.nodes : [];
  }
  /** Computer actions waiting for a yes/no from you. Empty on an instance without remote approvals (404 is treated as none). */
  async nodeApprovals(): Promise<NodeApproval[]> {
    try {
      const r = await this.request<{ approvals?: NodeApproval[] }>("edge", "/u/hermes-cloud/node-approvals");
      return Array.isArray(r.approvals) ? r.approvals : [];
    } catch (e) {
      if (e instanceof HermesApiError && (e.status === 404 || e.status === 405)) return [];
      throw e;
    }
  }
  /**
   * Allow or deny a computer action. An Allow MUST carry `proof` (made with `signNodeApproval`): the computer verifies it against this
   * phone's biometric payment key and ignores anything else; the instance only relays it. A Decline needs none.
   * Returns false when it is no longer pending (the Mac answered first, or it timed out: 409/404). Throws 403 `signature_rejected`
   * when the computer did not accept the proof (the request stays open).
   */
  async answerNodeApproval(id: string, allow: boolean, proof?: NodeApprovalProof): Promise<boolean> {
    try {
      await this.request<unknown>("edge", `/u/hermes-cloud/node-approvals/${encodeURIComponent(id)}`, { method: "POST", json: allow && proof ? { allow, ...proof } : { allow } });
      return true;
    } catch (e) {
      if (e instanceof HermesApiError && (e.status === 409 || e.status === 404)) return false;
      throw e;
    }
  }
  /** Emergency stop on one computer: denies what is pending and ends the session. There is deliberately no resume: that is done on the Mac. */
  /** Who runs the agent and what each paired device does (control GET /v1/runner/placement; 404 on older servers). */
  runnerPlacement() { return this.request<RunnerPlacement>("api", "/v1/runner/placement"); }
  /** "Prefer this computer" from any screen (control POST /v1/runner/preferred, the same placement fact the desktop app's
   *  toggle sets; `deviceId: null` clears the choice). 404 on older servers. */
  setPreferredRunner(deviceId: string | null) { return this.request<{ ok: true }>("api", "/v1/runner/preferred", { method: "POST", json: { deviceId } }); }
  /** Short text helper (title, commit message, or next follow-up prompt suggestion) billed to the signed-in user. */
  assistText(kind: "title" | "commit" | "followup", text: string, signal?: AbortSignal) {
    return this.request<{ text: string; model: string }>("api", "/v1/assist/text", { method: "POST", json: { kind, text }, signal });
  }
  emergencyStopNode(id: string) { return this.request<{ stopped: boolean }>("edge", `/u/hermes-cloud/nodes/${encodeURIComponent(id)}/stop`, { method: "POST", json: {} }); }

  // ---------- admin ----------
  admin = {
    /** Newest first; `q` filters by email/name on the server, `limit`/`offset` page (default 1000 users). */
    users: (o: { q?: string; limit?: number; offset?: number } = {}) => this.request<unknown[]>("api", `/v1/admin/users${qs(o)}`),
    instances: () => this.request<unknown[]>("api", "/v1/admin/instances"),
    action: (userId: string, action: "wake" | "sleep" | "restart") => this.request<unknown>("api", `/v1/admin/instances/${encodeURIComponent(userId)}/${action}`, { method: "POST", json: {} }),
    logs: (userId: string, tail = 200) => this.request<{ lines: string[] }>("api", `/v1/admin/instances/${encodeURIComponent(userId)}/logs?tail=${tail}`),
    stats: () => this.request<Record<string, unknown>>("api", "/v1/admin/stats"),
    /** Env of an instance's swarm service as name -> value length (never values): why did it boot without its model key? */
    instanceEnv: (userId: string) => this.request<{ env: { lengths: Record<string, number>; duplicates: string[] } | null }>("api", `/v1/admin/instances/${encodeURIComponent(userId)}/env`),
    alerts: (o: { limit?: number; offset?: number } = {}) => this.request<unknown[]>("api", `/v1/admin/alerts${qs(o)}`),
    usage: (days = 30) => this.request<Record<string, unknown>>("api", `/v1/admin/usage?days=${days}`),
    /** Deletes a QA/eval throwaway account (@example.com only) by user id or email; idempotent (`alreadyGone`). */
    deleteTestAccount: (account: string) => this.request<{ deleted: boolean; alreadyGone: boolean; userId: string | null; email: string | null }>("api", `/v1/admin/test-accounts/${encodeURIComponent(account)}`, { method: "DELETE" }),
  };

}
