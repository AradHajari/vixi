"""Session origin (PUT /hermes-cloud/sessions/:id/meta, first write wins) and session devices: storage (sessions.py) and
the plugin's read-only device choice + turn block (hermes_plugin/session_devices.py). devices-live contract A."""
import json

import pytest

from hermes_cloud import sessions
from hermes_cloud.hermes_plugin import session_devices as sd

MAC = "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b"
PC = "11111111-2222-4333-8444-555555555555"
NODE = {"kind": "node", "deviceId": MAC, "name": "Alex's MacBook", "os": "macos"}
CLOUD = {"kind": "cloud", "deviceId": None, "name": "Vixi cloud", "os": "web"}
NODES = [{"id": MAC, "node_id": "mbp-alex", "name": "Alex's MacBook", "os": "macos", "online": True, "computer": True},
         {"id": PC, "node_id": "win-box", "name": "Gaming PC", "os": "windows", "online": False, "computer": True},
         {"id": "b1", "node_id": "chrome", "name": "Chrome", "os": "chrome", "online": True, "computer": False}]


def test_meta_first_write_wins_and_validates(tmp_path):
    meta = sessions.SessionMeta(tmp_path)
    assert meta.get("s1") is None
    assert meta.set_origin("s1", NODE) == (NODE, True)
    cloud = {"kind": "cloud", "deviceId": None, "name": "Vixi cloud", "os": None}
    assert meta.set_origin("s1", cloud) == (NODE, False)       # later writes change nothing, return the stored one
    assert meta.set_origin("s2", cloud) == (cloud, True)
    assert meta.get("s1") == NODE
    for bad in (None, {"kind": "phone", "name": "x"}, {"kind": "node", "deviceId": None, "name": "x"},
                {"kind": "cloud", "deviceId": "not-a-uuid", "name": "x"}, {"kind": "cloud", "name": ""},
                {"kind": "cloud", "name": "x", "os": "beos"}):
        with pytest.raises(ValueError):
            meta.set_origin("s3", bad)
    assert meta.get("s3") is None


def test_storage_origin_connect_default_disconnect_use(tmp_path):
    meta = sessions.SessionMeta(tmp_path)
    meta.set_origin("s1", NODE)
    v = meta.devices("s1")
    assert v["defaultDeviceId"] == MAC and v["devices"][0]["addedBy"] == "origin" and v["devices"][0]["isDefault"]
    assert meta.devices("s2") == {"devices": [], "defaultDeviceId": None}
    v = meta.connect("s1", PC)
    assert v["defaultDeviceId"] == MAC and v["devices"][1]["addedBy"] == "user"   # the chat had a default: kept
    v = meta.connect("s1", PC, default=True)
    assert v["defaultDeviceId"] == PC and [d["isDefault"] for d in v["devices"]] == [False, True]
    assert meta.use("s1", MAC, at=1000.0) is True
    assert meta.use("s1", MAC, at=1010.0) is False             # a stamp alone re-reports at most once a minute
    v = meta.disconnect("s1", PC)
    assert v["defaultDeviceId"] == MAC and v["devices"][1]["state"] == "disconnected"
    assert v["devices"][0]["lastUsedAt"] == 1010000
    v = meta.disconnect("s1", MAC)
    assert v["defaultDeviceId"] is None and all(d["state"] == "disconnected" for d in v["devices"])
    meta.use("s1", PC)                                           # a disconnected device stays disconnected
    assert meta.devices("s1")["devices"][1]["state"] == "disconnected"
    # cloud chat: the first computer used joins as agent and becomes the default
    meta.set_origin("c1", CLOUD)
    assert meta.use("c1", PC.upper()) is True
    v = meta.devices("c1")
    assert v["defaultDeviceId"] == PC and v["devices"][0]["addedBy"] == "agent"
    meta.copy_devices("s1", "branch")
    assert meta.devices("branch")["devices"] == meta.devices("s1")["devices"]
    meta.forget("s1")
    assert meta.devices("s1")["devices"] == []


def test_chat_from_before_devices_keeps_its_origin(tmp_path):
    meta = sessions.SessionMeta(tmp_path)
    meta.set_origin("old", NODE)
    db = meta._db()
    with db:
        db.execute("DELETE FROM session_devices")             # as written before this table existed
    db.close()
    assert meta.devices("old")["defaultDeviceId"] == MAC      # implied
    v = meta.connect("old", PC)
    assert [(d["deviceId"], d["addedBy"], d["isDefault"]) for d in v["devices"]] == [(MAC, "origin", True), (PC, "user", False)]


@pytest.fixture()
def chats(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setattr(sd.client, "nodes_list", lambda: {"ok": True, "nodes": NODES})
    sd._turn_of.clear()
    meta = sessions.SessionMeta(tmp_path)
    meta.set_origin("node-chat", NODE)
    meta.set_origin("cloud-chat", CLOUD)
    return meta


def test_pick_defaults_allows_named_and_refuses_disconnected(chats):
    args = {"command": "ls"}
    assert sd.pre_tool_call("node_run", "node-chat", args) is None and args["node"] == MAC
    for tool in ("node_run", "node_read_file", "node_write_file", "node_put_file", "node_list_files", "computer_use"):
        a = {"node": "Gaming PC", "path": "x"}
        assert sd.pre_tool_call(tool, "node-chat", a) is None and a["node"] == "Gaming PC"   # another computer is fine now
    assert sd.pre_tool_call("nodes_list", "node-chat", {}) is None
    chats.connect("node-chat", PC)
    chats.disconnect("node-chat", PC)
    for ref in ("Gaming PC", "win-box", PC, "gam"):
        out = sd.pre_tool_call("node_run", "node-chat", {"command": "ls", "node": ref})
        assert out["action"] == "block" and out["message"].startswith("The user disconnected Gaming PC from this chat, so nothing was run.")
    a = {"command": "ls", "node": "alex"}
    assert sd.pre_tool_call("node_run", "node-chat", a) is None and a["node"] == MAC
    chats.disconnect("node-chat", MAC)
    b = {"command": "ls"}
    msg = sd.pick("node_run", "node-chat", b)                 # none connected: refused, never "the only paired computer"
    assert "node" not in b and msg.startswith("The user disconnected Alex's MacBook and Gaming PC from this chat")
    assert "reconnect it in the chat's device menu, or continue without a computer" in msg


def test_cloud_and_unknown_sessions_unchanged(chats):
    for sid in ("cloud-chat", "no-meta", None):
        a = {"command": "ls", "node": "Gaming PC"}
        assert sd.pre_tool_call("node_run", sid, a) is None and a["node"] == "Gaming PC"
        b = {"command": "ls"}
        assert sd.pick("node_run", sid, b) is None and "node" not in b


def test_node_handler_applies_the_choice(chats, monkeypatch):
    from hermes_cloud import hermes_plugin
    sent = []
    monkeypatch.setattr(hermes_plugin.client, "node_action", lambda action, body: sent.append((action, body)) or {"ok": True})
    run = hermes_plugin._node_handler("node_run")
    assert json.loads(run({"command": "ls"}, session_id="node-chat")) == {"ok": True}
    assert sent == [("run", {"command": "ls", "node": MAC, "session_id": "node-chat"})]
    chats.connect("node-chat", PC)
    chats.disconnect("node-chat", PC)
    out = json.loads(run({"command": "ls", "node": "Gaming PC"}, session_id="node-chat"))
    assert out["error"]["code"] == "device_disconnected" and len(sent) == 1


def test_turn_block_once_per_turn(chats, monkeypatch):
    out = sd.pre_llm_call(session_id="node-chat", turn_id="t1")
    assert out["context"] == ("Devices in this chat: Alex's MacBook (default, online, macOS). Other paired computers you "
                              "can use when the user asks: Gaming PC. Use node=<name> to work on a specific one; several "
                              "devices can be used in the same chat. " + sd.NAMED_RULE)
    assert sd.pre_llm_call(session_id="node-chat", turn_id="t1") is None       # not repeated within a turn
    assert sd.pre_llm_call(session_id="cloud-chat", turn_id="t2")["context"].startswith("Devices in this chat: none yet.")
    monkeypatch.setattr(sd.client, "nodes_list", lambda: {"ok": True, "nodes": NODES[2:]})
    assert sd.pre_llm_call(session_id="node-chat", turn_id="t3") is None        # no paired computer: nothing


def test_removed_computer_is_never_the_default(chats, monkeypatch):
    """QA-094: the chat row may still name a computer the user removed; it must not be filled in as the node."""
    monkeypatch.setattr(sd.client, "nodes_list", lambda: {"ok": True, "nodes": [n for n in NODES if n["id"] != MAC]})
    b = {"command": "ls"}
    assert sd.pick("node_run", "node-chat", b) is None and "node" not in b


def test_removed_device_leaves_every_chat(tmp_path):
    """A computer removed in Devices is no device of any chat: rows go, a chat that started on it has no implied row."""
    meta = sessions.SessionMeta(tmp_path)
    meta.set_origin("s1", NODE)
    meta.connect("s1", PC)
    meta.set_origin("old", NODE)
    db = meta._db()
    with db:
        db.execute("DELETE FROM session_devices WHERE session='old'")   # a chat from before the table: implied origin row
    db.close()
    meta.set_origin("c1", CLOUD)
    meta.use("c1", PC)
    assert meta.forget_device(MAC.upper()) == ["old", "s1"]
    assert [d["deviceId"] for d in meta.devices("s1")["devices"]] == [PC] and meta.devices("s1")["defaultDeviceId"] == PC
    assert meta.devices("old") == {"devices": [], "defaultDeviceId": None}
    assert meta.connect("old", PC)["devices"][0]["deviceId"] == PC          # materialising does not bring it back
    assert meta.keep_devices(set()) == []                                    # an empty answer prunes nothing
    assert meta.keep_devices({MAC}) == ["c1", "old", "s1"] and meta.devices("c1")["devices"] == []


def test_two_computers_with_one_name_in_the_turn_block():
    twin = "6f1d0000-4a5e-4f60-8a7b-9c0d1e2f3a4b"
    nodes = [{"id": MAC, "name": "MacBook", "os": "macos", "online": True, "computer": True},
             {"id": twin, "name": "MacBook", "os": "macos", "online": False, "computer": True}]
    rows = [{"deviceId": MAC, "state": "connected", "isDefault": True}]
    text = sd.turn_context(rows, nodes)
    # both ids start with 6f1d: the suffix grows until it tells them apart
    assert "MacBook #6f1d2 (default, online, macOS)" in text and "can use when the user asks: MacBook #6f1d0." in text
    names = sd.refs(nodes)
    assert sd.find(names[MAC], nodes)["id"] == MAC and sd.find(names[twin], nodes)["id"] == twin
    assert sd.find("MacBook", nodes) is None and sd.find(twin, nodes)["id"] == twin


class _Hands:
    def __init__(self, nodes):
        from hermes_cloud.hands import HandsRouter

        async def nop(frame):
            return None
        self.r = HandsRouter(nop)
        self.r.nodes = nodes


async def test_sidecar_refuses_a_disconnected_computer_even_when_the_plugin_could_not(tmp_path):
    """The plugin's refusal fails open when its nodes_list fails; the sidecar holds the node list and decides."""
    import time
    from types import SimpleNamespace
    from hermes_cloud.agent import Agent
    from hermes_cloud.hands import HandsError, Node
    meta = sessions.SessionMeta(tmp_path)
    meta.set_origin("node-chat", NODE)
    mac = Node(device_id=MAC, node_id="mbp-alex", name="mbp", display_name="Alex's MacBook", last_seen=time.time(), caps=["terminal"])
    pc = Node(device_id=PC, node_id="win-box", name="Gaming PC", last_seen=time.time(), caps=["terminal"])
    a = SimpleNamespace(session_meta=meta, hands=_Hands({MAC: mac}).r)
    pick = lambda sid, ref: Agent.pick_device(a, sid, ref)   # noqa: E731
    assert (await pick("node-chat", None)).device_id == MAC         # the chat's default
    assert (await pick("cloud-chat", None)).device_id == MAC        # no device yet: the only paired computer
    meta.disconnect("node-chat", MAC)
    for ref in (None, "Alex's MacBook", MAC, "mbp"):
        with pytest.raises(HandsError) as e:                         # disconnected: not the default, not by name, not by id
            await pick("node-chat", ref)
        assert e.value.code == "device_disconnected"
        assert e.value.message.startswith("The user disconnected Alex's MacBook from this chat, so nothing was run.")
    a.hands.nodes[PC] = pc
    with pytest.raises(HandsError) as e:                             # another paired computer is never the silent fallback
        await pick("node-chat", None)
    assert e.value.code == "device_disconnected"
    assert (await pick("node-chat", "Gaming PC")).device_id == PC   # naming another computer is allowed
    del a.hands.nodes[MAC]                                           # the Mac was removed: its row no longer counts
    assert (await pick("node-chat", None)).device_id == PC


def test_a_named_computer_gets_the_node_tools_first():
    """Live turns reached for cloud terminal/read_file first when the message named a connected computer: the block
    always carries the rule, and a message naming one adds a per-turn nudge."""
    nodes = [{"id": MAC, "name": "Studio", "os": "macos", "online": True, "computer": True},
             {"id": PC, "name": "Gaming PC", "os": "windows", "online": True, "computer": True}]
    rows = [{"deviceId": MAC, "state": "connected", "isDefault": True}]
    plain = sd.turn_context(rows, nodes, "what's the weather")
    assert sd.NAMED_RULE in plain and "This message names" not in plain
    named = sd.turn_context(rows, nodes, "list the files in Downloads on my gaming pc please")
    assert "This message names Gaming PC: start with node_* tools on it." in named
    assert sd.named_in("studios are nice", nodes) == [] and sd.named_in("on Studio.", nodes) == ["Studio"]
