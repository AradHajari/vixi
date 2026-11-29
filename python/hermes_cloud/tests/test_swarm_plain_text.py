from hermes_cloud.hermes_plugin import delegation_ext as d


def test_helper_text_never_carries_a_key_hash_or_sk_key():
    out = d.plain_text("it failed with Key=ed4f8277abcdef12 and sk-abc123DEF456xyz here")
    assert "ed4f8277" not in out and "sk-abc123" not in out


def test_plain_text_leaves_normal_results_alone():
    assert d.plain_text("Philips MG5975 C$44.95 at Amazon.ca") == "Philips MG5975 C$44.95 at Amazon.ca"
    assert d.plain_text(None) is None
