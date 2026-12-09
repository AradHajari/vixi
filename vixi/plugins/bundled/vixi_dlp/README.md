# vixi-dlp

Data-loss rules for Vixi: credentials, payment card numbers, bank and national id numbers, and words you
list are kept from the model, stopped when typed, or need your approval before a tool sends them.

## What it checks

| Kind | Found by | Default |
|---|---|---|
| `secret` | Upstream's credential redactor (`agent/redact.py`): API keys, tokens, private keys, passwords in assignments, connection strings | block |
| `term` | The `terms` setting: words or phrases, case-insensitive, whole words | block (off with no words) |
| `card` | Brand prefix and length, then Luhn | block |
| `iban` | Country length (SWIFT registry), then mod-97 | approve |
| `ssn` | `123-45-6789`, or 9 digits after "SSN"; impossible area/group/serial refused | approve |
| `sin` | `130 692 544`, or 9 digits after "SIN"; Luhn | approve |
| `email` | Address syntax | allow |
| `phone` | 10 to 15 digits written as a phone number (with `+` or separators) | allow |

Actions:

- `allow`: nothing.
- `approve`: the model may see it. A tool call carrying it goes to the human approval prompt.
- `redact`: the model sees `[REDACTED:<kind>]` instead.
- `block`: as `redact`. A typed message carrying it is not sent (upstream keeps a "withheld" placeholder in
  its place), and a tool call carrying it is refused.

## Where it applies

- **Every model request**, through upstream's `llm_request` middleware: turn requests and side questions.
  Auxiliary requests (chat titles, context compression, vision, MoA) go through `aux_llm_request`, a
  small Vixi addition (`vixi/UPSTREAM-EDITS.md`). The whole request is scanned: the system prompt
  (memory included), your messages, tool results and tool-call arguments. Identifiers, media and
  provider-signed thinking blocks are left as they are. The transcript you see keeps your own text.
- **Typed messages** (`pre_llm_call`): a `block` kind stops the turn before any request.
- **Tool calls** (`pre_tool_call`): `block` refuses the call; `approve` asks you first.

The scans fail closed: a request the scan cannot check is sent with its text withheld, and a tool call the
check cannot inspect is refused.

## The log

`plugin-data/vixi-dlp/dlp.db` records each finding: when, where (typed message, model request, tool call),
kind, action and count. It never stores the text. A value resent on every call of a session (the history)
is logged once per session. `/dlp` shows the rules and the last 7 days.

## Turn it on

It ships under `vixi/plugins/bundled/`, **off**. Turn it on per profile in the desktop app (Capabilities →
Plugins → vixi-dlp) or with `hermes plugins enable vixi-dlp`, then set `actions` and `terms` in its settings:

```yaml
plugins:
  enabled: [vixi-dlp]
  entries:
    vixi-dlp:
      settings:
        actions: {email: redact, iban: block}
        terms: [Project Falcon, Acme merger]
```

An organization can pin these keys in the agent's managed config scope (`/etc/hermes/config.yaml`), so a
member cannot turn the rules off.

## Not covered

- Text you read yourself in the app, files you download, and messages delivered to chat platforms are
  not filtered: the rules guard what leaves for the model and what tools send.
- A typed message with an `approve` kind is sent (approval applies to tool calls only); use `redact` or
  `block` to keep it from the model.
- Health information (legacy Vixi's keyword detector) is not carried: its false-positive rate was high.

## How to verify

`scripts/run_tests.sh vixi/plugins/bundled/vixi_dlp/tests`: detectors (real numbers and look-alikes), the
policy, request redaction for Chat Completions, Anthropic Messages and Responses payloads, the hooks, the
log, the plugin loaded by upstream's real plugin manager, and real agent turns and an auxiliary call
against a local OpenAI-compatible stub (no model).
