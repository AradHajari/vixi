"""A confirmed model lock on a named custom provider no longer fails every turn (QA-016 / QA-018).

The Vixi model picker locks a chat to ``{provider: "custom:hermes-cloud", model}`` (sidecar ``model_choice.py``,
the Vixi model proxy is the named custom provider ``providers.hermes-cloud``). The agent reports a named custom
provider as plain ``custom``, so ``_turn_runtime_metadata``'s literal comparison raised "confirmed model lock runtime
mismatch" after EVERY turn of a chat with a tier pick: the reply was replaced by "Something went wrong", the run was
stored as failed with the real final answer in its error field, and the retry path re-saved the user message.

Upstream already treats ``custom`` and ``custom:<name>`` as one provider family when it matches credentials
(``hermes_cli/runtime_provider.py``); the lock check now does the same. The model is still compared exactly.

Upstream PR: "api_server: confirmed model lock accepts the agent's 'custom' for a named custom provider".
"""
from pathlib import Path

from install import edit, must_contain

API = "gateway/platforms/api_server.py"
OLD = ("            if (expected_provider and actual_provider != expected_provider) or (\n"
       "                expected_model and actual_model != expected_model):\n")
NEW = ("            if (expected_provider and actual_provider != expected_provider\n"
       "                    # Vixi p18: a named custom provider runs as plain \"custom\" (QA-016)\n"
       "                    and not (expected_provider.startswith(\"custom:\") and actual_provider == \"custom\")) or (\n"
       "                expected_model and actual_model != expected_model):\n")


def apply(root: Path) -> list[Path]:
    return [edit(root / API, (OLD, NEW))]


def verify(root: Path) -> None:
    must_contain(root / API, 'expected_provider.startswith("custom:") and actual_provider == "custom"')
