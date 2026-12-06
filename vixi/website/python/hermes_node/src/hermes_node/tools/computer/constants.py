"""Shared names and limits of computer use (one place; the other modules import from here)."""

from __future__ import annotations

import re

READ_ONLY = {
    "list_apps", "list_windows", "get_window_state", "get_accessibility_tree", "zoom", "verify_state",
    "check_permissions", "get_session", "get_screen_size",
    # the node's own: the shape picker's swatches
    "menu",             # the node's own: the items of a menu / submenu
    "read_pixels", "compare_to_reference",    # the node's own: colours from the picture, score against a reference image
    "read_text",        # the node's own: zoom on a region and read its characters (a display that is not in the elements)
    "verify",           # the node's own: verify_state with plain predicates
    "move_cursor",      # window scope only moves the agent's own overlay cursor: nothing on the Mac changes
    "wait",             # node-side pause (seconds, at most 10) so a page or animation can finish before the next look
}
MUTATING = {
    "launch_app", "click", "double_click", "right_click", "scroll", "type_text", "press_key", "hotkey", "set_value",
    "invoke_menu", "drag", "bring_to_front", "set_window_frame",
    "paste_text",     # the node's own: text over 200 characters through the clipboard (restored afterwards, never shown to the model)
    "stroke",         # the node's own: a line on a canvas by dragging, checked against the picture
    "focus_window",   # the node's own: bring a window here (bring_to_front) and back on screen (set_window_frame) in one call
    "kill_app",   # force-quits an app Vixi itself launched (the manifest says `terminate: driver_launched`); always asks
    "clipboard_read", "clipboard_write",     # the user's clipboard may hold what they never showed Vixi: every call asks (risk key "clipboard")
    "record",         # composed (abilities.py): a trajectory recording of the run on this computer; asks (risk key "recording")
}
# Deliberately NOT offered: get_desktop_state to the agent (a full-screen picture shows every app, not just the allowed ones),
# the user's real pointer position (cursor_position answers for the agent's own cursor), browser_* (Vixi's own browser tools cover the
# web) and anything that runs a shell. The clipboard IS offered, but every read and write asks, in every chat mode.
LIFECYCLE = {"start_session", "end_session"}
# Actions the node composes from the tools above (abilities.py): the agent names them like any other; each step they take goes through
# the same guard, approval and look-after as a call of its own.
COMPOSED = {"key", "hold_key", "mouse_move", "mouse_down", "mouse_up", "quit_app", "hide_app", "window", "open", "record", "cursor_position",
            "screenshot", "export_image"}
TOOLS = READ_ONLY | MUTATING | LIFECYCLE
# What the manifest lets the driver do. move_cursor is the node's own (never offered to the agent).
NODE_ONLY = {"wait", "focus_window", "paste_text", "stroke", "menu", "read_pixels", "compare_to_reference", "read_text", "verify",
             "record"}        # composed by the node from driver tools, never sent to the driver as such
# clipboard_read / clipboard_write: paste_text uses them itself (restoring the clipboard); the agent's own calls always ask.
# get_desktop_state / get_cursor_position / get_agent_cursor_state: the user's live screen view only (tools/screen.py, `screen.frame`);
# never in TOOLS, so the agent cannot name them. set_agent_cursor_enabled: the node hides the cursor where its window is not visible.
MANIFEST_TOOLS = sorted((TOOLS - NODE_ONLY) | {"move_cursor", "set_agent_cursor_motion", "set_agent_cursor_enabled", "clipboard_read",
                                               "clipboard_write", "get_desktop_state", "get_cursor_position", "get_agent_cursor_state",
                                               # the node's own `record` action drives these (the agent can never name them)
                                               "start_recording", "stop_recording", "get_recording_state"})
# What each step is called beside the agent cursor and in the live view ("Vixi · Clicking"); tools not listed show no caption
ACTION_VERBS = {"click": "Clicking", "double_click": "Double-clicking", "right_click": "Right-clicking", "drag": "Dragging",
                "stroke": "Drawing", "scroll": "Scrolling", "type_text": "Typing", "paste_text": "Typing", "set_value": "Typing",
                "press_key": "Pressing keys", "hotkey": "Pressing keys", "invoke_menu": "Using the menu", "menu": "Using the menu",
                "launch_app": "Opening an app", "focus_window": "Switching window", "get_window_state": "Looking", "read_text": "Reading",
                "zoom": "Looking closely", "read_pixels": "Looking", "verify": "Checking", "wait": "Waiting"}
ACTIVITY_LINGER_S = 2.0      # a finished step's caption stays this long (the cursor's own animation is still playing)
CURSOR_BEFORE = {"paste_text", "type_text", "set_value", "press_key", "hotkey", "scroll", "invoke_menu", "drag"}   # silent actions: show where

# Calls that put input into a window: each must name one, and none may go to a window a sheet blocks.
INPUT_TOOLS = {"click", "double_click", "right_click", "scroll", "type_text", "paste_text", "set_value", "press_key", "hotkey", "drag",
               "stroke"}
TYPING_TOOLS = {"type_text", "paste_text", "set_value", "press_key", "hotkey"}
# Everything that touches a window needs a window the node itself listed (and the user allowed): the driver may list the whole
# desktop (see manifest_text), so the guard is what keeps every other call inside the allowed apps.
TARGETED = {"menu", "read_pixels", "compare_to_reference", "paste_text", "stroke", "read_text", "verify", "focus_window", "get_window_state", "get_accessibility_tree", "zoom", "verify_state", "click", "double_click",
            "right_click", "scroll", "type_text", "set_value", "press_key", "hotkey", "invoke_menu", "drag",
            "bring_to_front", "set_window_frame", "move_cursor", "kill_app"}
# After these the node looks at the window again and returns a fresh picture and element list.
LOOK_AFTER = {"paste_text", "stroke", "click", "double_click", "right_click", "scroll", "type_text", "press_key", "hotkey", "set_value",
              "invoke_menu", "drag", "set_window_frame"}
# These may open a panel, popover or inspector as a window of their own: the look-after also lists the app's new windows.
MAY_OPEN_WINDOW = {"click", "double_click", "right_click", "invoke_menu", "hotkey", "press_key"}
FOCUS_MOVERS = {"click", "double_click", "right_click", "press_key", "hotkey", "invoke_menu", "launch_app", "scroll"}

APPROVAL_MODES = ("manual", "smart", "auto")
BLOCKED_CODES = ("secret_field", "app_not_allowed", "stopped", "stale_element", "stale_snapshot", "off_space", "not_frontmost")
# The driver (or its connection) is gone: the node restarts it and the agent re-reads the window and continues.
DRIVER_GONE_CODES = ("driver_not_running", "driver_failed")

DEFAULT_EXPIRES, DEFAULT_IDLE = "8h", "30m"
SESSION_EXPIRES_S, SESSION_IDLE_S = 8 * 3600, 30 * 60
CALL_TIMEOUT_S = 30.0
SNAPSHOT_MAX_AGE_S = 15.0       # typing needs a window read newer than this
LOOK_AFTER_SETTLE_S = 0.35
SHEET_DONE_BUTTONS = ("save", "open", "ok", "replace", "cancel")      # a sheet button that ends the sheet: its result says whether the sheet closed
LOOK_SETTLE_S = 0.35            # before the look after an action the driver could not confirm (web content, canvas apps)
LOOK_SETTLE_CONFIRMED_S = 0.12  # the driver saw the effect itself: only the app's own animation (Calculator's pressed key) is left
PERMISSION_TTL_S = 30.0         # a granted permission is trusted this long on a live session; a missing one is never cached
MAX_BATCH_STEPS = 25
BATCH_STEP_GAP_S = 0.12     # between the steps of a batch: an app animating a pressed button (Calculator) drops the next press that arrives at once
MAX_STROKE_POINTS = 60
MAX_ALLOWED_APPS = 500      # "Allow all apps" on a Mac with a few hundred apps installed must work
LONG_TEXT_CHARS = 200       # type_text types ~20 characters/s through the driver: longer text is set as the field's value
SESSION_LABEL = "Vixi"      # the driver draws this beside the agent cursor
DRIVER_NAME = "Vixi AI Computer Use"      # what the driver daemon is called in System Settings > Privacy
HOST_BUNDLE_ID = "dev.tavix.mac.computeruse"      # the helper app macOS holds responsible for the driver
# The agent cursor stays visible but hops quickly: the driver's default glide + dwell made every click take ~2.3 s (1.3 s with these).
# idle_hide_ms: the real-screen cursor fades 3 s after the last step (the driver's default is 15 s), like the in-page AI cursor and the
# live preview (docs/BROWSER.md "The AI cursor"). The driver draws no label and has no rest corner: those two are preview-only.
CURSOR_MOTION = {"glide_duration_ms": 220, "dwell_after_click_ms": 40, "idle_hide_ms": 3000}

MAX_AFTER_ELEMENTS, MAX_STATE_ELEMENTS = 120, 250
VALUE_CAP, LONG_VALUE_CAP = 300, 4000
IMAGE_MAX_B64 = 700_000        # one picture; the edge drops device frames over 1 MiB
IMAGE_FRAME_B64 = 850_000      # all pictures of one result together
IMAGE_KEEP_PNG_B64 = 300_000   # small window shots stay lossless PNG; bigger ones become JPEG
IMAGE_KEYS = {"image", "screenshot", "png", "image_base64", "screenshot_base64", "screenshot_png_b64", "screenshot_jpeg_b64",
              "image_b64", "jpeg_b64", "png_b64"}

BUNDLE_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9.\-_]{1,200}")
