"""Vixi brand layer for the Python backend (gateway, agent, CLI).

Modules:
    brand     the copy rules shared with the renderer (vixi/brand/copy-rules.json) and helpers to apply them
    identity  the agent's identity sentence and the SOUL.md seed
    cli       the CLI banner wordmark and skin branding
    logs      log lines and a detached gateway's stdio log (installed from hermes_logging)
    switches  the Nous surfaces Vixi turns off (VIXI_SWITCHES in vixi/desktop/services.ts)
    telemetry, diagnostics, telegram_setup, gemini_account, nous_portal
              each keeps one Nous surface off where it runs (shared metrics, `debug share --nous`,
              Telegram QR setup, the Solstice Gemini sign-in)
    connectors app connections (hosted connectors) against Vixi's broker and credential instead of Nous's
    home      the `vixi` command's home (~/.vixi, %LOCALAPPDATA%\\vixi), never a Hermes install's
    bedrock   host AWS credentials never select Bedrock on their own

Upstream modules call into this package from a few marked lines, each listed in vixi/UPSTREAM-EDITS.md.
"""
