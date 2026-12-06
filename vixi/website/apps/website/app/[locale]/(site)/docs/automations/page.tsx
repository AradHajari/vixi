import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("automations");
const P = "automations" as const;

export default function Automations() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p>Vixi doesn&apos;t only answer when you ask. It can remind you at a time, do a task on a schedule, act when something happens, such as an email arriving or a price dropping, and keep long work running in the background while you do something else. These are called automations, and you set them up by asking in plain words.</p>
        <p>Automations are run by the server, so they work while your apps are closed and your computers are asleep. You see them on the <strong>Automations</strong> page and, if you like, as Vixi AI tasks on your <Link href="/docs/calendar">calendar</Link>.</p>
      </Sec>

      <Sec page={P} id="ask">
        <ul>
          <li>&ldquo;Remind me to call the bank tomorrow at 3.&rdquo;</li>
          <li>&ldquo;Every weekday at 8, summarize my unread email and tell me what needs a reply.&rdquo;</li>
          <li>&ldquo;15 minutes before every meeting with outside guests, brief me on who they are.&rdquo;</li>
          <li>&ldquo;Tell me when this jacket drops below $120.&rdquo;</li>
          <li>&ldquo;When an invoice arrives by email, add a to-do to pay it.&rdquo;</li>
          <li>&ldquo;Check if my flight is delayed every 30 minutes today.&rdquo;</li>
          <li>&ldquo;Pause the daily brief while I&apos;m on holiday.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="kinds">
        <Table label="Kinds of automation" head={["Kind", "What happens", "Example"]} rows={[
          ["Reminder", "A notification with your text. No AI runs, so it is instant.", "Pay rent today."],
          ["Task", "Vixi starts a fresh chat with your instructions, uses its tools and sends you the result.", "Summarize my unread email."],
          ["Team run", "A saved run with several helpers working toward one goal.", "Weekly competitor report from three sources."],
        ]} min={600} />
        <p>A task&apos;s instructions should be self-contained: each run starts a new chat and doesn&apos;t see the chat you set it up in. Vixi writes the instructions for you when you describe what you want.</p>
      </Sec>

      <Sec page={P} id="triggers">
        <Diagram id="auto-svg" title="How an automation runs" h={226}
          desc="A trigger fires: a time, a schedule or an event such as an email, a calendar change or a page change. Vixi either sends a reminder or starts a fresh chat that does the task. The result goes to the app, Telegram, WhatsApp or email.">
          <Box x={20} y={20} w={200} h={88} t="Trigger" s={["A time, a schedule,", "or something happens"]} tone="k" />
          <Arrow d="M222 64H252" />
          <Box x={255} y={20} w={170} h={88} t="Checks" s={["Active hours, caps,", "cooldown"]} />
          <Arrow d="M427 64H457" />
          <Box x={460} y={20} w={200} h={88} t="Run" s={["A reminder, or a", "fresh chat that acts"]} tone="m" />
          <Arrow d="M560 110V139" />
          <Box x={300} y={142} w={360} h={66} t="Result" s={["App, Telegram, WhatsApp or email"]} />
        </Diagram>
        <Table label="Triggers" head={["Trigger", "Fires"]} rows={[
          ["Once", "At a date and time"],
          ["Every", "Every few minutes, hours or days"],
          ["Schedule", "On a clock schedule such as weekdays at 8, or a repeat rule such as every year on 14 March"],
          ["Before or after events", "A set time before or after calendar events, optionally only those with outside guests, a video link or a title"],
          ["Calendar change", "When an event is created, changed, cancelled or you are invited"],
          ["Email", "When a matching email arrives in Gmail or Outlook: from, subject, search or attachment"],
          ["To-do", "When a to-do is due, overdue, completed or added"],
          ["Page change", "When a web page changes, shows some text, or a price drops below a number"],
          ["Webhook", "When another service calls a private address Vixi gives you"],
          ["App event", "When something happens in a connected app, such as a new GitHub issue or a Slack mention"],
          ["Place", "When you arrive at or leave a place. Needs location on your phone."],
          ["Device", "When one of your computers comes online, goes offline or goes idle"],
          ["Smart check", "Vixi checks a page, an app or a search on a schedule and asks a model a yes or no question. The task runs only on yes."],
        ]} min={600} />
        <p>Times use your time zone. You can also limit an automation to active hours, a number of runs per day, a cooldown between runs, an end date or a maximum number of runs, such as &ldquo;until it happens once&rdquo;.</p>
      </Sec>

      <Sec page={P} id="manage">
        <p>Open <strong>Automations</strong> to see what is scheduled and what is watching for events, with each one&apos;s next run and last result. From there, or by asking in chat, you can:</p>
        <ul>
          <li>Create one from an example, such as Morning brief, Inbox triage, Price drop watch or Weekly review.</li>
          <li>Run it now, pause, resume, edit, duplicate or delete it.</li>
          <li>Choose where results go: the Vixi app, Telegram, WhatsApp or email.</li>
          <li>Stay quiet when there&apos;s nothing new, or add a to-do for the result.</li>
          <li>Show its upcoming runs on your calendar.</li>
          <li>Open each past run as its own chat.</li>
        </ul>
        <p>If Vixi was unavailable when a run was due, it runs once when it is back, unless you chose to skip missed runs. A one-time run more than 12 hours late, or a meeting brief after the meeting started, is skipped. Failed runs are retried quietly.</p>
        <Table label="Automation limits on Vixi Cloud" head={["", "Free plan", "Paid plans"]} rows={[
          ["Active automations", "5", "50"],
          ["Shortest interval", "60 minutes", "5 minutes"],
          ["Page and smart checks", "Every 60 minutes at most", "Every 5 minutes at most"],
          ["Task runs per month", "200", "5,000"],
        ]} min={520} />
      </Sec>

      <Sec page={P} id="background">
        <p>Inside a chat, long work doesn&apos;t block Vixi:</p>
        <ul>
          <li><strong>Background commands.</strong> A build, test run, download or install keeps running while Vixi does other things. When it ends, Vixi is told and continues in the same chat. A small chip shows what is running, how long it has run and a Stop button.</li>
          <li><strong>Continue later.</strong> Ask &ldquo;finish the rest in 2 hours&rdquo; and Vixi wakes the same chat later, with its history and plan intact.</li>
          <li><strong>Stay awake.</strong> For something worth watching now, such as a ride or an auction, Vixi can keep your cloud workspace awake for up to 24 hours. It doesn&apos;t keep your own computer awake.</li>
          <li><strong>Helpers.</strong> Separate parts of a big task run in parallel. See <Link href="/docs/delegation">Helpers</Link>.</li>
        </ul>
        <p>Pressing <strong>Stop</strong> ends the turn and closes the background commands that chat started in the cloud. Commands on your computer that were started in the background keep running until they finish or you stop them from the chip.</p>
      </Sec>

      <Sec page={P} id="safety">
        <p>Each run uses the approval mode of the chat you created it from. A run that reaches an action needing your OK, such as sending an email as you, pauses and notifies you with &ldquo;Needs you&rdquo;. Payments always need your approval on your device.</p>
        <Note title="Email and calendar triggers need access">
          <p>An email or calendar trigger needs that account connected with the right access. If it isn&apos;t, Vixi shows an <strong>Allow</strong> button first. See <Link href="/docs/integrations">Connected apps</Link>.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
