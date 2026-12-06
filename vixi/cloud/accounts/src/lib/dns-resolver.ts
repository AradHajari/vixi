import dnsPromises, { Resolver } from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";

/**
 * `VIXI_DNS_RESOLVER` ("host:port"): the DNS server SSO domain verification asks for its TXT
 * record (a private resolver, or the dev mock). Better Auth's SSO plugin calls
 * `resolveTxt` from `node:dns/promises`; `setServers` there does not move the default promise
 * resolver on current Node, so TXT lookups go through a dedicated Resolver instead.
 */
export function setTxtResolver(server: string | undefined): void {
  const target = server?.trim();
  if (!target) return;
  const resolver = new Resolver();
  resolver.setServers([target]);
  dnsPromises.resolveTxt = resolver.resolveTxt.bind(resolver);
  syncBuiltinESMExports();
}
