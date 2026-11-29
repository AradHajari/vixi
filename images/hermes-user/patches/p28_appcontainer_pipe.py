"""The gateway's control pipe works inside the desktop runner's Windows AppContainer (lane W, docs/handoffs/multi-device.md §5).

Upstream serves its per-home control channel on ``\\\\.\\pipe\\hermes-gateway-<hash>`` with a DACL naming only the
user. An AppContainer process may create pipes only under ``\\\\.\\pipe\\LOCAL\\`` (its own namespace), and every
access check from inside the box also needs an ACE for the box's package SID. When the node starts the gateway in the
box it sets ``VIXI_BOX_SID``; then the pipe moves under ``LOCAL\\`` and its DACL adds that SID. Without the variable
(the Linux image, upstream's own Windows install) nothing changes.
"""
from pathlib import Path

from install import edit, must_contain

NAME_FILE = "gateway/control_socket.py"
NAME_OLD = '''    return rf"\\\\.\\pipe\\hermes-gateway-{_home_hash(home)}"'''
NAME_NEW = '''    if os.environ.get("VIXI_BOX_SID"):  # Vixi p28: inside the desktop runner's AppContainer
        return rf"\\\\.\\pipe\\LOCAL\\hermes-gateway-{_home_hash(home)}"
    return rf"\\\\.\\pipe\\hermes-gateway-{_home_hash(home)}"'''

ACL_FILE = "gateway/runtime_bootstrap_windows.py"
ACL_OLD = '''        if not convert('D:P(A;;GA;;;' + _process_sid(os.getpid()) + ')', 1, ctypes.byref(descriptor), None):'''
ACL_NEW = '''        box = os.environ.get('VIXI_BOX_SID', '')  # Vixi p28: the AppContainer's own SID may open it too
        if not convert('D:P(A;;GA;;;' + _process_sid(os.getpid()) + ')' + (f'(A;;GA;;;{box})' if box else ''),
                       1, ctypes.byref(descriptor), None):'''


def apply(root: Path) -> list[Path]:
    return [edit(root / NAME_FILE, (NAME_OLD, NAME_NEW)), edit(root / ACL_FILE, (ACL_OLD, ACL_NEW))]


def verify(root: Path) -> None:
    must_contain(root / NAME_FILE, "Vixi p28", r"\\.\pipe\LOCAL\hermes-gateway-")
    must_contain(root / ACL_FILE, "Vixi p28", "(A;;GA;;;{box})")
