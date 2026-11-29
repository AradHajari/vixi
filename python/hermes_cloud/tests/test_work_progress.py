"""work_progress: a long reading job continues from its own files after a compaction (the pin names them, computed from
the files at commit time), a one-time nudge to record results as it goes, never a refused or shortened read."""
from __future__ import annotations

import json
import os

import pytest

from hermes_cloud.hermes_plugin import context_state as cs
from hermes_cloud.hermes_plugin import work_progress as wp


@pytest.fixture()
def ws(monkeypatch, tmp_path):
    home = tmp_path / "home"
    work = home / "workspaces"
    (work / "docs").mkdir(parents=True)
    for i in range(1, 13):
        (work / "docs" / f"report_{i:02d}.md").write_text(f"report {i}\n" + "x" * 9000)
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.delenv("TERMINAL_CWD", raising=False)
    monkeypatch.delenv("MESSAGING_CWD", raising=False)
    monkeypatch.setattr(wp, "_is_helper", lambda sid: False)
    wp._ledgers.clear()
    yield work
    wp._ledgers.clear()


def body(i):
    return json.dumps({"content": f"report {i}\n" + "x" * 9000, "total_lines": 120})


def read(i, sid="chat", tool="read_file", turn="t1"):
    if tool == "read_file":
        return wp.transform_tool_result(tool_name="read_file", args={"path": f"docs/report_{i:02d}.md"},
                                        result=body(i), session_id=sid, turn_id=turn)
    return wp.transform_tool_result(tool_name="terminal", args={"command": f"cd docs && cat report_{i:02d}.md"},
                                    result=json.dumps({"output": "report\n" + "x" * 9000}), session_id=sid, turn_id=turn)


def append_row(ws, row, sid="chat", how="terminal", path="out/results.csv"):
    f = ws / path
    f.parent.mkdir(parents=True, exist_ok=True)
    if not f.exists():
        f.write_text("file,name,value\n")
    with f.open("a") as h:
        h.write(row + "\n")
    if how == "terminal":
        args = {"command": f"cd {ws} && cat >> {path} <<'EOF'\n{row}\nreport_99.md mentioned here\nEOF"}
    elif how == "python":
        args = {"code": f"import csv\nwith open('{ws / path}', 'a') as f:\n    f.write('{row}\\n')"}
        how = "execute_code"
    else:
        args = {"path": path, "content": row}
        how = "write_file"
    return wp.transform_tool_result(tool_name=how, args=args, result=json.dumps({"output": "", "exit_code": 0}),
                                    session_id=sid, turn_id="t1")


def test_ranges():
    names = [f"report_{i:02d}.md" for i in (1, 2, 3, 5, 7, 8)] + ["notes.md"]
    assert wp._ranges(names) == ["report_01–03.md", "report_05.md", "report_07–08.md", "notes.md"]


def test_nothing_for_a_chat_that_is_not_a_reading_job(ws):
    assert cs.pinned_state("nobody") == "" and wp.pinned_lines("nobody") == ""
    read(1)
    assert wp.pinned_lines("chat") == ""                      # one source is a lookup, not a reading job
    assert wp.transform_tool_result(tool_name="terminal", args={"command": "ls"}, result="{}", session_id="c2") is None
    assert not wp._file("c2").exists()


def test_pin_names_own_files_from_disk_done_since_and_left(ws):
    for i in (1, 2, 3):
        assert read(i, tool="terminal" if i == 2 else "read_file") is None or i == 3
        append_row(ws, f"report_{i:02d}.md,Name {i},{i * 100}")
    read(4)
    pin = wp.pinned_lines("chat")
    assert pin.startswith(wp.HEADER)
    assert "your file out/results.csv: 4 lines (header + 3 rows)" in pin
    assert "last line: report_03.md,Name 3,300" in pin
    assert "sources done (read, then your file written): report_01–03.md (3 of 12 in docs/)" in pin
    assert "read since your last write (record them next): report_04.md" in pin
    assert "not read yet: report_05–12.md" in pin
    assert pin.rstrip().endswith(wp.TRUST + " " + wp.GO_ON)
    assert len(pin) <= wp.PIN_MAX
    # the heredoc body the agent wrote is its output, not a read of report_99.md (or any source)
    assert not any("report_99" in k for k in wp._get("chat").reads)


def test_pin_is_computed_from_the_file_as_it_is_now(ws):
    for i in (1, 2):
        read(i)
        append_row(ws, f"report_{i:02d}.md,Name {i},{i}")
    (ws / "out/results.csv").write_text("file,name,value\nreport_01.md,Fixed,7\n")   # the agent rewrote its rows
    pin = wp.pinned_lines("chat")
    assert "2 lines (header + 1 rows)" in pin and "last line: report_01.md,Fixed,7" in pin
    os.remove(ws / "out/results.csv")
    pin = wp.pinned_lines("chat")
    assert "- your file" not in pin and wp.NO_FILES in pin and "read so far: report_01–02.md" in pin
    assert "files you wrote earlier are gone now: out/results.csv" in pin


def test_python_and_write_file_writes_count(ws):
    read(1)
    append_row(ws, "a,b,1", how="python", path="notes/a.csv")
    read(2)
    append_row(ws, "c,d,2", how="write_file", path="notes/b.md")
    led = wp._get("chat")
    assert {os.path.basename(p) for p in led.writes} == {"a.csv", "b.md"}
    assert "your file notes/b.md" in wp.pinned_lines("chat")


def test_json_output_shows_entries_and_last_key(ws):
    read(1)
    read(2)
    (ws / "facts.json").write_text(json.dumps({"report_01": {"v": 1}, "report_02": {"v": 2}}))
    wp.transform_tool_result(tool_name="write_file", args={"path": "facts.json", "content": "{}"}, result="{}",
                             session_id="chat")
    assert "your file facts.json: 2 keys" in wp.pinned_lines("chat") and "last key: report_02" in wp.pinned_lines("chat")


def test_nudge_once_after_large_reads_without_writes(ws):
    assert read(1) is None and read(2, tool="terminal") is None
    out = json.loads(read(3))
    assert out["vixi_progress"] == wp.NUDGE and out["content"].startswith("report 3")   # the read itself is whole
    assert read(4) is None and read(5, turn="t2") is None and read(6, turn="t2") is None and read(7, turn="t2") is None


def test_no_nudge_when_results_are_recorded_as_it_goes(ws):
    for i in range(1, 8):
        assert read(i) is None
        append_row(ws, f"r{i}")


def test_never_blocks_or_shortens(ws):
    for i in range(1, 13):
        out = read(i)
        if out is not None:
            assert json.loads(out)["content"] == json.loads(body(i))["content"]


def test_failed_read_and_own_output_are_not_sources(ws):
    wp.transform_tool_result(tool_name="read_file", args={"path": "docs/report_01.md"}, result="Error: not found",
                             session_id="chat")
    assert wp._get("chat", create=False) is None
    read(1)
    append_row(ws, "x", how="write_file", path="docs/summary.md")
    wp.transform_tool_result(tool_name="read_file", args={"path": "docs/summary.md"}, result=body(0), session_id="chat")
    assert not any(k.endswith("summary.md") for k in wp._get("chat").reads)


def test_search_over_a_folder_counts_as_extraction(ws):
    read(1)
    wp.transform_tool_result(tool_name="search_files", args={"path": "docs", "pattern": "x"}, result="y" * 5000,
                             session_id="chat")
    assert wp._get("chat").extracts and wp.pinned_lines("chat")


def test_persisted_and_survives_a_restart(ws):
    read(1)
    read(2)
    append_row(ws, "r")
    wp._ledgers.clear()
    assert "your file out/results.csv" in wp.pinned_lines("chat")


def test_rotated_session_continues_the_record(ws):
    read(1)
    read(2)
    wp.on_post_compaction(session_id="new", old_session_id="chat")
    assert "report_01–02.md" in wp.pinned_lines("new")


def test_pinned_state_carries_the_block_last_and_bounded(ws, monkeypatch):
    for i in (1, 2, 3):
        read(i)
        append_row(ws, f"report_{i:02d}.md,N,{i}")
    monkeypatch.setattr(cs, "live_state", lambda sid, **kw: "- helper h1 (running): " + "g" * 200)
    pin = cs.pinned_state("chat")
    assert pin.startswith("- helper h1") and wp.HEADER in pin and pin.endswith(wp.TRUST + " " + wp.GO_ON)
    assert len(pin) <= cs.PIN_MAX
    monkeypatch.setattr(cs, "live_state", lambda sid, **kw: "\n".join(f"- helper h{i} (running): " + "g" * 200 for i in range(9)))
    pin = cs.pinned_state("chat")
    assert len(pin) <= cs.PIN_MAX and pin.endswith(wp.TRUST + " " + wp.GO_ON) and "more" in pin   # in-flight lines give way, not the block
    monkeypatch.setattr(cs, "live_state", lambda sid, **kw: "")
    assert cs.pinned_state("chat").startswith(wp.HEADER)       # nothing running: ctx-core pins it under its own header


def test_write_plus_grep_in_one_command_is_an_extraction_not_reads(ws):
    read(1)
    read(2)
    row = "report_02.md,Name 2,200"
    (ws / "notes.md").write_text(row + "\n")
    cmd = (f"cd {ws}/docs && cat >> ../notes.md << 'EOF'\n{row}\nEOF\n"
           "grep -n -i -E 'price|seat' report_0[3-9].md report_1*.md | cut -c1-300")
    wp.transform_tool_result(tool_name="terminal", args={"command": cmd},
                             result=json.dumps({"output": "report_03.md:4: price\n" * 300}), session_id="chat")
    led = wp._get("chat")
    assert sorted(os.path.basename(p) for p in led.reads) == ["report_01.md", "report_02.md"]
    assert led.extracts and any(p.endswith("notes.md") for p in led.writes)
    pin = wp.pinned_lines("chat")
    assert "not read yet: report_03–12.md" in pin and "searches / extractions over docs/: 1" in pin
    assert pin.endswith(wp.SEARCHED + " " + wp.GO_ON)


def test_a_shell_read_of_whole_files_counts_and_a_pattern_script_does_not(ws):
    out = "\n".join(f"report {i}\n" + "x" * 9000 for i in (1, 2, 3))
    wp.transform_tool_result(tool_name="terminal", args={"command": "cat docs/report_0{1,2,3}.md"},
                             result=json.dumps({"output": out}), session_id="chat")
    assert len(wp._get("chat").reads) == 3
    code = "import glob,re\nfor f in glob.glob('docs/*.md'):\n    print(f, re.findall('price.*', open(f).read()))"
    wp.transform_tool_result(tool_name="execute_code", args={"code": code}, result="docs/report_01.md []\n" * 300,
                             session_id="chat2")
    led = wp._get("chat2")
    assert not led.reads and led.extracts


def test_results_written_from_searches_are_not_called_full_reads_and_scripts_are_not_results(ws):
    read(1)
    code = "import glob,re\nfor f in glob.glob('docs/*.md'):\n    print(f, re.findall('price.*', open(f).read()))"
    wp.transform_tool_result(tool_name="execute_code", args={"code": code}, result="docs/report_01.md []\n" * 300,
                             session_id="chat")
    (ws / "extract.py").write_text("print(1)\n")
    wp.transform_tool_result(tool_name="write_file", args={"path": "extract.py", "content": "x"}, result="{}",
                             session_id="chat")
    append_row(ws, "report_05.md,From a grep,1")
    pin = wp.pinned_lines("chat")
    assert "extract.py" not in pin and "your file out/results.csv" in pin
    assert pin.endswith(wp.TRUST + " " + wp.SEARCHED + " " + wp.GO_ON)      # report_01 was read whole; the rest were only searched
    assert "not read yet: report_02–12.md" in pin


def page(i, start, end, total, sid="chat"):
    content = "".join(f"{n}|line {n} of report {i}\n" for n in range(start, end + 1))
    return wp.transform_tool_result(tool_name="read_file",
                                    args={"path": f"docs/report_{i:02d}.md", "offset": start, "limit": end - start + 1},
                                    result=json.dumps({"content": content + "x" * 7000, "total_lines": total,
                                                       "truncated": end < total}), session_id=sid)


def test_pages_of_one_source_count_together_and_a_partial_read_is_named(ws):
    page(1, 1, 400, 460)
    page(2, 1, 100, 100)
    append_row(ws, "report_01.md,Partial,1")
    pin = wp.pinned_lines("chat")
    assert "sources done (read, then your file written): report_02.md" in pin
    assert "partly read (lines shown so far): report_01.md (1–400 of 460)" in pin
    page(1, 400, 460, 460)
    append_row(ws, "report_01.md,Whole,2")
    pin = wp.pinned_lines("chat")
    assert "sources done (read, then your file written): report_01–02.md" in pin and "partly read" not in pin
    assert "summary calls them cut, compressed or unverified" in pin


def test_results_from_searches_only_are_not_called_full_reads(ws):
    code = "import glob,re\nfor f in glob.glob('docs/*.md'):\n    print(f, re.findall('price.*', open(f).read()))"
    for _ in range(2):
        wp.transform_tool_result(tool_name="execute_code", args={"code": code}, result="docs/report_01.md []\n" * 300,
                                 session_id="chat")
    page(1, 1, 100, 400)
    append_row(ws, "report_05.md,From a grep,1")
    pin = wp.pinned_lines("chat")
    assert pin.endswith(wp.FROM_SEARCH + " " + wp.SEARCHED + " " + wp.GO_ON) and wp.TRUST not in pin


def test_read_file_description_gets_the_note_once(monkeypatch):
    import sys
    import types
    mod = types.ModuleType("tools.file_tools")
    mod.READ_FILE_SCHEMA = {"name": "read_file", "description": "Read a text file.", "parameters": {}}
    pkg = types.ModuleType("tools")
    pkg.file_tools = mod
    monkeypatch.setitem(sys.modules, "tools", pkg)
    monkeypatch.setitem(sys.modules, "tools.file_tools", mod)
    assert wp.schema_note() and wp.schema_note()
    assert mod.READ_FILE_SCHEMA["description"] == "Read a text file." + wp.READ_NOTE


def test_page_note_on_a_partial_page_of_a_long_source(ws):
    """A long source read page by page: each partial page asks for a note before reading on (a compaction can drop the
    page); the last page, short pages and multi-file reads get nothing; the read itself is never shortened."""
    def page(a, b, total=966, width=60, path="docs/report_01.md"):
        content = "\n".join(f"{n}|" + "y" * width for n in range(a, b + 1))
        return wp.transform_tool_result(tool_name="read_file", args={"path": path, "offset": a, "limit": b - a + 1},
                                        result=json.dumps({"content": content, "total_lines": total}),
                                        session_id="chat", turn_id="t1")
    out = json.loads(page(1, 700))
    assert out["vixi_progress"] == wp.PAGE_NOTE.format(a=1, b=700, total=966) and out["content"].startswith("1|")
    assert "Lines 1–700 of 966" in out["vixi_progress"]
    assert page(701, 966) is None                                      # the last page: nothing left to lose
    assert page(1, 40, path="docs/report_02.md") is None               # a small page is no long read
    rec = wp._get("chat", create=False).reads
    assert wp.is_whole(next(v for k, v in rec.items() if k.endswith("report_01.md")))


def test_computed_note_on_figures_printed_from_its_own_file(ws):
    """Counts / totals a script prints from the chat's own results file (after a reading job) carry the note to copy
    them as printed, in that order; other code output, a short print or a script over someone else's file gets none."""
    for i in (1, 2, 3):
        read(i)
        append_row(ws, f"report_{i:02d}.md,a,{i}")
    tally = "Billing 9 1140\nIntegration 7 865\nLogin 5 995\nData loss 4 650\n"
    code = ("import pandas as pd\ndf = pd.read_csv('out/results.csv')\n"
            "print(df.groupby('category').agg(n=('ticket','count'), refund=('refund_usd','sum')).sort_values('n', ascending=False))")
    out = wp.transform_tool_result(tool_name="execute_code", args={"code": code},
                                   result=json.dumps({"status": "success", "output": tally}), session_id="chat", turn_id="t1")
    assert json.loads(out)["vixi_progress"] == wp.COMPUTED
    sh = wp.transform_tool_result(tool_name="terminal", args={"command": f"cd {ws} && python3 tally.py out/results.csv"},
                                  result=tally, session_id="chat", turn_id="t1")
    assert sh.startswith(tally) and sh.endswith(wp.COMPUTED)
    assert wp.transform_tool_result(tool_name="execute_code", args={"code": code},
                                    result=json.dumps({"output": "30 rows\n"}), session_id="chat", turn_id="t1") is None
    assert wp.transform_tool_result(tool_name="terminal", args={"command": f"cd {ws} && cat out/results.csv"},
                                    result=tally, session_id="chat", turn_id="t1") is None   # a read-back, not a tally
    rows = (f"cd {ws} && cat > /tmp/rows.txt <<'EOF'\nT-1,a,Billing,1\nEOF\npython3 - <<'EOF'\n"
            f"rows = [l.split(',') for l in open('/tmp/rows.txt')]\nopen('{ws}/out/results.csv', 'w').write('x')\nEOF")
    out = wp.transform_tool_result(tool_name="terminal", args={"command": rows}, result=json.dumps({"output": tally}),
                                   session_id="chat", turn_id="t1")   # long-task-2 c1: rows from its notes, then the tally
    assert json.loads(out)["vixi_progress"] == wp.COMPUTED
    other = {"code": "import pandas as pd\nprint(pd.read_csv('data/sales.csv').describe())"}
    assert wp.transform_tool_result(tool_name="execute_code", args=other, result=json.dumps({"output": tally}),
                                    session_id="chat", turn_id="t1") is None
    assert wp.transform_tool_result(tool_name="execute_code", args={"code": code}, result=json.dumps({"output": tally}),
                                    session_id="fresh", turn_id="t1") is None   # no reading job in that chat


def test_computed_note_when_the_script_writes_its_file_and_prints_the_tally(ws):
    for i in (1, 2):
        read(i)
    code = ("rows = [('report_01.md', 'a', 1), ('report_02.md', 'b', 2)]\n"
            "with open('out/results.csv', 'w') as f:\n    f.write('x')\nprint('a 1 10\\nb 2 20\\nc 3 30')")
    out = wp.transform_tool_result(tool_name="execute_code", args={"code": code},
                                   result=json.dumps({"output": "a 1 10\nb 2 20\nc 3 30\n"}), session_id="chat", turn_id="t1")
    assert json.loads(out)["vixi_progress"] == wp.COMPUTED


def test_computed_figures_recapped_once_on_the_shared_deliverable(ws):
    """The last tally comes back once on the share_file result (the call right before the answer), from the ledger file."""
    for i in (1, 2, 3):
        read(i)
        append_row(ws, f"report_{i:02d}.md,a,{i}")
    shared = json.dumps({"ok": True, "name": "results.csv"})
    assert wp.transform_tool_result(tool_name="share_file", args={"path": "out/results.csv"}, result=shared,
                                    session_id="chat", turn_id="t1") is None          # nothing computed yet
    tally = "Billing 9 1140\nIntegration 7 865\nLogin 5 995\n"
    wp.transform_tool_result(tool_name="terminal", args={"command": f"cd {ws} && python3 tally.py out/results.csv"},
                             result=json.dumps({"output": tally}), session_id="chat", turn_id="t1")
    wp._ledgers.clear()                                                                  # a gateway restart in between
    out = wp.transform_tool_result(tool_name="share_file", args={"path": "out/results.csv"}, result=shared,
                                   session_id="chat", turn_id="t1")
    assert json.loads(out)["vixi_progress"] == wp.RECAP.format(out=tally.strip())
    assert wp.transform_tool_result(tool_name="share_file", args={"path": "out/results.csv"}, result=shared,
                                    session_id="chat", turn_id="t1") is None          # once


def test_unrecorded_reads_for_the_compaction_wait(ws):
    """(large sources read since the last write, reads stamp, write epoch): what CTX-13 waits on before compacting."""
    assert wp.unrecorded_reads("chat") == (0, 0, 0)
    read(1)
    read(2)
    count, stamp, epoch = wp.unrecorded_reads("chat")
    assert (count, epoch) == (2, 0) and stamp == 2
    append_row(ws, "report_01.md,a,1")
    append_row(ws, "report_02.md,b,2")
    count, stamp2, epoch2 = wp.unrecorded_reads("chat")
    assert count == 0 and stamp2 == stamp and epoch2 == 2
    read(3)
    assert wp.unrecorded_reads("chat")[0] == 1
