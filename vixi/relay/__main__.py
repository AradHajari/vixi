"""Share this computer with a Vixi Cloud agent from a terminal (the desktop app does the same from its UI).

    python -m vixi.relay --account --browser --computer            # your signed-in Vixi account's agent
    python -m vixi.relay --agent https://<slug>.agents.tavix.dev --token-env VIXI_TOKEN --browser \\
        --cdp-url http://127.0.0.1:9222 --computer dry-run

Sharing lasts until Ctrl-C (the stop switch) or the agent refuses the connection. Each action the agent
takes is printed as it happens.
"""

from __future__ import annotations

import argparse
import os
import signal
import sys
import threading
import time


def _parse(argv: list[str]) -> argparse.Namespace:
    p = argparse.ArgumentParser(prog="python -m vixi.relay", description=__doc__.split("\n\n")[0])
    who = p.add_mutually_exclusive_group(required=True)
    who.add_argument("--account", action="store_true", help="use the Vixi account signed in on this computer")
    who.add_argument("--agent", help="agent URL, e.g. https://<slug>.agents.tavix.dev")
    p.add_argument("--token-env", help="environment variable holding a Vixi access token (with --agent)")
    p.add_argument("--browser", action="store_true", help="share Chrome")
    p.add_argument("--cdp-url", default="", help="Chrome DevTools address (default: the configured or real-profile Chrome)")
    p.add_argument("--computer", choices=("live", "dry-run"), help="share the desktop (dry-run changes nothing)")
    p.add_argument("--device", default="", help="name shown to the agent")
    p.add_argument("--quiet", action="store_true")
    args = p.parse_args(argv)
    if args.agent and not args.token_env:
        p.error("--agent needs --token-env")
    if not (args.browser or args.computer):
        p.error("share --browser, --computer, or both")
    return args


def _account():
    import providers
    profile = providers.get_provider_profile("vixi")
    if profile is None:
        sys.exit("The Vixi provider is not available in this install.")
    return sys.modules[type(profile).__module__].account


def main(argv: list[str] | None = None) -> int:
    args = _parse(sys.argv[1:] if argv is None else argv)
    from .client import RelayClient
    from .desktop import RelayError, local_chrome

    agent_running = None
    if args.account:
        account = _account()
        agent = account.get_agent()
        if agent.get("status") == "sleeping":
            agent = account.wake_agent()
        if not agent.get("url"):
            sys.exit(f"No Vixi Cloud agent to share with (status: {agent.get('status')}).")
        agent_url, token = agent["url"], account.access_token
        agent_running = lambda: account.get_agent().get("status") == "running"
    else:
        agent_url = args.agent
        var = args.token_env

        def token() -> str:
            value = (os.environ.get(var) or "").strip()
            if not value:
                raise RuntimeError(f"{var} is empty")
            return value

    cdp_source = None
    if args.browser:
        try:
            chrome = local_chrome(args.cdp_url)
        except RelayError as exc:
            sys.exit(str(exc))
        cdp_source = lambda: chrome

    client = RelayClient(agent_url=agent_url, token=token, share_browser=args.browser,
                         share_computer=bool(args.computer), cdp_source=cdp_source,
                         computer_mode="dry_run" if args.computer == "dry-run" else "live",
                         device=args.device, agent_running=agent_running).start()
    done = threading.Event()
    signal.signal(signal.SIGINT, lambda *_: done.set())
    signal.signal(signal.SIGTERM, lambda *_: done.set())
    shared = " and ".join(x for x in ("Chrome" if args.browser else "", "this computer" if args.computer else "") if x)
    print(f"Sharing {shared} with {agent_url}. Press Ctrl-C to stop.", flush=True)
    state, seen = "", 0
    try:
        while not done.is_set() and not client.stopped:
            status = client.status()
            if status["state"] != state:
                state = status["state"]
                print(f"[vixi relay] {state}" + (f": {status['error']}" if status.get("error") else ""), flush=True)
                if state == "error":
                    break
            for item in status["activity"]:
                if item["seq"] > seen:
                    seen = item["seq"]
                    if not args.quiet:
                        print(f"[vixi relay] agent: {item['text']}", flush=True)
            time.sleep(0.25)
    finally:
        client.stop("stopped_by_owner")
        client.join(5)
        print("[vixi relay] stopped", flush=True)
    return 1 if state == "error" else 0


if __name__ == "__main__":
    raise SystemExit(main())
