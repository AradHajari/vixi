import httpx
import pytest

from hermes_node import cli
from hermes_node.control import InsecureUrl, require_secure_url, trust_private_hosts
from hermes_node.server import ServerError, discover, parse_origin, validate

O = "https://vixi.example.com"


def doc(**kw):
    return {"service": "vixi", "edition": "self-hosted", "apiUrl": O, "edgeUrl": "wss://edge.vixi.example.com", "webUrl": O, **kw}


@pytest.mark.parametrize("typed,origin", [("vixi.example.com", O), (f"{O}/app", O), ("192.168.1.20:8080", "http://192.168.1.20:8080"),
                                          ("localhost:8080", "http://localhost:8080")])
def test_addresses(typed, origin):
    assert parse_origin(typed) == origin


@pytest.mark.parametrize("typed", ["", "http://vixi.example.com", "http://vixi.local", "https://u:p@x.example", "https://api.tavix.dev",
                                   "ftp://x.example", "https://x.example/?a", "http://0x7f.1", "http://169.254.169.254"])
def test_refused_addresses(typed):
    with pytest.raises(ServerError):
        parse_origin(typed)


def test_endpoints_are_checked_and_other_hosts_reported():
    s = validate(doc(), O)
    assert (s.api_url, s.edge_url, s.other_hosts, s.insecure) == (O, "https://edge.vixi.example.com", (), False)
    assert validate(doc(apiUrl="https://api.other.example"), O).other_hosts == ("api.other.example",)
    for bad in ("http://vixi.example.com", "https://127.0.0.1", "https://10.0.0.1", "https://api.tavix.dev", "javascript:1", "https://a@b.example"):
        with pytest.raises(ServerError):
            validate(doc(apiUrl=bad), O)
    with pytest.raises(ServerError):
        validate(doc(service="other"), O)


async def test_redirects_are_not_followed():
    seen = []

    def handler(req):
        seen.append(str(req.url))
        return httpx.Response(302, headers={"location": "https://evil.example/"})

    with pytest.raises(ServerError):
        await discover(O, httpx.MockTransport(handler))
    assert seen == [f"{O}/.well-known/vixi.json"]


async def test_other_hosts_need_a_yes(capsys):
    t = httpx.MockTransport(lambda r: httpx.Response(200, json=doc(apiUrl="https://api.other.example")))
    assert await cli._find_server(O, False, True, t) is None
    assert "api.other.example" in capsys.readouterr().out
    assert (await cli._find_server(O, True, True, t)).api_url == "https://api.other.example"


def test_plain_http_only_to_the_chosen_private_address():
    assert cli.private_http_hosts("http://192.168.1.20:8080", "https://10.0.0.2", "http://8.8.8.8") == ["192.168.1.20"]
    try:
        trust_private_hosts(["192.168.1.20", "8.8.8.8", "vixi.local"])
        assert require_secure_url("http://192.168.1.20:8080")
        for bad in ("http://192.168.1.21", "http://8.8.8.8", "http://vixi.local"):
            with pytest.raises(InsecureUrl):
                require_secure_url(bad)
    finally:
        trust_private_hosts([])
