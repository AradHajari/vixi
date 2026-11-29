"""`computer.*`: operate this computer's real screen through cua-driver, in bounded mode (docs/COMPUTER_USE.md).

* constants.py  names and limits       * driver.py   the daemon, manifest, allowed-app rules, macOS permissions
* guard.py      refusals and risk      * memory.py   what was last seen (tokens, windows, geometry)
* view.py       pictures and compact element lists
* actions.py    pixel->element, healing, long text, launch, other windows, the picture after an action
* canvas.py     generic canvas helpers (stroke, read_pixels, compare_to_reference); no app-specific drawing
* session.py    Computer: settings, session, approvals, invoke, batch

Rules enforced on top of the driver's own bounds:
* deny by default: nothing works until the user has allowed at least one app and both macOS permissions are granted;
* every call that changes state asks for local approval (the Vixi AI app, `local_api.py`) unless the user turned that off;
* text is never typed into password fields; screenshots and returned images never reach the logs;
* a session expires (8 h) and idles out (30 min); emergency stop kills the driver and revokes every session.
"""

from hermes_node.tools.computer.driver import CliDriver, Driver, LocalDriver, find_driver_binary, manifest_text, valid_bundle_id
from hermes_node.tools.computer.session import APPROVAL_ALWAYS, APPROVAL_DETAIL, Computer
from hermes_node.tools.computer.view import describe

__all__ = ["APPROVAL_ALWAYS", "APPROVAL_DETAIL", "CliDriver", "Computer", "Driver", "LocalDriver", "describe", "find_driver_binary", "manifest_text",
           "valid_bundle_id"]
