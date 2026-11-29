"""Run by desktop.sh inside the proof container. Real node (Computer + DirectDriver) against the real cua-driver 0.38.0 on Linux (Xvfb + AT-SPI + Mousepad)."""
import asyncio, json, logging, sys, tempfile
from pathlib import Path
logging.basicConfig(level=logging.INFO, format="%(name)s %(message)s", stream=sys.stdout)
from hermes_node.tools.computer import Computer
from hermes_node.tools import ToolError

def short(o):
    return json.dumps(o, default=str)[:700]

async def main():
    home = Path(tempfile.mkdtemp())
    asked = []
    async def approval(summary, kind, t):
        asked.append(summary); return True
    c = Computer(home, approval=approval)
    out = {}
    out["supported"] = c.supported()
    out["status0"] = await c.status()
    apps = await c.installed_apps()
    out["installed"] = [a for a in apps if "mousepad" in a["id"].lower() or a["never"]][:10]
    mp = next(a["id"] for a in apps if a["id"] == "org.xfce.mousepad")
    out["set_apps"] = await c.set_apps([mp])
    out["status1"] = {k: v for k, v in (await c.status()).items() if k in ("supported", "ready", "permissions", "installed")}
    la = await c.invoke("list_apps", {})
    out["list_apps"] = [a.get("bundle_id") for a in la["result"]["apps"]]
    lw = await c.invoke("list_windows", {})
    wins = lw["result"]["windows"]; out["list_windows"] = wins
    w = wins[0]; pid, wid = w["pid"], w["window_id"]
    st = await c.invoke("get_window_state", {"pid": pid, "window_id": wid})
    out["images"] = [(i["mime"], len(i["data"])) for i in st.get("images", [])]
    text = next(e for e in c.mem.snapshots.values() if isinstance(e, dict) and e.get("role") == "text")
    r = await c.invoke("type_text", {"pid": pid, "window_id": wid, "element_token": text["element_token"], "text": "hello from vixi"})
    out["type_text"] = r["result"]
    await c.invoke("get_window_state", {"pid": pid, "window_id": wid})
    out["doc_after_type"] = [e.get("label") or e.get("value") for e in c.mem.snapshots.values() if isinstance(e, dict) and e.get("role") == "text"]
    for keys in (["cmd", "a"], ["cmd", "c"]):
        try:
            r = await c.invoke("hotkey", {"pid": pid, "window_id": wid, "keys": keys}); out[f"hotkey {keys}"] = r["result"]
        except ToolError as e:
            out[f"hotkey {keys}"] = f"ToolError {e.code}: {e}"
        await c.invoke("get_window_state", {"pid": pid, "window_id": wid})
    try:
        r = await c.invoke("press_key", {"pid": pid, "window_id": wid, "key": "end"}); out["press_key"] = r["result"]
    except ToolError as e:
        out["press_key"] = f"ToolError {e.code}: {e}"
    await c.invoke("get_window_state", {"pid": pid, "window_id": wid})
    text = next(e for e in c.mem.snapshots.values() if isinstance(e, dict) and e.get("role") == "text")
    r = await c.invoke("set_value", {"pid": pid, "window_id": wid, "element_token": text["element_token"], "value": "set by the node"})
    out["set_value"] = r["result"]
    b = await c.invoke("batch", {"steps": [{"action": "get_window_state", "args": {"pid": pid, "window_id": wid}},
                                           {"action": "click", "args": {"pid": pid, "window_id": wid, "x": 300, "y": 300}}]})
    out["batch"] = b["result"]
    try:
        await c.invoke("launch_app", {"bundle_id": "org.xfce.mousepad-settings"})
    except ToolError as e:
        out["launch_not_allowed"] = e.code
    r = await c.invoke("launch_app", {"bundle_id": mp}); out["launch_app"] = {k: r["result"].get(k) for k in ("pid", "running", "note", "refusal", "windows")}
    out["asked"] = len(asked)
    await c.emergency_stop_driver()
    for k, v in out.items():
        print("##", k, short(v))

asyncio.run(main())
