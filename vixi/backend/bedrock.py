"""Vixi never lands on Amazon Bedrock by itself.

Upstream's ``resolve_provider("auto")`` ends with an implicit rung: AWS credentials on the host (``~/.aws``,
SSO, env) select Bedrock when nothing else is configured. On a machine whose owner uses Bedrock elsewhere,
a fresh Vixi home would then skip first-run setup and chat through Bedrock. Vixi turns that rung off, so a
fresh home has no provider until the person picks one (Vixi account, an API key, a Claude subscription).
Choosing Bedrock explicitly (``model.provider: bedrock``) still works.

Upstream's tests run with upstream's behaviour (``tests/conftest.py`` sets :data:`ENABLED` false and
:data:`ENABLED_ENV` to ``0``); ``tests/vixi_provider`` covers Vixi's.
"""

from __future__ import annotations

import os

ENABLED = True
ENABLED_ENV = "VIXI_NO_IMPLICIT_BEDROCK"


def implicit_bedrock_allowed() -> bool:
    """False while Vixi's rule is on: host AWS credentials never select Bedrock."""
    return not (ENABLED and os.environ.get(ENABLED_ENV, "1") != "0")
