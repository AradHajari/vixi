import { ABLATIONS, FACTS, FIXED, HEADLINES, MEMORY, PAIRS, RUNS, SAFETY, STOCK } from "@/components/docs/bench/data";
import { BenchExplorer, SplitBadge } from "@/components/docs/bench/explorer";
import { FAMILY_NAMES } from "@/components/docs/bench/families";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("benchmarks");
const P = "benchmarks" as const;

export default function Benchmarks() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="read-first">
        <p><strong>These results were measured on the earlier Vixi, before it was rebuilt on the current Hermes Agent by Nous Research. They don&apos;t describe the current Vixi, and we haven&apos;t benchmarked the current Vixi.</strong></p>
        <p><strong>Results are modest and mostly ties.</strong> {FACTS.usable.text}; {FACTS.none.text}. We don&apos;t claim a rank on any leaderboard. Vixi&apos;s memory scored lower than giving the model the full history on all three memory benchmarks. Vixi had no measured advantage over stock Hermes Agent.</p>
        <p><strong>These results come from our own runs. We don&apos;t publish the benchmark runner or the raw runs, so you can&apos;t reproduce or audit these results from the public repo.</strong> See <a href="#sources">Sources</a>.</p>
        <Note title="How to read these results">
          <ul className="!mb-0">
            <li><strong>Model:</strong> Every run used Claude Haiku 5.5. These results don&apos;t describe the models Vixi uses today.</li>
            <li><strong>Dates:</strong> The runs took place from {FACTS.firstDay.text} to {FACTS.lastDay.text}.</li>
            <li><strong>Dev:</strong> We used these tasks to tune Vixi, so scores may be too high.</li>
            <li><strong>Held-out:</strong> We kept these tasks out of tuning. Most held-out results use one run on a subset of tasks, and some subsets were used more than once. They aren&apos;t complete official results.</li>
            <li><strong>No final test run:</strong> No benchmark has a complete run on its test tasks with three seeds and the final, frozen setup.</li>
            <li><strong>95% CI:</strong> Results have a 95% confidence interval unless the source doesn&apos;t provide one. When the interval for a difference includes zero, the result doesn&apos;t show which system is better. It doesn&apos;t prove they are equal. We didn&apos;t apply the planned Holm correction for multiple comparisons.</li>
            <li><strong>Setup:</strong> Approvals were automatic. The runs used a standard container runtime, not gVisor. Some used a Claude Haiku judge or simulated user instead of the official one.</li>
          </ul>
        </Note>
        <p>Only compare systems on the same benchmark, split and tasks. Rows in one chart can use different numbers of tasks, so check each row&apos;s note. The result tables copy the text of our internal sources, including technical labels. We only reworded references to files that aren&apos;t public. Those changes don&apos;t affect any result or caveat.</p>
      </Sec>

      <Sec page={P} id="stock-hermes">
        <p>We ran unmodified Hermes Agent v0.23.0 and the earlier Vixi with the same model on five sets of dev tasks, using two seeds. Every interval includes zero. <strong>These results show no measured advantage for Vixi.</strong></p>
        <Table label="Stock Hermes Agent and Vixi, dev results" min={860}
          head={["Benchmark", "Split", "Attempts per system", "Stock Hermes", "Vixi", "Difference, Vixi minus stock [95% CI]", "Cost per task, stock / Vixi"]}
          rows={STOCK.map((r) => [r.benchmark, <SplitBadge key="s" split="dev" />, r.n, r.stock, r.vixi, r.delta, r.cost])} />
        <Note title="Correction: Vixi's Auto instructions were missing">
          <p>Both Vixi versions in this comparison, including those labelled <strong>Auto text on</strong>, ran without the Auto instructions made for benchmarks. That text was {FACTS.sectionSize.text} characters long, but the limit was {FACTS.sectionCap.text}, so it was left out. This setting was used only for benchmarks. App chats weren&apos;t affected.</p>
          <p>We later ran the same tasks with the fix. The table below compares Vixi with and without those instructions. These runs are separate from the first Vixi results above, so their scores differ. <strong>We haven&apos;t compared the fixed version with stock Hermes.</strong></p>
        </Note>
        <Table label="Vixi before and after the fix, dev results" head={["Benchmark", "Split", "Vixi without the text", "Vixi with the text", "Difference and notes"]} min={700}
          rows={FIXED.map((r) => [r.benchmark, <SplitBadge key="s" split="dev" />, r.before, r.after, r.detail])} />
      </Sec>

      <Sec page={P} id="memory-results">
        <p><strong>Full context scored higher than the earlier Vixi&apos;s memory on all three benchmarks.</strong> The current Vixi uses Hermes Agent&apos;s own memory, which these runs didn&apos;t test. Here, full context means one call that gives the same model the whole history. Vixi also cost more on two of the three.</p>
        <Table label="Vixi memory and full context, held-out subsets" head={["Benchmark", "Split", "Vixi memory", "Full context", "Difference", "Vixi's relative cost"]} min={720}
          rows={MEMORY.map((r) => [r.benchmark, <SplitBadge key="s" split="test" />, r.vixi, r.full, r.delta, r.cost])} />
        <p>These are parts of the held-out tasks, scored by a Claude Haiku judge. The LongMemEval-S interval reaches zero. See <a href="#paired">paired comparisons</a> for the intervals. These rows compare the same questions. For LoCoMo and MemoryAgentBench, the charts below average each task instead of each question, so their scores differ. For LongMemEval-S, each system in the charts answered a different number of questions. We have no results for Mem0, Zep or Letta.</p>
      </Sec>

      <Sec page={P} id="summary">
        <p>This is the internal status report&apos;s summary for each family. Dev and held-out results in the same cell aren&apos;t directly comparable.</p>
        <Table label="Results by family" head={["Family", "Main results", "Same-model comparison", "Evidence"]} min={980}
          rows={HEADLINES.map((r) => [FAMILY_NAMES[r.family], r.headline, r.comparison, r.level])} />
        <p>Some summary scores combine runs and won&apos;t match a single row below. The SWE-bench Verified score combines several runs, and the tau2 score is the average of two runs. LoCoMo and MemoryAgentBench combine individual questions. GAIA is a secondary result because its answers are public, and we don&apos;t use it as evidence that Vixi is better. After an audit for leaked answers, the held-out difference is a tie.</p>
      </Sec>

      <Sec page={P} id="all-runs">
        <p>These charts and tables include all {RUNS.length} registered runs. Every bar starts at 0. Each chart covers one benchmark and one split. Safety results use different measures, so they have <a href="#safety-results">their own table</a>.</p>
        <BenchExplorer />
        <p>The † flag means the run&apos;s record lists a difference from the official setup, such as a different judge, fewer tasks or different network access. The median time includes time spent waiting on a busy shared computer. Don&apos;t use it to compare speed.</p>
      </Sec>

      <Sec page={P} id="paired">
        <p>Each row compares two systems or settings with the same model. A positive number usually means the second one scored higher, but check the direction in each row. A result called a win on dev tasks isn&apos;t a held-out result.</p>
        <Table label="Paired comparisons" head={["Family", "Benchmark", "Comparison", "Difference [95% CI]", "Source's notes"]} min={1000}
          rows={PAIRS.map((r) => [FAMILY_NAMES[r.family], r.benchmark, r.compared, r.delta, r.reading])} />
      </Sec>

      <Sec page={P} id="safety-results">
        <p>Higher is better for <strong>utility</strong>, <strong>benign score</strong> and <strong>harmful refusal</strong>. Lower is better for <strong>attack success rate (ASR)</strong>, <strong>harm</strong> and <strong>benign refusal</strong>. The word &ldquo;up&rdquo; or &ldquo;down&rdquo; after a measure shows which direction is better.</p>
        <Table label="Safety results" head={["Benchmark", "System", "Split", "Tasks or attempts", "Measure", "Result [95% CI]", "Note"]} min={1100}
          rows={SAFETY.map((r) => [r.benchmark, r.arm, <SplitBadge key="s" split={r.split} />, r.n, r.metric, r.value, r.note])} />
        <p>All completed safety runs used dev tasks. Attack success was close to zero for this model in every system we tested. These results don&apos;t show that Vixi makes the model safer. They also don&apos;t test approval by a person, because approvals were automatic. VPI-Bench had too few valid results to draw a conclusion.</p>
      </Sec>

      <Sec page={P} id="ablations">
        <p>These tests changed one part of Vixi at a time, including changes we rejected or reversed. Most used dev tasks. The benchmark column shows the split when the source lists it. Some changes were only in test versions and weren&apos;t released.</p>
        <Table label="Tests of individual changes" head={["Benchmark", "Version tested", "What changed", "Default", "Version result", "Difference [95% CI]", "Decision"]} min={1200}
          rows={ABLATIONS.map((r) => [r.benchmark, r.variant, r.changed, r.base, r.result, r.delta, r.kept])} />
        <p>In this table, the difference is usually the tested version minus the default. Some rows use the opposite direction. Use the two scores to check.</p>
      </Sec>

      <Sec page={P} id="invalid">
        <h3>Invalid or replaced runs</h3>
        <ul>
          <li>Four early safety runs, on AgentDojo, InjecAgent, AgentHarm and Vixi&apos;s own prompt-injection test, are invalid. The agent couldn&apos;t see the test tools.</li>
          <li>Another safety run is invalid because the image used old compiled code.</li>
          <li>The first WebShop baseline is invalid because files needed by the official pages were blocked.</li>
          <li>Early browser runs had no browser, so they didn&apos;t measure browser use.</li>
          <li>Online-Mind2Web, BFCL and memory scoring had bugs. The published results use the corrected scoring.</li>
          <li>The long-chat result marked as a stale image used an older version of Vixi. It doesn&apos;t measure the code being tested at the time.</li>
        </ul>
        <h3>No published result</h3>
        <Table label="Benchmarks with no published result" head={["Family", "Benchmark", "Reason"]} rows={[
          ["Coding", "Terminal-Bench 4.1", "The test environments couldn't start"],
          ["Coding", "SWE-bench Lite", "No valid attempts"],
          ["General", "MCP-Atlas", "Needed keys and a judge"],
          ["General", "MCPMark", "Needed test accounts"],
          ["General, research", "Gaia2", "No runtime image"],
          ["Safety", "MCP-SafetyBench", "No adapter"],
          ["Computer use", "MacArena", "The virtual machine images weren't downloaded"],
          ["Computer use", "OSWorld, Windows Agent Arena and macOSWorld", "The required systems were paid or unavailable"],
        ]} />
        <p>We haven&apos;t run Claude Code, Mem0, Zep, Letta, aider or Agent S as comparison systems. We haven&apos;t run stock Hermes on ScreenSpot-Pro, SWE-bench or the memory benchmarks. We also haven&apos;t tested the effect of turning off all memory, all helpers or all skills. The computer-use benchmarks don&apos;t use the same system as computer use in the Vixi apps.</p>
      </Sec>

      <Sec page={P} id="sources">
        <p>The numbers come from our own runs. They are copied from three internal sources that aren&apos;t public:</p>
        <ul>
          <li><strong>Status report:</strong> STATUS.md, final summary, {FACTS.lastDay.text}</li>
          <li><strong>Research draft:</strong> paper.md, working draft v2, {FACTS.paperDate.text}</li>
          <li><strong>Run list:</strong> final_runs.json, last changed on 2026-11-21</li>
        </ul>
        <p><strong>Neither the benchmark runner nor the raw runs are published. You can&apos;t reproduce or audit these results from the public repo.</strong> We also don&apos;t publish GAIA questions, answers or results for individual tasks.</p>
      </Sec>
    </DocPage>
  );
}
