"""Per-site cookie scoping (QA-160): which cookies a sign-in may keep and restore."""
from hermes_cloud import site_session as ss


def test_site_key_groups_hosts_of_one_site():
    assert ss.site_key("www.instacart.com") == "instacart.com"
    assert ss.site_key("https://auth.uber.com/login") == "uber.com"
    assert ss.site_key("shop.example.co.uk") == "example.co.uk"
    assert ss.site_key("localhost") == "" and ss.site_key("") == ""


def test_pick_keeps_only_in_scope_bounded_cookies():
    cookies = [{"name": "a", "value": "1", "domain": ".uber.com", "junk": 1}, {"name": "b", "value": "2", "domain": ".google.com"},
               {"name": "", "value": "x", "domain": ".uber.com"}, {"name": "big", "value": "x" * 5000, "domain": ".uber.com"}, "nope"]
    assert ss.pick("uber.com", cookies) == [{"name": "a", "value": "1", "domain": ".uber.com"}]


def test_for_restore_drops_expired_and_planted():
    out = ss.for_restore("uber.com", [{"name": "s", "value": "1", "domain": "uber.com", "expires": -1},
                                      {"name": "e", "value": "1", "domain": "uber.com", "expires": 5},
                                      {"name": "p", "value": "1", "domain": "bank.com"}])
    assert [c["name"] for c in out] == ["s"] and "expires" not in out[0]
    assert ss.for_restore("uber.com", "bad") == []
