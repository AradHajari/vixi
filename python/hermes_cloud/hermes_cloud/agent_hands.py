"""Device routing, node/computer tools, coder feed, and user-browser relay mixin for Agent (PY-19)."""
from __future__ import annotations

import asyncio
import base64
import binascii
import json
import logging
import time
from pathlib import Path
from typing import Any
from urllib.parse import quote, unquote

from . import browser as browser_tools
from . import factory_policy, node_put
from .files import FileError
from .hands import CAP_BROWSER, CAP_COMPUTER, HandsError, Node, root_session
from .hermes_plugin import session_devices
from .hermes_plugin.screen import MAX_IMAGE_B64 as SHOT_MAX_B64, MAX_IMAGES as SHOT_MAX_IMAGES
from .node_jobs import JOB_MAX_S
from .screen_view import TOOK_OVER_MESSAGE

log = logging.getLogger("hermes_cloud.agent")

DEVICE_REACHED_CODES = frozenset({"node_timeout", "node_dropped", "rpc_error"})
DEVICE_USED_AFTER_S = 2.0
# sidecar action -> node tool of a durable coding run (node cap ``coder.durable``)
CODER_DURABLE = {"coder-start": "coder.start", "coder-events": "coder.events", "coder-send": "coder.send",
                 "coder-approve": "coder.approve", "coder-cancel": "coder.cancel", "coder-list": "coder.list"}


def _bad_method() -> tuple[int, Any]:
    return 405, {"error": {"code": "invalid", "message": "method not allowed"}}


class AgentHandsMixin:
    """Node/device/browser tool dispatch mixin for :class:`hermes_cloud.agent.Agent`."""

    async def pick_device(self, session_id: str | None, ref: Any, cap: str | None = CAP_COMPUTER) -> Node:
        """Which computer a node tool call of this chat goes to, or HandsError. The plugin answers the same early
        (hermes_plugin/session_devices.pick); this is the rule that holds, with the node list the sidecar owns:

        * ``ref`` omitted: the chat's default device, else its only connected one. A chat whose computers were all
          disconnected by the user is refused (``device_disconnected``), never handed "the only paired computer". A chat
          with no device yet falls back to the only paired computer (several: ``node_required``).
        * ``ref`` named: any paired computer (names renamed in Devices are refreshed), except one the user disconnected
          from this chat: ``device_disconnected``.

        A swarm helper uses its root chat's devices."""
        ref = ref.strip() if isinstance(ref, str) and ref.strip() else None
        root = (root_session(session_id) or session_id) if session_id else None
        rows = (await asyncio.to_thread(self.session_meta.devices, root))["devices"] if root else []
        paired = {n.device_id.lower(): n for n in self.hands.nodes.values() if n.is_computer()}
        rows = [d for d in rows if d["deviceId"] in paired]   # a removed computer is no device of the chat (QA-094)
        off = {d["deviceId"] for d in rows if d["state"] == "disconnected"}
        if ref is None:
            connected = [d["deviceId"] for d in rows if d["state"] == "connected"]
            ref = session_devices.devices_view(rows)["defaultDeviceId"] or (connected[0] if len(connected) == 1 else None)
            if ref is None and rows and not connected:
                raise HandsError("device_disconnected", session_devices.refusal([paired[d["deviceId"]].label for d in rows]))
        n = await self.hands.resolve_fresh(ref, cap)
        if n.device_id.lower() in off:
            raise HandsError("device_disconnected", session_devices.refusal(n.label))
        return n

    async def device_call(self, *, session_id: Any = None, ref: Any = None, tool: str, args: dict[str, Any],
                          cap: str | None = CAP_COMPUTER, run: Any = None, ctx: dict[str, Any] | None = None,
                          **invoke_kw: Any) -> dict[str, Any]:
        """THE path of every node tool call (node_tool, node_run jobs, node_put_file): device choice and the disconnect
        refusal (pick_device), the live-screens activity (begin / end), the call itself (``HandsRouter.invoke`` on the
        chosen device, with the chat's session id) and the chat's "used this computer" record. Nothing else calls
        ``hands.invoke`` for a computer, so no path can skip one of them.

        ``run(node, invoke)``: a call made of several invokes (a file sent in chunks) under one activity; ``invoke(tool,
        args, **kw)`` is the bound call. ``ctx`` (out): ``dev`` and ``act``, for a caller that ends the caption before
        the call ends (a job moved to the background). Raises HandsError.

        The use is recorded only when a call reached the device: it answered, or was running when it timed out or
        dropped. A refusal, an offline computer or a busy screen records nothing."""
        sid = str(session_id) if session_id else None
        n = await self.pick_device(sid, ref, cap)
        dev = n.device_id
        if tool.startswith("computer.") and self.screen_view.computer_taken_over(dev):
            # the user took this computer over from the live view: Vixi's computer tools wait (docs/SCREEN-VIEW.md)
            raise HandsError("user_took_over", TOOK_OVER_MESSAGE)
        act = self.screen_view.begin(sid, dev, tool, args)
        if ctx is not None:
            ctx.update(dev=dev, act=act)
        reached = False

        async def invoke(t: str = tool, a: dict[str, Any] = args, **kw: Any) -> dict[str, Any]:
            nonlocal reached
            try:
                res = await self.hands.invoke(dev, t, a, cap=cap, session_id=sid, **{**invoke_kw, **kw})
            except HandsError as e:
                reached = reached or e.code in DEVICE_REACHED_CODES
                raise
            reached = True
            return res

        def running() -> None:   # a long call (a job): the chat shows the computer while it runs, not only when it ends
            if any(c.device_id == dev and c.session_id == sid for c in self.hands.calls.values()):
                self._spawn(self._device_used(sid, {"node_id": dev}))

        early = asyncio.get_running_loop().call_later(DEVICE_USED_AFTER_S, running)
        ok, result = False, None
        try:
            res = await (run(n, invoke) if run is not None else invoke())
            ok = bool(isinstance(res, dict) and res.get("ok"))
            result = res.get("result") if isinstance(res, dict) else None
            return res
        finally:
            early.cancel()
            if act.get("endedAt") is None:
                self.screen_view.end(dev, act, ok, result)
            if reached:
                await self._device_used(sid, {"node_id": dev})

    async def _device_used(self, session_id: Any, res: Any) -> None:
        """A node tool call of a chat reached a computer: the chat records it (a swarm helper's calls count for its root
        chat). Called by device_call only. Never raises."""
        try:
            dev = res.get("node_id") if isinstance(res, dict) else None
            if not (isinstance(session_id, str) and session_id and isinstance(dev, str) and dev):
                return
            sid = root_session(session_id) or session_id
            if await asyncio.to_thread(self.session_meta.use, sid, dev):
                self.session_reporter.touch(sid)
        except Exception as exc:  # noqa: BLE001 - bookkeeping must never fail the step
            log.info("session devices: use not recorded: %s", exc)

    async def node_job(self, rest: str, d: dict[str, Any]) -> tuple[int, Any]:
        """``/nodes/jobs/<id>[/wait|/background|/stop]`` (plugin node_run / node_process)."""
        parts = rest.split("/")
        job, verb = parts[0], (parts[1] if len(parts) > 1 else "")
        if verb == "wait":
            try:
                wait_s = float(d.get("wait_s") or 0.5)
            except (TypeError, ValueError):
                wait_s = 0.5
            since = d.get("since") if isinstance(d.get("since"), dict) else None
            res = await self.node_jobs.wait(job, wait_s, since)
        elif verb == "background":
            res = self.node_jobs.background(job, str(d["chat"]) if d.get("chat") else None,
                                            str(d["why"]) if d.get("why") else None)
        elif verb == "stop":
            res = {"stopped": self.node_jobs.stop(job, str(d.get("by") or "vixi"))} if self.node_jobs.owns(job) else None
        elif verb == "":
            res = self.node_jobs.status(job)
        else:
            return 404, {"error": {"code": "not_found", "message": f"unknown job action {verb}"}}
        if res is None:
            return 404, {"error": {"code": "not_found", "message": f"no laptop command {job} (it ended, or Vixi restarted)"}}
        return 200, res

    async def agent_refusal(self, session: str, agent: str, *, need_ready: bool = False) -> str | None:
        """Plain-language refusal when the chat's project switched ``agent`` off (or its settings cannot be read), else None."""
        if factory_policy.policy_id(agent) == "hermes":
            return None
        if not session:
            return None
        status, payload = await self.control_proxy(
            "GET", "/internal/instance/projects/context?session=" + quote(session, safe=""), timeout=5.0)
        policy, err = factory_policy.policy_from_context(status, payload)
        if err:
            return f"{err}; the coding agent was not called. Try again in a moment or do the work yourself."
        ok, reason = factory_policy.decide(policy, agent, need_ready=need_ready)
        return None if ok else reason

    async def node_tool(self, action: str, d: dict[str, Any]) -> tuple[int, Any]:
        """Socket endpoints behind the node_* Hermes tools (B8 targets: `node:<id>`)."""
        if action.startswith("jobs/"):
            return await self.node_job(action[len("jobs/"):], d)
        if action == "screen-release":   # a swarm member finished: its screen leases go now (docs/SWARM.md §5)
            holder = d.get("holder")
            return 200, {"ok": True, "released": self.hands.release_screen(str(holder)) if holder else []}
        if action in CODER_DURABLE:
            return await self.coder_durable(action, d)
        node = d.get("node") or None
        try:
            timeout_s = max(1.0, min(float(d.get("timeout_s") or 120), 3600.0))
        except (TypeError, ValueError):
            return 400, {"error": {"code": "invalid", "message": "timeout_s must be a number"}}
        cwd = d.get("cwd") or None
        cap = CAP_COMPUTER
        if action in ("run", "coder"):
            # Software factory: a coding agent the project switched off is never called, whatever tool asks (factory_policy.py)
            who = str(d.get("agent") or "") if action == "coder" else factory_policy.cli_agent(d.get("command"))
            if action == "run" and who and not factory_policy.CLI_PROBE.search(str(d.get("command") or "")):
                # A coding agent started through the shell has no key, no card and no approvals: steer to code_delegate at once
                return 200, {"ok": False, "blocked": True, "error": {"code": "use_code_delegate", "message": factory_policy.shell_steer(who)}}
            if who:
                refusal = await self.agent_refusal(str(d.get("policy_session") or d.get("session_id") or ""), who, need_ready=action == "coder")
                if refusal:
                    return 200, {"ok": False, "error": {"code": "agent_off", "message": refusal}, "blocked": True}
        if action == "coder":
            if not str(d.get("prompt") or "").strip() or not d.get("agent"):
                return 400, {"error": {"code": "invalid", "message": "agent and prompt are required"}}
            tool = "coder.run"
            args = {k: d[k] for k in ("agent", "prompt", "model", "mode", "session_id_resume", "use_key") if d.get(k) is not None}
            if "session_id_resume" in args:
                args["session_id"] = args.pop("session_id_resume")
        elif action == "run":
            if not d.get("command"):
                return 400, {"error": {"code": "invalid", "message": "command is required"}}
            tool, args = "terminal", {"command": str(d["command"])}
            if d.get("stdin") is not None:
                args["stdin"] = str(d["stdin"])
        elif action == "scratch":
            tool, args = "coder.scratch", {k: d[k] for k in ("chat", "status") if d.get(k) is not None}
        elif action == "read":
            # download: set by the plugin only for a file the user's browser reported in this chat (S13-B4)
            tool, args = "file.read", {k: d[k] for k in ("path", "offset", "length", "encoding") if d.get(k) is not None}
            if d.get("download") is True:
                args["download"] = True
        elif action == "write":
            tool, args = "file.write", {k: d[k] for k in ("path", "content", "encoding", "append", "mkdirs") if d.get(k) is not None}
        elif action == "put":
            return await self.node_put(d, node, cwd)
        elif action == "list":
            tool, args = "file.list", {k: d[k] for k in ("path", "recursive", "max_depth", "max_entries", "hidden") if d.get(k) is not None}
        elif action == "computer":
            # Desktop control (node cap `computer_use`); the node enforces allowed apps and its own local approval.
            act, args = d.get("action"), d.get("args") or {}
            if not isinstance(act, str) or not act or not isinstance(args, dict):
                return 400, {"error": {"code": "invalid", "message": "action (string) and args (object) are required"}}
            tool, cap = f"computer.{act}", "computer_use"
            if not any(n.has_cap(cap) for n in self.hands.nodes.values()):
                try:  # also make the Mac open the missing permission page, while the model tells the user what to do
                    await self.hands.request_setup()
                except Exception as _exc:  # noqa: BLE001 - a nudge must never change the answer
                    log.debug("agent: suppressed error: %s", _exc)
                from .hands import no_computer_use_message
                return 200, {"ok": False, "error": {"code": "no_computer_use",
                                                    "message": no_computer_use_message(self.hands.setup_gaps())}}
        else:
            return 404, {"error": {"code": "not_found", "message": f"unknown node action {action}"}}
        if tool.startswith("file.") and not args.get("path"):
            return 400, {"error": {"code": "invalid", "message": "path is required"}}
        sid = str(d["session_id"]) if d.get("session_id") else None
        env_allow = d.get("env_allow") if isinstance(d.get("env_allow"), list) else None
        if action == "run" and d.get("job"):
            # A job (plugin node_run in a chat that receives notices): the sidecar holds the call, so the command can
            # outlive the step. The node's limit is its maximum; the step's own timeout_s is the plugin's to keep.
            try:
                n = await self.pick_device(sid, node, cap)   # a refusal answers now; the job then names the device by id
            except HandsError as e:
                return 200, e.to_dict()
            ctx: dict[str, Any] = {}
            j = self.node_jobs.start(n.device_id, str(d["command"]), {
                "session_id": sid, "ref": n.device_id, "tool": tool, "args": args, "cwd": cwd, "timeout_s": JOB_MAX_S,
                "cap": cap, "env_allow": env_allow, "ctx": ctx}, sid, node_label=n.label)
            try:
                wait_s = float(d.get("job_wait_s") or 1.0)
            except (TypeError, ValueError):
                wait_s = 1.0
            res = await self.node_jobs.wait(j.id, wait_s)
            if isinstance(res, dict) and res.get("running") and ctx.get("act") and ctx["act"].get("endedAt") is None:
                # the live screens caption covers the step; a command moved to the background shows in the background list
                self.screen_view.end(ctx["dev"], ctx["act"], True)
            return 200, res
        feed: dict[str, Any] | None = None
        extra: dict[str, Any] = {}
        if action == "coder" and d.get("feed_id"):
            feed = self.coder_feed_open(str(d["feed_id"]), node)
            extra["ctx"] = feed["ctx"] = {}
            extra["listener"] = lambda stream, chunk, _f=feed: self.coder_feed_push(_f, stream, chunk)
        try:
            res = await self.device_call(session_id=sid, ref=node, tool=tool, args=args, cap=cap, cwd=cwd,
                                         timeout_s=timeout_s, env_allow=env_allow,
                                         holder_goal=str(d.get("holder_goal") or "")[:120], **extra)
        except HandsError as e:
            return 200, e.to_dict()
        finally:
            if feed is not None:
                feed["done"] = True
                feed["t"] = time.time()
        if action == "computer" and isinstance(res, dict) and res.get("ok") and isinstance(res.get("result"), dict):
            shot = await self._store_computer_shot(res["result"], d.get("session_id"))
            if shot:
                res["result"]["screenshot_file"] = f"hermes-file:{shot['id']}"
        return 200, res

    async def coder_durable(self, action: str, d: dict[str, Any]) -> tuple[int, Any]:
        """Durable coding runs (node cap ``coder.durable``; docs/CODING.md "Delegating to coding agents"): ``coder-start``
        spawns the agent under a detached run host on the computer and answers at once; every later call is short
        (``coder-events`` long-polls at most 25 s), so no deploy, edge restart or tool deadline can cut a run: the caller
        just polls again from its cursor. Start goes through device_call (device choice, the disconnect refusal, the
        chat's "used this computer"); the rest go straight to the device the run is on (no live-screens activity per poll).
        Answers ``{ok, result}`` or a HandsError dict; a node without the cap answers ``{ok: false, error: {code:
        "no_durable"}}`` so the plugin falls back to the old blocking ``coder.run``."""
        tool = CODER_DURABLE[action]
        args = {k: v for k, v in (d.get("args") or {}).items() if v is not None} if isinstance(d.get("args"), dict) else {}
        if action == "coder-start":
            agent = str(args.get("agent") or "")
            if not agent or not str(args.get("prompt") or "").strip():
                return 400, {"error": {"code": "invalid", "message": "agent and prompt are required"}}
            refusal = await self.agent_refusal(str(d.get("policy_session") or d.get("session_id") or ""),
                                               factory_policy.policy_id(agent), need_ready=True)
            if refusal:
                return 200, {"ok": False, "blocked": True, "error": {"code": "agent_off", "message": refusal}}
            sid = str(d["session_id"]) if d.get("session_id") else None
            try:
                n = await self.pick_device(sid, d.get("node") or None, CAP_COMPUTER)
            except HandsError as e:
                return 200, e.to_dict()
            if not n.has_cap("coder.durable"):
                return 200, {"ok": False, "error": {"code": "no_durable", "message": "this computer's Vixi is too old for durable runs"}}
            try:
                res = await self.device_call(session_id=sid, ref=n.device_id, tool=tool, args=args, cap=None,
                                             cwd=args.get("cwd"), timeout_s=90)
            except HandsError as e:
                return 200, e.to_dict()
            if isinstance(res, dict):
                res["node_id"], res["node"] = n.device_id, n.label
            return 200, res
        dev = str(d.get("node_id") or d.get("node") or "")
        if not dev:
            return 400, {"error": {"code": "invalid", "message": "node_id is required"}}
        wait = 0.0
        if action == "coder-events":
            try:
                wait = max(0.0, min(float(args.get("wait_s") or 0), 25.0))
            except (TypeError, ValueError):
                wait = 0.0
            args["wait_s"] = wait
        try:
            res = await self.hands.invoke(dev, tool, args, cap=None, timeout_s=wait + 30, grace_s=5.0)
        except HandsError as e:
            return 200, e.to_dict()
        return 200, res

    def coder_feed_open(self, feed_id: str, node: Any) -> dict[str, Any]:
        now = time.time()
        for k in [k for k, f in self.coder_feeds.items() if f.get("done") and now - f.get("t", now) > 300]:
            self.coder_feeds.pop(k, None)
        f = self.coder_feeds[feed_id[:80]] = {"events": [], "done": False, "node": node, "t": now, "seq": 0,
                                               "cond": asyncio.Condition(), "run_id": None}
        return f

    def coder_feed_push(self, feed: dict[str, Any], stream: str, chunk: str) -> None:
        if stream != "coder.event":
            return
        try:
            ev = json.loads(chunk)
        except ValueError:
            return
        if not isinstance(ev, dict):
            return
        feed["seq"] += 1
        feed["run_id"] = ev.get("run_id") or feed.get("run_id")
        feed["events"].append((feed["seq"], ev))
        del feed["events"][:-2000]
        cond = feed["cond"]

        async def wake() -> None:
            async with cond:
                cond.notify_all()
        try:
            asyncio.get_running_loop().create_task(wake())
        except RuntimeError:
            pass

    async def coder_feed_socket(self, method: str, p: str, target: str, data: Any) -> tuple[int, Any]:
        from urllib.parse import parse_qs
        d = data if isinstance(data, dict) else {}
        if p == "/factory/coder/events" and method == "GET":
            q = parse_qs(target.split("?", 1)[1] if "?" in target else "")
            f = self.coder_feeds.get(q.get("feed", [""])[0][:80])
            if f is None:
                return 200, {"events": [], "cursor": 0, "done": False}
            after = int(q.get("after", ["0"])[0] or 0)
            wait = max(0.0, min(float(q.get("wait", ["0"])[0] or 0), 25.0))
            pick = lambda: [(i, e) for i, e in f["events"] if i > after]  # noqa: E731
            if not pick() and not f["done"] and wait:
                try:
                    async with f["cond"]:
                        await asyncio.wait_for(f["cond"].wait_for(lambda: bool(pick()) or f["done"]), wait)
                except asyncio.TimeoutError:
                    pass
            got = pick()
            return 200, {"events": [e for _, e in got], "cursor": got[-1][0] if got else after, "done": bool(f["done"] and not got)}
        if p in ("/factory/coder/cancel", "/factory/coder/steer") and method == "POST":
            f = self.coder_feeds.get(str(d.get("feed_id") or "")[:80])
            if f is None or f["done"]:
                return 404, {"error": {"code": "not_found", "message": "no such coding run"}}
            steer = p.endswith("/steer")
            args = {"run_id": str(d.get("run_id") or f.get("run_id") or ""), **({"text": str(d.get("text") or "")[:8000]} if steer else {})}
            try:
                res = await self.device_call(ref=(f.get("ctx") or {}).get("dev") or f.get("node"), tool="coder.steer" if steer else "coder.cancel",
                                             cap=None, timeout_s=30, args=args)
            except HandsError as e:
                return 200, e.to_dict()
            return 200, {"ok": bool(res.get("ok")), "result": res.get("result")}
        if p == "/factory/coder/approve" and method == "POST":
            f = self.coder_feeds.get(str(d.get("feed_id") or "")[:80])
            if f is None or d.get("decision") not in ("allow_once", "allow_session", "decline"):
                return 404, {"error": {"code": "not_found", "message": "no such coding run"}}
            try:
                res = await self.device_call(ref=(f.get("ctx") or {}).get("dev") or f.get("node"), tool="coder.approve", cap=None, timeout_s=30,
                                             args={"run_id": str(d.get("run_id") or f.get("run_id") or ""), "id": str(d.get("id") or ""),
                                                   "decision": str(d["decision"]),
                                                   **({"message": str(d["message"])[:2000]} if d.get("message") else {})})
            except HandsError as e:
                return 200, e.to_dict()
            return 200, {"ok": bool(res.get("ok")), "result": res.get("result")}
        return 404, {"error": {"code": "not_found", "message": p}}

    async def node_put(self, d: dict[str, Any], node: str | None, cwd: str | None) -> tuple[int, Any]:
        """`node_put_file`: stream an instance file (an attachment, a workspace file) to a computer. The plugin has already
        mapped `hermes-file:<id>` to a path; what may be read is decided by the same rules as share_file."""
        src_arg, dest, ow = d.get("source"), d.get("path"), d.get("overwrite") or "rename"
        if not isinstance(src_arg, str) or not src_arg.strip() or not isinstance(dest, str) or not dest.strip():
            return 400, {"error": {"code": "invalid", "message": "source and path are required"}}
        if ow not in node_put.OVERWRITE:
            return 400, {"error": {"code": "invalid", "message": "overwrite must be rename, replace or fail"}}
        try:
            src = self.files.check_shareable(src_arg.strip())
        except FileError as e:
            return e.status, {"error": {"code": e.code, "message": str(e)}}
        size = src.stat().st_size
        if size > node_put.PUT_MAX:
            self.hands.count_failure("too_large", "file.put")
            return 413, {"error": {"code": "too_large", "message": "Files up to 200 MB can be sent to a computer."}}
        sha = None
        try:  # an upload already has its checksum in the store
            meta = json.loads((src.parent / "meta.json").read_text(encoding="utf-8"))
            sha = meta.get("sha256") if isinstance(meta.get("sha256"), str) and len(meta["sha256"]) == 64 else None
        except (OSError, ValueError):
            pass
        try:
            timeout = max(node_put.deadline_s(size), float(d.get("timeout_s") or 0))
        except (TypeError, ValueError):
            timeout = node_put.deadline_s(size)

        async def send(n: Node, invoke: Any) -> dict[str, Any]:
            # one file = several chunk calls on the device device_call chose, under one activity and one use record
            out = await asyncio.wait_for(node_put.put_file(
                invoke, src=src, dest=dest.strip(), overwrite=ow, mkdirs=d.get("mkdirs") is not False,
                has_put="file.put" in n.caps, sha256=sha, on_chunk=self.on_user_activity), timeout)
            return {"ok": True, "node": n.label, "node_id": n.device_id, "tool": "file.put", "result": out}

        try:
            return 200, await self.device_call(session_id=d.get("session_id"), ref=node, tool="file.put",
                                               args={"path": dest.strip()}, cwd=cwd, timeout_s=60, run=send)
        except HandsError as e:
            return 200, e.to_dict()
        except node_put.PutError as e:
            return 200, e.to_dict()
        except asyncio.TimeoutError:
            return 200, {"ok": False, "result": {"error": {"code": "timeout", "message": "The transfer took too long and was stopped. Nothing was saved."}}}

    async def _store_computer_shot(self, result: dict[str, Any], session_id: Any) -> dict[str, Any] | None:
        """Keep the last window picture of a computer step as a file, so the chat row and its detail can show it (also
        after a reload: the model's copy of the picture is never persisted). Only the pictures the model is given
        (hermes_plugin/screen.py: the first MAX_IMAGES) count, so the stored one is the one the model saw. Never raises."""
        try:
            pics = result.get("images")
            for img in reversed(pics[:SHOT_MAX_IMAGES] if isinstance(pics, list) else []):
                if not isinstance(img, dict) or not isinstance(img.get("data"), str):
                    continue
                mime = str(img.get("mime") or "image/png")
                if mime not in ("image/png", "image/jpeg") or len(img["data"]) > SHOT_MAX_B64:
                    continue
                try:
                    raw = base64.b64decode(img["data"], validate=True)
                except (binascii.Error, ValueError):
                    continue
                dims = {k: img[k] for k in ("width", "height") if isinstance(img.get(k), int) and not isinstance(img.get(k), bool)}
                sid = session_id if isinstance(session_id, str) and session_id else None
                return await self.files.store_screenshot(raw, mime, session_id=sid, **dims)
        except Exception as exc:  # noqa: BLE001 - a screenshot must never fail the step
            log.info("computer screenshot not stored: %s", exc)
        return None

    async def browser_tool(self, tool: str, d: dict[str, Any]) -> tuple[int, Any]:
        """Socket endpoint behind the user_browser_* tools (docs/BROWSER.md): validated args -> `browser.<tool>` on
        the user's browser node. Without `tab`, page tools act on the active tab of the focused window."""
        if tool not in browser_tools.TOOLS:
            return 404, {"error": {"code": "not_found", "message": f"unknown browser tool {tool}"}}
        try:
            args = browser_tools.validate(tool, d)
        except browser_tools.Invalid as exc:
            return 400, {"ok": False, "error": {"code": "invalid", "message": str(exc)}}
        ref = d.get("browser") if isinstance(d.get("browser"), str) and d.get("browser").strip() else None
        try:
            if tool in browser_tools.NEEDS_TAB and "tab" not in args:
                if tool not in browser_tools.DEFAULT_TAB_OK:
                    return 400, {"ok": False, "error": {"code": "invalid",
                                                        "message": "tab is required (see user_browser_tabs)"}}
                tabs = await self.hands.invoke(ref, "browser.tabs", {}, timeout_s=browser_tools.DEFAULT_TIMEOUT_S,
                                               cap=CAP_BROWSER, grace_s=5.0)
                self.screen_view.browser_tabs_seen(tabs.get("node_id") or ref, tabs)
                tab = browser_tools.active_tab(tabs.get("result")) if tabs.get("ok") else None
                if tab is None:
                    return 200, tabs if not tabs.get("ok") else {
                        **{k: tabs[k] for k in ("node", "node_id") if k in tabs}, "ok": False,
                        "error": {"code": "no_tab", "message": "No active tab found; call user_browser_tabs and "
                                  "pass `tab`."}}
                args["tab"] = tab
                ref = tabs.get("node_id") or ref  # same browser for the real call
            sid = str(d["session_id"]) if d.get("session_id") else None
            keep = d.get("keep_open") is True
            if tool == "open" and sid and d.get("new_tab") is not True:
                reused = await self._browser_reuse(ref, sid, args, keep, str(d.get("holder_goal") or "")[:120])
                if reused is not None:
                    return 200, reused
            # The live view shows this browser as a screen (a tile of its tab, the cursor and the step in words).
            step = self.screen_view.browser_begin(ref, tool, args, sid) if tool != "tabs" else None   # one screen per tab
            if step is not None and step.blocked:
                return 200, {"ok": False, "error": {"code": "user_took_over", "message": "The user took over this browser from the live "
                             "view. Wait until they hand it back (they press Hand back to Vixi), or ask them in chat."}}
            ok, res = False, None
            try:
                res = await self.hands.invoke(ref, f"browser.{tool}", args, timeout_s=browser_tools.timeout_for(tool),
                                              cap=CAP_BROWSER, grace_s=5.0,   # acting tools take the screen lease (§5)
                                              session_id=sid, holder_goal=str(d.get("holder_goal") or "")[:120])
                ok = bool(isinstance(res, dict) and res.get("ok"))
            finally:
                if step is not None:
                    self.screen_view.browser_end(step, ok, res)
                elif tool == "tabs":     # the tab list is the truth: screens of tabs that are gone go
                    self.screen_view.browser_tabs_seen(res.get("node_id") if isinstance(res, dict) and res.get("node_id") else ref, res)
            self._note_chat_tab(tool, args, sid, keep, ok, res, step)
        except HandsError as e:
            return 200, e.to_dict()
        return 200, res

    def _note_chat_tab(self, tool: str, args: dict[str, Any], sid: str | None, keep: bool, ok: bool, res: Any, step: Any) -> None:
        """Track the tabs this chat opened (browser_tools.ChatTabs): closed at turn end unless kept."""
        out = res.get("result") if isinstance(res, dict) and isinstance(res.get("result"), dict) else {}
        node = (res.get("node_id") if isinstance(res, dict) else None) or (getattr(step, "node_id", "") or None)
        if tool == "open" and ok:
            self.chat_tabs.opened(sid, node, out.get("tab"), keep)
        elif tool == "close" and ok and args.get("tab") is not None:
            self.chat_tabs.closed(args["tab"], node)
        elif keep and args.get("tab") is not None:
            self.chat_tabs.keep(sid, args["tab"])

    async def _browser_reuse(self, ref: Any, sid: str, args: dict[str, Any], keep: bool, goal: str) -> dict[str, Any] | None:
        """`open` in a chat that already has its own tab in that browser loads the page there (one tab per chat, not a pile of
        identical tabs and Live screens). None = open a new tab (no tab yet, the user took it over, or it was closed)."""
        try:
            node_id = self.hands._resolve_browser(ref if isinstance(ref, str) else None).device_id
        except HandsError:
            return None
        hit = self.chat_tabs.reusable(sid, node_id)
        if hit is None:
            return None
        nid, tab = hit
        vid = self.screen_view.tab_vid(nid, self.screen_view.browser_kind(self.hands.nodes[nid], ref, tab), tab) \
            if nid in self.hands.nodes else None
        if vid and self.screen_view.taken_over(vid):
            return None
        nav = {"tab": tab, "url": args["url"]}
        step = self.screen_view.browser_begin(nid, "navigate", nav, sid)
        if step is not None and step.blocked:
            return None
        ok, res = False, None
        try:
            res = await self.hands.invoke(nid, "browser.navigate", nav, timeout_s=browser_tools.timeout_for("navigate"),
                                          cap=CAP_BROWSER, grace_s=5.0, session_id=sid, holder_goal=goal)
            ok = bool(isinstance(res, dict) and res.get("ok"))
        finally:
            if step is not None:
                self.screen_view.browser_end(step, ok, res)
        if not ok:
            self.chat_tabs.closed(tab, nid)      # gone or unusable: a fresh tab is opened instead
            return None
        if keep:
            self.chat_tabs.keep(sid, tab)
        out = res.get("result") if isinstance(res.get("result"), dict) else {}
        res["result"] = {**out, "tab": tab, "reused": True,
                         "note": "Loaded in this chat's tab (Vixi keeps one tab per chat); pass new_tab: true for a second tab."}
        return res

    async def browser_turn_end(self, session: str, reason: str) -> dict[str, Any]:
        """A turn of ``session`` ended (hermes_plugin/browser.py turn hook): close the tabs it opened in the user's browsers, except
        kept ones (keep_open: sign-in, 2FA, approval, "leave it open") and tabs the user took over. A turn the user interrupted
        keeps its tabs (they are stepping in; the next turn reuses them and closes them when it ends)."""
        if not session or reason == "interrupted":
            return {"closed": []}
        closed = []
        for nid, tab in self.chat_tabs.take(session):
            node = self.hands.nodes.get(nid)
            if node is not None and self.screen_view.taken_over(self.screen_view.tab_vid(nid, self.screen_view.browser_kind(node, None, tab), tab)):
                continue
            try:
                code, res = await self.browser_tool("close", {"browser": nid, "tab": tab, "session_id": session})
            except Exception:  # noqa: BLE001 - a tab that cannot be closed stays; never fail the turn's end
                log.info("turn end: closing tab %s failed", tab, exc_info=True)
                continue
            if code == 200 and isinstance(res, dict) and res.get("ok"):
                closed.append(tab)
        return {"closed": closed}
