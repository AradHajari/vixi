"""``vixi-computer``: the computer-use provider of a Vixi Cloud agent.

While the owner shares their computer from the Vixi desktop app, upstream's ``computer_use`` tool acts on
that computer: every backend call is carried over the owner's relay connection
(:class:`vixi.relay.computer.VixiComputerBackend`). Otherwise it is upstream's ``cua`` provider for the
container's own screen, unchanged. Selected by ``computer_use.backend: vixi-computer``, which the agent
image's start-up step writes. Upstream's tool layer (schema, approvals, hard blocks) is untouched.
"""

from __future__ import annotations

from tools.computer_use.backend import ComputerUseBackend, ComputerUseProvider


class VixiComputerProvider(ComputerUseProvider):
    name = "vixi-computer"
    display_name = "Your computer (shared from the Vixi desktop app)"

    def create_backend(self, *, permission_mode: str) -> ComputerUseBackend:
        from vixi.relay.computer import VixiComputerBackend
        return VixiComputerBackend(permission_mode=permission_mode)

    def is_available(self) -> bool:
        from vixi.relay.computer import _fallback_available
        from vixi.relay.hub import HUB
        return HUB.computer_ready() or _fallback_available()


def register(ctx):
    ctx.register_computer_use_provider(VixiComputerProvider())
