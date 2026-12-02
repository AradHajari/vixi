// Entry of the Docker policy proxy image (services/control/Dockerfile target `docker-proxy`). Config from env:
//   ENV_ID (required, the hermes.env label of the environment served), PROXY_TOKEN (bearer token control must send),
//   ALLOW_UNAUTH_PROXY ("1" to permit running without PROXY_TOKEN in local dev only),
//   INSTANCE_NETWORK (control's value, when it sets one), USER_IMAGE_RE (anchored regex: the only images an instance may run; unset = none),
//   ALLOW_NPROC_LIMIT (1 = runc hosts only),
//   SANDBOX_FIREWALL (1 = firewall every sandbox before it starts; needs INSTANCE_NETWORK and no swarm), with
//   SANDBOX_GATEWAY_ADDR and SANDBOX_BLOCK (a comma list of IPv4 ranges): sandbox-firewall.ts FirewallOptions,
//   WORKER_CONSTRAINT, JOB_IMAGE (pinned docker CLI image), CAP_ADD (comma list, default drivers/docker USER_CAP_ADD), PORT, DOCKER_SOCKET.
import { createDockerProxy } from "./docker-proxy";
import { isCidr4, isIp4 } from "./sandbox-firewall";

const env = process.env;
const envId = env.ENV_ID ?? "";
if (!/^[0-9a-f]{16}$/.test(envId)) { console.error("docker-proxy: ENV_ID (16 hex) is required"); process.exit(1); }
if (!env.PROXY_TOKEN) {
  if (env.ALLOW_UNAUTH_PROXY === "1") {
    console.warn("docker-proxy: PROXY_TOKEN unset (ALLOW_UNAUTH_PROXY=1): any client on the network may call it (policy still applies)");
  } else {
    console.error("docker-proxy: PROXY_TOKEN is required (set ALLOW_UNAUTH_PROXY=1 only for local dev)");
    process.exit(1);
  }
}
const network = env.INSTANCE_NETWORK ?? "";
if (network && (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(network) || network === "host" || network === "none")) { console.error("docker-proxy: INSTANCE_NETWORK must be a bridge network name"); process.exit(1); }
const list = (name: string, ok: (s: unknown) => boolean) => {
  const v = (env[name] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!v.every(ok)) { console.error(`docker-proxy: ${name} must be a comma list of IPv4 addresses`); process.exit(1); }
  return v;
};
const firewallOn = env.SANDBOX_FIREWALL === "1";
if (!firewallOn && env.SANDBOX_FIREWALL && env.SANDBOX_FIREWALL !== "0") { console.error("docker-proxy: SANDBOX_FIREWALL must be 1 or 0"); process.exit(1); }
if (firewallOn && !env.PROXY_TOKEN) { console.error("docker-proxy: SANDBOX_FIREWALL is for real installs, which need PROXY_TOKEN"); process.exit(1); }
if (firewallOn && (!network || env.WORKER_CONSTRAINT !== "")) { console.error("docker-proxy: SANDBOX_FIREWALL needs INSTANCE_NETWORK and an empty WORKER_CONSTRAINT"); process.exit(1); }
const gatewayAddr = list("SANDBOX_GATEWAY_ADDR", isIp4)[0];
const server = createDockerProxy({
  firewall: firewallOn ? { network, gatewayAddr, block: list("SANDBOX_BLOCK", isCidr4) } : undefined,
  socketPath: env.DOCKER_SOCKET || "/var/run/docker.sock",
  envId,
  token: env.PROXY_TOKEN || undefined,
  // Set but empty = no swarm, as for control.
  constraint: env.WORKER_CONSTRAINT ?? "node.labels.role==worker",
  imageRe: env.USER_IMAGE_RE ? new RegExp(env.USER_IMAGE_RE) : /(?!)/, // unset = no image may run
  jobImage: env.JOB_IMAGE || "docker:27-cli",
  network: network || undefined,
  allowNprocLimit: env.ALLOW_NPROC_LIMIT === "1",
  capAdd: env.CAP_ADD ? env.CAP_ADD.split(",").map((s) => s.trim()).filter(Boolean) : undefined, // default USER_CAP_ADD
});
const port = Number(env.PORT || 2375);
server.listen(port, () => console.log(JSON.stringify({ level: "info", msg: "docker-proxy listening", port, envId })));
for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => server.close(() => process.exit(0)));
