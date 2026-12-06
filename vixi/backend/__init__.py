"""Vixi brand layer for the Python backend (gateway, agent, CLI).

Modules:
    brand     the copy rules shared with the renderer (vixi/brand/copy-rules.json) and helpers to apply them
    identity  the agent's identity sentence and the SOUL.md seed
    cli       the CLI banner wordmark and skin branding
    logs      log lines and a detached gateway's stdio log (installed from hermes_logging)

Upstream modules call into this package from a few marked lines, each listed in vixi/UPSTREAM-EDITS.md.
"""
