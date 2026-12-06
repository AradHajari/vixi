"""Computer relay: a Vixi Cloud agent uses the owner's own computer and Chrome.

The Vixi desktop app (or ``python -m vixi.relay``) opens one outbound WebSocket to the owner's cloud
agent, authenticated with the owner's Vixi access token. Nothing listens on the owner's machine.
Over that socket the agent reaches two upstream transports on the owner's machine:

* **Chrome**, through the Chrome DevTools Protocol. The agent side serves a loopback CDP endpoint
  inside the container and publishes it as upstream's live ``/browser connect`` override, so
  ``browser_exec``, ``browser_cdp``, ``browser_dialog`` and ``browser_vault`` drive the owner's
  Chrome exactly as they drive any connected Chrome.
* **The desktop**, through upstream's ``computer_use`` backend interface. The agent's
  ``vixi_computer`` provider forwards each backend call; the desktop runs it on upstream's
  cua-driver backend (or a dry-run backend that only records actions).

Upstream's tool layer stays in charge on the agent: approvals, hard blocks and URL policy run there
before anything is sent. The desktop side adds the owner's consent for this sharing session, a
visible indicator, an instant stop and an audit log.

Modules: ``protocol`` (frames), ``owner`` (token and owner check), ``audit``, ``computer``
(backend serialization, the agent-side backend and the dry-run backend), ``hub`` (agent side),
``client`` (desktop side), ``desktop`` (the desktop backend's start/stop/status manager).
See ``vixi/docs/computer-relay.md``.
"""
