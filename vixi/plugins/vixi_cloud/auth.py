"""Owner-only sign-in for a hosted Vixi agent.

``VixiOwnerOIDCProvider`` is upstream's ``SelfHostedOIDCProvider`` (discovery, PKCE, ID-token
verification against the issuer's JWKS, refresh, revocation) with one extra rule: the verified
ID token's ``sub`` must be the instance owner's user id (``VIXI_OWNER_SUB``). Every Vixi agent
trusts the same issuer and client, so without this check any Vixi AI account could open any
agent. The check sits in ``_session``, which upstream calls on every path that turns a verified
token into a session (sign-in, refresh, per-request verification).
"""

from __future__ import annotations

import hmac
import logging
import os
from typing import Any, Optional

from hermes_cli.dashboard_auth import InvalidCodeError, Session
from plugins.dashboard_auth._shared import DEFAULT_TOKEN_LEEWAY_SECONDS, SkipRegistration
from plugins.dashboard_auth.self_hosted import SelfHostedOIDCProvider

logger = logging.getLogger(__name__)

ENV_ISSUER = "VIXI_OIDC_ISSUER"
ENV_CLIENT_ID = "VIXI_OIDC_CLIENT_ID"
ENV_OWNER_SUB = "VIXI_OWNER_SUB"

# offline_access: the Vixi issuer then returns a refresh token, so a session outlives one ID token.
SCOPES = "openid profile email offline_access"


class VixiOwnerOIDCProvider(SelfHostedOIDCProvider):
    """Self-hosted OIDC sign-in that admits exactly one account: the instance owner."""

    name = "vixi"
    display_name = "Vixi AI"
    # Only the owner's account can ever get a session, so upstream's "everyone who signs in acts
    # as you" warning (dashboard_auth.single_owner) does not apply.
    single_account = True

    _owner_sub: str = ""

    def __init__(
        self, *, issuer: str, client_id: str, owner_sub: str, scopes: str = SCOPES,
        id_token_leeway: float = DEFAULT_TOKEN_LEEWAY_SECONDS,
    ) -> None:
        owner_sub = (owner_sub or "").strip()
        if not owner_sub:
            raise ValueError("owner_sub is required")
        super().__init__(issuer=issuer, client_id=client_id, scopes=scopes, id_token_leeway=id_token_leeway)
        self._owner_sub = owner_sub

    @property
    def owner_sub(self) -> str:
        return self._owner_sub

    def rejection_message(self) -> str:
        return (
            "This Vixi belongs to a different Vixi AI account. "
            f"Sign out at {self._issuer} and sign in with the account that owns it.")

    def _session(self, id_token: str, refresh_token: str, claims: dict[str, Any]) -> Session:
        session = super()._session(id_token, refresh_token, claims)
        if not self._owner_sub or not hmac.compare_digest(
                session.user_id.encode("utf-8"), self._owner_sub.encode("utf-8")):
            # Log who was refused, never a token.
            logger.warning(
                "vixi sign-in: refused account %r (%s); this instance belongs to %r",
                session.user_id, session.email or "no email", self._owner_sub)
            raise InvalidCodeError(self.rejection_message())
        return session

    def verify_session(self, *, access_token: str) -> Optional[Session]:
        # Upstream maps an unverifiable token to None but calls ``_session`` outside that guard,
        # so a verified token for another account must be turned into None here as well.
        try:
            return super().verify_session(access_token=access_token)
        except InvalidCodeError:
            return None


def settings_from_env() -> dict[str, Any]:
    """Constructor kwargs from the container environment (``SkipRegistration`` if incomplete)."""
    values = {name: (os.environ.get(name) or "").strip() for name in (ENV_ISSUER, ENV_CLIENT_ID, ENV_OWNER_SUB)}
    missing = [name for name, value in values.items() if not value]
    if missing:
        raise SkipRegistration(
            "Vixi sign-in is not configured: set "
            f"{', '.join(missing)} (the agent container gets these from the Vixi provisioner).",
            level="warning")
    return {"issuer": values[ENV_ISSUER], "client_id": values[ENV_CLIENT_ID], "owner_sub": values[ENV_OWNER_SUB]}
