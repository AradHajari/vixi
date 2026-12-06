"""Shopify Admin GraphQL client: one shop, one token, safe retries, normalized results.

* Auth: an Admin API access token (``shpat_…``, a custom app's token), or a Dev Dashboard app's
  client id + secret exchanged with the client-credentials grant for the shop the app is installed on.
  Tokens only go to ``https://<shop>.myshopify.com``.
* Reads retry on throttling (``THROTTLED``, 429) and 5xx, waiting what Shopify's cost data says.
  Writes are never retried: a failure after sending is reported as "may have been applied".
* Every ``userErrors`` list in a response is collected, so a refused write is never reported as done.
"""

from __future__ import annotations

import json
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Optional

SHOP_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,60}\.myshopify\.com$")
API_VERSION_RE = re.compile(r"^\d{4}-(01|04|07|10)$")
MAX_DOCUMENT = 100_000
MAX_RESPONSE = 500_000
TIMEOUT = 30
READ_ATTEMPTS = 3


class ShopifyError(Exception):
    """Safe to show: never contains the token."""


def normalize_shop(value: Any) -> str:
    shop = str(value or "").strip().lower()
    shop = re.sub(r"^https?://", "", shop).split("/")[0]
    if shop and "." not in shop:
        shop += ".myshopify.com"
    if not SHOP_RE.match(shop):
        raise ShopifyError("shop must be the store's myshopify.com domain, e.g. my-store.myshopify.com")
    return shop


def collect_user_errors(node: Any, path: str = "") -> list[dict[str, Any]]:
    found: list[dict[str, Any]] = []
    if isinstance(node, dict):
        for key, value in node.items():
            if key.lower().endswith("usererrors") and isinstance(value, list):
                for err in value:
                    if isinstance(err, dict):
                        found.append({"at": path.strip(".") or key, "field": err.get("field"),
                                      "message": err.get("message"), "code": err.get("code")})
            else:
                found.extend(collect_user_errors(value, f"{path}.{key}"))
    elif isinstance(node, list):
        for item in node:
            found.extend(collect_user_errors(item, path))
    return found


class TokenSource:
    """Static token, or client credentials exchanged (and refreshed) on demand."""

    def __init__(self, shop: str, *, token: str = "", client_id: str = "", client_secret: str = "",
                 opener: Callable = urllib.request.urlopen, base_url: Optional[str] = None,
                 clock: Callable[[], float] = time.monotonic):
        if not token and not (client_id and client_secret):
            raise ShopifyError("Shopify is not connected: set SHOPIFY_ACCESS_TOKEN (custom app Admin API token) "
                               "or SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET (Dev Dashboard app)")
        self._shop, self._static = shop, token
        self._client = (client_id, client_secret)
        self._open, self._base = opener, base_url or f"https://{shop}"
        self._clock = clock
        self._cached: Optional[tuple[str, float]] = None
        self._lock = threading.Lock()

    @property
    def kind(self) -> str:
        return "custom_app_token" if self._static else "client_credentials"

    def token(self) -> str:
        if self._static:
            return self._static
        with self._lock:
            if self._cached and self._cached[1] > self._clock() + 60:
                return self._cached[0]
            body = urllib.parse.urlencode({"grant_type": "client_credentials", "client_id": self._client[0],
                                           "client_secret": self._client[1]}).encode()
            req = urllib.request.Request(self._base + "/admin/oauth/access_token", data=body, method="POST",
                                         headers={"Content-Type": "application/x-www-form-urlencoded",
                                                  "Accept": "application/json"})
            try:
                with self._open(req, timeout=TIMEOUT) as resp:
                    payload = json.loads(resp.read() or b"{}")
            except urllib.error.HTTPError as exc:
                raise ShopifyError(f"Shopify refused the app credentials ({exc.code}). Check the client id and "
                                   "secret, and that the app is installed on this store.") from None
            except (urllib.error.URLError, OSError, ValueError):
                raise ShopifyError("Could not reach Shopify to get an access token.") from None
            token = str(payload.get("access_token") or "")
            if not token:
                raise ShopifyError("Shopify returned no access token.")
            self._cached = (token, self._clock() + float(payload.get("expires_in") or 3600))
            return token


class ShopifyClient:
    def __init__(self, shop: str, tokens: TokenSource, *, api_version: str = "2026-10",
                 base_url: Optional[str] = None, opener: Callable = urllib.request.urlopen,
                 sleep: Callable[[float], None] = time.sleep):
        if not API_VERSION_RE.match(api_version):
            raise ShopifyError("api_version must look like 2026-10")
        self.shop, self.api_version = shop, api_version
        self._tokens = tokens
        self._url = f"{base_url or 'https://' + shop}/admin/api/{api_version}/graphql.json"
        self._open, self._sleep = opener, sleep

    def execute(self, document: str, variables: Optional[dict] = None, *, write: bool) -> dict[str, Any]:
        """Run one document; returns ``{ok, data, errors, user_errors, cost, truncated}``."""
        if len(document.encode()) > MAX_DOCUMENT:
            raise ShopifyError("the GraphQL document is too large (100 KB maximum)")
        body = json.dumps({"query": document, "variables": variables or {}}).encode()
        attempts = 1 if write else READ_ATTEMPTS
        for attempt in range(1, attempts + 1):
            req = urllib.request.Request(self._url, data=body, method="POST", headers={
                "Content-Type": "application/json", "Accept": "application/json",
                "X-Shopify-Access-Token": self._tokens.token(), "User-Agent": "Vixi"})
            try:
                with self._open(req, timeout=TIMEOUT) as resp:
                    raw = resp.read(MAX_RESPONSE + 1)
            except urllib.error.HTTPError as exc:
                if exc.code in (401, 403):
                    raise ShopifyError(f"Shopify refused the access token ({exc.code}). Reconnect the store or "
                                       "check the app's scopes.") from None
                if exc.code == 429 or exc.code >= 500:
                    if attempt < attempts:
                        self._sleep(_retry_after(exc.headers.get("Retry-After"), attempt))
                        continue
                    if write:
                        raise ShopifyError(f"Shopify answered {exc.code} to the change; it may or may not have been "
                                           "applied. Check the store before trying again.") from None
                    raise ShopifyError(f"Shopify answered {exc.code}; try again in a moment.") from None
                raise ShopifyError(f"Shopify answered {exc.code}.") from None
            except (urllib.error.URLError, OSError) as exc:
                if write:
                    raise ShopifyError("The connection to Shopify failed while sending the change; it may or may "
                                       "not have been applied. Check the store before trying again.") from None
                if attempt < attempts:
                    self._sleep(_retry_after(None, attempt))
                    continue
                raise ShopifyError(f"Could not reach Shopify ({type(exc).__name__}).") from None
            truncated = len(raw) > MAX_RESPONSE
            try:
                payload = json.loads(raw[:MAX_RESPONSE]) if not truncated else {}
            except ValueError:
                raise ShopifyError("Shopify answered with something that is not JSON.") from None
            errors = payload.get("errors") or []
            if isinstance(errors, (str, dict)):
                errors = [errors if isinstance(errors, dict) else {"message": errors}]
            cost = (payload.get("extensions") or {}).get("cost")
            throttled = any(((e.get("extensions") or {}).get("code") == "THROTTLED") for e in errors
                            if isinstance(e, dict))
            if throttled and attempt < attempts:
                self._sleep(_throttle_wait(cost, attempt))
                continue
            data = payload.get("data")
            return {
                "ok": not errors and not truncated and not collect_user_errors(data),
                "data": data, "errors": [_error(e) for e in errors],
                "user_errors": collect_user_errors(data), "cost": cost,
                "truncated": truncated or None,
            }
        raise ShopifyError("Shopify kept throttling the request; try again shortly.")  # pragma: no cover


def _error(err: Any) -> dict[str, Any]:
    if not isinstance(err, dict):
        return {"message": str(err)}
    return {"message": err.get("message"), "code": (err.get("extensions") or {}).get("code"),
            "path": err.get("path")}


def _retry_after(header: Optional[str], attempt: int) -> float:
    try:
        return max(0.5, min(float(header or 0) or 2.0 ** attempt, 10.0))
    except ValueError:
        return min(2.0 ** attempt, 10.0)


def _throttle_wait(cost: Any, attempt: int) -> float:
    try:
        status = cost["throttleStatus"]
        needed = float(cost.get("requestedQueryCost") or 0) - float(status["currentlyAvailable"])
        return max(0.5, min(needed / float(status["restoreRate"]), 10.0))
    except (KeyError, TypeError, ValueError, ZeroDivisionError):
        return min(2.0 ** attempt, 10.0)
