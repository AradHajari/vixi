# gVisor for sandboxes (Linux)

[gVisor](https://gvisor.dev) puts a user-space kernel between a sandbox and your server's kernel. We recommend it for any
server with users you do not fully trust.

1. Install `runsc`: https://gvisor.dev/docs/user_guide/install/
2. Make it Docker's default runtime, with gVisor's own network stack, in `/etc/docker/daemon.json`:

   ```json
   {
     "default-runtime": "runsc",
     "runtimes": { "runsc": { "path": "/usr/local/bin/runsc" } }
   }
   ```

   Control starts sandboxes with the daemon's default runtime. Their small network holder always uses `runc`. Vixi's own
   services also move to `runsc` unless you add `runtime: runc` to them in a compose override. We recommend that for
   `postgres` and `docker-proxy`.
3. Restart Docker and check it: `docker run --rm busybox dmesg` shows a gVisor banner.
4. Install with `./install.sh --gvisor`. On an existing install, append `:docker-compose.gvisor.yml` to `COMPOSE_FILE` in
   `.env`, then run `./vixi-ctl.sh down` and `./vixi-ctl.sh up`.

**Why there is a separate network layout.** Docker's built-in DNS does not work inside gVisor on user-defined networks.
With this option, sandboxes run on Docker's default bridge, and the gateway's four ports are published on that bridge's
address only (172.17.0.1; set `DOCKER0_ADDRESS` if yours differs). Every other container on the default bridge can reach
those ports too, so run nothing else there. If a host firewall such as ufw blocks containers from reaching the host,
allow 172.17.0.0/16 to 172.17.0.1 on ports 8080, 8081, 4000 and 8700. The sandbox firewall
([SECURITY-MODEL.md](SECURITY-MODEL.md)) works here too, with rules made for gVisor. They need Linux 5.16 or newer; on an
older kernel, sandboxes do not start. The runtime must be called `runsc`. Use it only with this layout: without it,
sandboxes do not start.
