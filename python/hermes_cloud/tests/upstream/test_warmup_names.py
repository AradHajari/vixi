"""The upstream internals the gateway warm-up calls (hermes_plugin/warmup.py), pinned against hermes-agent v0.23.6.
Runs only where upstream is importable (the image, or a venv with hermes-agent installed); skipped elsewhere. A rename
on an upstream bump fails here instead of silently turning a warm-up step into a no-op."""
import pytest

gateway_run = pytest.importorskip("gateway.run")


def test_warmup_names_exist():
    from hermes_cli import config, tools_config
    import model_tools

    assert callable(gateway_run._resolve_gateway_model_context)
    assert callable(gateway_run._resolve_runtime_agent_kwargs)
    assert callable(tools_config._get_platform_tools)
    assert callable(config.load_config_readonly)
    assert callable(model_tools.get_tool_definitions)
    from agent.environment_probe import get_environment_probe_line
    assert callable(get_environment_probe_line)
