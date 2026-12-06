import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("automations");
const P = "automations" as const;

export default function Automations() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p>Vixi doesn&apos;t only answer when you ask. It can remind you at a time, do a task on a schedule, act when another service calls a webhook, and keep long work running in the background while you do something else. Scheduled tasks are called cron jobs, and you set them up by asking in plain words.</p>
        <p>Scheduled jobs are run by your Vixi, not by your apps, so they work while your apps are closed. On Vixi Cloud, a schedule wakes your Vixi when it is asleep. You see them in the app&apos;s scheduled jobs list, or with <code>/cron list</code>.</p>
      </Sec>

      <Sec page={P} id="ask">
        <ul>
          <li>&ldquo;Remind me to call the bank tomorrow at 3.&rdquo;</li>
          <li>&ldquo;Every weekday at 8, summarize my unread email and tell me what needs a reply.&rdquo;</li>
          <li>&ldquo;Every Monday at 9, plan my week from my calendar and to-dos.&rdquo;</li>
          <li>&ldquo;Tell me when this jacket drops below $120.&rdquo;</li>
          <li>&ldquo;Every morning, check the news about these three companies, and only message me if something important happened.&rdquo;</li>
          <li>&ldquo;Check if my flight is delayed every 30 minutes today.&rdquo;</li>
          <li>&ldquo;Pause the daily brief while I&apos;m on holiday.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="kinds">
        <Table label="Kinds of scheduled job" head={["Kind", "What happens", "Example"]} rows={[
          ["One-time", "Runs once, after a delay or at a date and time, and sends you the result.", "In 30 minutes, remind me to check the build."],
          ["Task", "Vixi starts a fresh chat with your instructions, uses its tools and sends you the result. You can attach skills.", "Summarize my unread email."],
          ["Script only", "A script runs on the schedule and its output is sent as it is. No model runs.", "Post the server's disk usage every hour."],
        ]} min={600} />
        <p>A task&apos;s instructions should be self-contained: each run starts a new chat and doesn&apos;t see the chat you set it up in. Vixi writes the instructions for you when you describe what you want. A scheduled run can&apos;t create more scheduled jobs.</p>
      </Sec>

      <Sec page={P} id="triggers">
        <Diagram id="auto-svg" title="How a scheduled job runs" h={226}
          desc="A trigger fires: a time, a schedule or a webhook call. An optional script can decide whether the run is needed. Vixi then starts a fresh chat that does the task, or runs a script. The result goes to the app, a messaging app or email.">
          <Box x={20} y={20} w={200} h={88} t="Trigger" s={["A time, a schedule,", "or a webhook call"]} tone="k" />
          <Arrow d="M222 64H252" />
          <Box x={255} y={20} w={170} h={88} t="Checks" s={["Optional script gate,", "catch-up window"]} />
          <Arrow d="M427 64H457" />
          <Box x={460} y={20} w={200} h={88} t="Run" s={["A fresh chat that acts,", "or a script"]} tone="m" />
          <Arrow d="M560 110V139" />
          <Box x={300} y={142} w={360} h={66} t="Result" s={["App inbox, Telegram, Slack, email…"]} />
        </Diagram>
        <Table label="Triggers" head={["Trigger", "Fires"]} rows={[
          ["Once", "After a delay, such as in 30 minutes, or at a date and time"],
          ["Every", "Every few minutes, hours or days"],
          ["Schedule", "On a day and time, such as weekdays at 9 or every Monday at 9am, or a cron expression"],
          ["Webhook", "When another service calls a webhook route set to start the job, such as a new comment on a pull request"],
          ["Script gate", "A short script runs first on the schedule, and the task runs only when the script says something changed"],
          ["Chained jobs", "On its own schedule, with another job's latest output as context"],
          ["Loop in a chat", "/loop re-runs a prompt in the current chat on a timer, such as every 10 minutes, until you stop it"],
          ["Goal", "/goal keeps Vixi working toward an objective across turns, with a judge model checking after each one"],
        ]} min={600} />
        <p>Times use your profile&apos;s time zone, or a time zone you set for the job. A job can run a set number of times and then stop. <Link href="/docs/user-guide/features/cron">Scheduled tasks</Link> has every schedule format.</p>
      </Sec>

      <Sec page={P} id="manage">
        <p>Open the scheduled jobs list in the app, or type <code>/cron list</code>, to see each job&apos;s schedule, next run and last result. From there, or by asking in chat, you can:</p>
        <ul>
          <li>Create one by describing it, or with <code>/cron add &quot;weekdays at 8am&quot; &quot;Summarize my unread email&quot;</code>.</li>
          <li>Run it now, pause, resume, edit or delete it, or stop a run that is in progress.</li>
          <li>Choose where results go: the app&apos;s Inbox, the chat you created it in, or a messaging app such as Telegram, Slack, WhatsApp or email.</li>
          <li>Stay quiet when there&apos;s nothing new: a run that answers only <code>[SILENT]</code> sends nothing.</li>
          <li>Attach one or more skills, or run the job inside a project folder.</li>
          <li>Open each run in the Inbox as its own chat, and reply to carry on from it.</li>
        </ul>
        <p>If your Vixi was down when a run was due, the job runs once when it is back, unless you turn catch-up off. Runs that failed because the model couldn&apos;t be reached are tried again later.</p>
        <Table label="Scheduled job defaults" head={["", "Default", "Setting"]} rows={[
          ["Risky commands in a job", "Refused", "approvals.cron_mode"],
          ["Missed runs", "Run once when Vixi is back", "cron.catch_up_missed"],
          ["How late a cron schedule may run", "Half its period, 2 minutes to 2 hours", "--grace-minutes"],
          ["Model", "Your main model", "cron.model, or a model per job"],
        ]} min={520} />
      </Sec>

      <Sec page={P} id="background">
        <p>Inside a chat, long work doesn&apos;t block Vixi:</p>
        <ul>
          <li><strong>Background commands.</strong> A build, test run, download or install keeps running while Vixi does other things. When it ends, Vixi is told and continues in the same chat. The app shows what is running, how long it has run and its latest output.</li>
          <li><strong>Background chats.</strong> <code>/bg</code> runs a prompt in a separate chat in the background and brings the result back when it is done. Your current chat stays free.</li>
          <li><strong>Stay awake.</strong> On Vixi Cloud, your Vixi sleeps when idle and wakes on a message or a schedule. On Pro you can keep it awake all the time.</li>
          <li><strong>Subagents.</strong> Separate parts of a big task run in parallel. See <Link href="/docs/delegation">Subagents</Link>.</li>
        </ul>
        <p>Pressing <strong>Stop</strong> ends the turn. Type <code>/stop</code> to also end the background commands and subagents this chat started.</p>
      </Sec>

      <Sec page={P} id="safety">
        <p>Scheduled jobs run with nobody watching, so a command that would need your OK is refused by default, and Vixi has to find another way. Results are checked for credentials, such as API keys, and those are masked before anything is sent.</p>
        <Note title="Email and calendar need a connection">
          <p>A job that reads your email or calendar needs that account connected first, for example through Google Workspace. See <Link href="/docs/integrations">Connected apps</Link>.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
