"""The MCP OAuth client-id metadata document (CIMD) MCP servers fetch to identify the client is Vixi's.

The agent presents ``https://tavix.dev/oauth/client-metadata.json`` (served from vixi/site/public); the document
is upstream's (apps/docs/public/oauth/client-metadata.json) with only the name and URLs changed.
"""

from __future__ import annotations

import json
from pathlib import Path

from tools.mcp.auth import flows

ROOT = Path(__file__).resolve().parents[2]
VIXI_DOC = ROOT / "vixi/site/public/oauth/client-metadata.json"
UPSTREAM_DOC = ROOT / "apps/docs/public/oauth/client-metadata.json"
IDENTITY = {
    "client_id": "https://tavix.dev/oauth/client-metadata.json",
    "client_name": "Vixi",
    "client_uri": "https://tavix.dev",
    "logo_uri": "https://tavix.dev/icon-512.png",
}


def test_the_agent_presents_vixis_document():
    assert flows._CIMD_CLIENT_METADATA_URL == IDENTITY["client_id"]
    assert flows._is_valid_cimd_url(flows._CIMD_CLIENT_METADATA_URL)


def test_the_document_names_vixi_and_is_otherwise_upstreams():
    vixi, upstream = json.loads(VIXI_DOC.read_text()), json.loads(UPSTREAM_DOC.read_text())
    assert {k: vixi[k] for k in IDENTITY} == IDENTITY
    assert {k: v for k, v in vixi.items() if k not in IDENTITY} == {k: v for k, v in upstream.items() if k not in IDENTITY}
    assert vixi.keys() == upstream.keys()


def test_the_document_declares_every_pinned_callback():
    """A server rejects a redirect the document does not list (exact match), so the pinned ports must agree."""
    declared = set(json.loads(VIXI_DOC.read_text())["redirect_uris"])
    expected = {f"http://{host}:{port}/callback" for port in flows._CIMD_PORTS for host in flows._CIMD_REDIRECT_HOSTS}
    assert declared == expected


def test_the_logo_is_served():
    assert (ROOT / "vixi/site/public/icon-512.png").is_file()
