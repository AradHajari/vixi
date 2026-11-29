"""``POST /api/sessions/{id}/model {"reset": true}``: take a chat's model lock off (upstream ``/model reset`` semantics).

Upstream's session model lock route pins a model but has no way back to the configured default for an API client. This
seam hands a ``reset`` body to ``gateway/platforms/vixi_model_lock.py`` (``SessionDB.update_session_model`` with the
default model, exactly as ``/model reset`` does). Any other body is upstream's own lock handling, unchanged.
Used by the Vixi per-chat model picker (sidecar ``model_choice.py``).

Upstream PR: "api_server: POST /api/sessions/{id}/model {reset: true} clears the session model lock".
"""
from pathlib import Path

from install import edit, must_contain

API = "gateway/platforms/api_server.py"
OLD = '''        """POST /api/sessions/{session_id}/model — backend-ack a Browser model lock."""
        session_id = request.match_info["session_id"]
        _, err = await self._get_existing_session_or_404(session_id)
        if err:
            return err
        body, err = await self._read_json_body(request)
        if err:
            return err
'''
NEW = OLD + '''        if body.get("reset") is True:  # Vixi p13: /model reset for API clients (clears the lock, keeps history)
            from gateway.platforms.vixi_model_lock import reset_session_model
            return await reset_session_model(self, session_id)
'''


def apply(root: Path) -> list[Path]:
    return [edit(root / API, (OLD, NEW))]


def verify(root: Path) -> None:
    must_contain(root / API, "from gateway.platforms.vixi_model_lock import reset_session_model",
                 'if body.get("reset") is True:  # Vixi p13')
