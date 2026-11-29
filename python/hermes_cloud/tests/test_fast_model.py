from hermes_cloud.hermes_plugin.fast_model import fast_model


def test_fast_model_follows_the_plans_fast_tier():
    assert fast_model(env={"HERMES_MODEL_TIERS": "smart=gemini-4-neon-high,fast=gemini-4-neon-low"}) == "gemini-4-neon-low"
    assert fast_model(env={"HERMES_MODEL_TIERS": "fast=gemini-3.8-flash"}) == "gemini-3.8-flash"


def test_background_calls_on_the_top_plan_take_neon_low():
    assert fast_model(env={"HERMES_MODEL_TIERS": "smart=gemini-4-neon-high,fast=gemini-4-neon-medium"}) == "gemini-4-neon-low"


def test_fast_model_falls_back_to_flash():
    assert fast_model(env={}) == "gemini-3.8-flash"
    assert fast_model(env={"HERMES_MODEL_TIERS": "smart=x"}, fallback="m1") == "m1"
    assert fast_model(env={"HERMES_MODEL_TIERS": "fast=BAD MODEL"}) == "gemini-3.8-flash"
