export interface MockIdp {
  issuer: string;
  clientId: string;
  clientSecret: string;
  port: number;
  /** host:port of the TXT-answering DNS server, for dns.setServers. */
  dnsServer: string;
  log: string[];
  setIdentity(who: { email: string; name?: string } | null): void;
  setTxt(name: string, value: string): void;
  close(): Promise<void>;
}

export function startMockIdp(opts?: {
  host?: string;
  port?: number;
  dnsPort?: number;
  issuer?: string;
  clientId?: string;
  clientSecret?: string;
}): Promise<MockIdp>;
