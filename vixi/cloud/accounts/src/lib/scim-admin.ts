import { randomUUID } from "node:crypto";
import { isAPIError } from "better-auth/api";
import { ApiError, type ApiUser } from "./api";
import { recordAudit } from "./audit";
import { getAuth, AUTH_BASE_PATH } from "./auth";
import { flushScimChanges, SCIM_PATH, SCIM_SCOPES, SCIM_TOKEN_DAYS } from "./scim";

/**
 * The organization's directory connection, as its owners and admins manage it (`/api/org/scim`).
 * Every operation is Better Auth's managed SCIM connection catalog (server-only endpoints) scoped
 * to the caller's organization; tokens are returned once and stored only as a digest.
 */

export interface ScimCredential {
  credentialId: string;
  status: string;
  expiresAt: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface ScimStatus {
  baseUrl: string;
  connection: { connectionId: string; status: string; createdAt: string } | null;
  credentials: ScimCredential[];
}

interface ManagedConnection {
  connectionId: string;
  status: string;
  createdAt: Date | string;
}
interface ManagedCredential {
  credentialId: string;
  status: string;
  expiresAt: Date | string;
  createdAt: Date | string;
  lastUsedAt: Date | string | null;
}

const iso = (d: Date | string | null): string | null => (d === null ? null : new Date(d).toISOString());

export function scimBaseUrl(): string {
  return `${new URL(process.env.VIXI_BASE_URL ?? "http://localhost").origin}${AUTH_BASE_PATH}${SCIM_PATH}`;
}

function expiry(): Date {
  return new Date(Date.now() + SCIM_TOKEN_DAYS * 24 * 60 * 60 * 1000);
}

/** Better Auth's API errors as Vixi API errors (the catalog's 404 and 409 reach the admin). */
async function call<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (isAPIError(err)) {
      const status = typeof err.statusCode === "number" ? err.statusCode : 400;
      throw new ApiError(status, status === 404 ? "not_found" : status === 409 ? "conflict" : "invalid_request", err.message);
    }
    throw err;
  }
}

async function activeConnection(orgId: string): Promise<ManagedConnection | null> {
  const { connections } = (await call(() => getAuth().api.listSCIMManagedConnections({ body: { provisioningDomainId: orgId } }))) as {
    connections: ManagedConnection[];
  };
  return connections.find((c) => c.status === "active") ?? null;
}

export async function scimStatus(orgId: string): Promise<ScimStatus> {
  const connection = await activeConnection(orgId);
  if (!connection) return { baseUrl: scimBaseUrl(), connection: null, credentials: [] };
  const state = (await call(() =>
    getAuth().api.getSCIMManagedConnection({ body: { connectionId: connection.connectionId, provisioningDomainId: orgId } }),
  )) as { credentials: ManagedCredential[] };
  return {
    baseUrl: scimBaseUrl(),
    connection: { connectionId: connection.connectionId, status: connection.status, createdAt: iso(connection.createdAt) as string },
    credentials: state.credentials.map((c) => ({
      credentialId: c.credentialId,
      status: c.status,
      expiresAt: iso(c.expiresAt) as string,
      createdAt: iso(c.createdAt) as string,
      lastUsedAt: iso(c.lastUsedAt),
    })),
  };
}

/** Connect the directory: a new connection and its first token (shown once). */
export async function connectScim(actor: ApiUser, orgId: string): Promise<{ token: string; status: ScimStatus }> {
  if (await activeConnection(orgId)) throw new ApiError(409, "conflict", "Directory sync is already connected. Rotate its token instead.");
  const created = (await call(() =>
    getAuth().api.createSCIMManagedConnection({
      body: { creationRequestId: randomUUID(), provisioningDomainId: orgId, actorId: actor.id, scopes: [...SCIM_SCOPES], expiresAt: expiry() },
    }),
  )) as { token: string; connection: ManagedConnection };
  await recordAudit({ userId: actor.id, orgId, action: "scim.connected", data: { connection: created.connection.connectionId } });
  return { token: created.token, status: await scimStatus(orgId) };
}

/** A new token for the connection (shown once); the previous one keeps working until revoked. */
export async function rotateScimToken(actor: ApiUser, orgId: string): Promise<{ token: string; status: ScimStatus }> {
  const connection = await activeConnection(orgId);
  if (!connection) throw new ApiError(404, "not_found", "Directory sync is not connected.");
  const rotated = (await call(() =>
    getAuth().api.rotateSCIMManagedCredential({
      body: { connectionId: connection.connectionId, provisioningDomainId: orgId, actorId: actor.id, scopes: [...SCIM_SCOPES], expiresAt: expiry() },
    }),
  )) as { token: string; credential: ManagedCredential };
  await recordAudit({ userId: actor.id, orgId, action: "scim.token_rotated", data: { credential: rotated.credential.credentialId } });
  return { token: rotated.token, status: await scimStatus(orgId) };
}

export async function revokeScimToken(actor: ApiUser, orgId: string, credentialId: string): Promise<ScimStatus> {
  const connection = await activeConnection(orgId);
  if (!connection) throw new ApiError(404, "not_found", "Directory sync is not connected.");
  if (!credentialId.startsWith("ba_scim_credential_")) throw new ApiError(400, "invalid_request", "Unknown token.");
  await call(() =>
    getAuth().api.revokeSCIMManagedCredential({
      body: { connectionId: connection.connectionId, provisioningDomainId: orgId, credentialId, actorId: actor.id },
    }),
  );
  await recordAudit({ userId: actor.id, orgId, action: "scim.token_revoked", data: { credential: credentialId } });
  return scimStatus(orgId);
}

/**
 * Disconnect the directory: its tokens stop working and everyone it manages (created or linked)
 * leaves the organization; owners stay. To stop syncing but keep everyone, revoke the tokens instead.
 */
export async function disconnectScim(actor: ApiUser, orgId: string): Promise<ScimStatus> {
  const connection = await activeConnection(orgId);
  if (!connection) throw new ApiError(404, "not_found", "Directory sync is not connected.");
  await call(() =>
    getAuth().api.decommissionSCIMManagedConnection({
      body: { connectionId: connection.connectionId, provisioningDomainId: orgId, actorId: actor.id },
    }),
  );
  await flushScimChanges();
  await recordAudit({ userId: actor.id, orgId, action: "scim.disconnected", data: { connection: connection.connectionId } });
  return scimStatus(orgId);
}
