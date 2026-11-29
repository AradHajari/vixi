"""An approved payment of a turn that a hard stop cut off (SIGKILL, power loss, a sign-out that outran the drain) is
cancelled at the next start: the in-process list is gone with the process, so the open ids are kept on disk."""
import json

import pytest

from hermes_cloud.hermes_plugin import payments


@pytest.fixture()
def calls(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    payments._OPEN.clear()
    log = []
    status = {"pay_1": "authorized", "pay_2": "proposed", "pay_3": "succeeded"}

    def fake(method, path, body=None):
        log.append((method, path))
        pid = path.split("/")[2]
        if method == "GET":
            return 200, {"id": pid, "status": status[pid], "route": "merchant_account", "routes": [{"kind": "merchant_account"}],
                         "merchant": {"name": "Uber"}}
        return 200, {"id": pid, "status": "canceled"}
    monkeypatch.setattr(payments, "_call", fake)
    return log


def test_open_ids_are_kept_on_disk_and_forgotten_with_the_payment(tmp_path, calls):
    payments._track("s1", "pay_1", {"merchant": {"name": "Uber"}})
    assert json.loads((tmp_path / payments.OPEN_FILE).read_text()) == {"pay_1": "s1"}
    payments._forget_open("pay_1")
    assert not (tmp_path / payments.OPEN_FILE).exists()


def test_the_next_start_cancels_an_approved_payment_and_keeps_one_still_waiting(tmp_path, calls):
    (tmp_path / payments.OPEN_FILE).write_text(json.dumps({"pay_1": "s1", "pay_2": "s1", "pay_3": "s2"}))
    out = payments.cancel_stale_open()
    assert out == ["pay_1"]
    assert ("POST", "/payments/pay_1/cancel") in calls
    assert not any(m == "POST" and p != "/payments/pay_1/cancel" for m, p in calls)   # proposed: the person may still decide
    assert not (tmp_path / payments.OPEN_FILE).exists()                              # nothing left to sweep twice


def test_a_control_that_cannot_answer_keeps_the_ids_for_the_next_try(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setattr(payments, "_call", lambda *a, **k: (503, {"error": {"code": "agent_unavailable"}}))
    (tmp_path / payments.OPEN_FILE).write_text(json.dumps({"pay_1": "s1"}))
    assert payments.cancel_stale_open() == []
    assert json.loads((tmp_path / payments.OPEN_FILE).read_text()) == {"pay_1": "s1"}
