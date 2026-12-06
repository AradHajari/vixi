import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("calendar");
const P = "calendar" as const;

export default function Calendar() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p>Vixi doesn&apos;t have a calendar or to-do list of its own, and the apps have no Calendar page. Instead, it works with the calendar you already use: Google Calendar, through the Google Workspace skill. On a Mac, it can also use Apple Reminders. Ask it to check your day, add an event, invite people or cancel a meeting.</p>
        <p>For reminders and a morning brief, Vixi uses <strong>scheduled tasks</strong>. They run at the times you choose and can send their result to the app or to a chat such as Telegram.</p>
      </Sec>

      <Sec page={P} id="ask">
        <ul>
          <li>&ldquo;What&apos;s on my calendar tomorrow?&rdquo;</li>
          <li>&ldquo;Add lunch with Sam on Friday at noon and invite sam@example.com.&rdquo;</li>
          <li>&ldquo;Cancel my 4 pm meeting on Thursday.&rdquo;</li>
          <li>&ldquo;Every weekday at 7, send me today&apos;s events and any urgent email on Telegram.&rdquo;</li>
          <li>&ldquo;Remind me on Monday morning to renew my passport.&rdquo;</li>
          <li>&ldquo;Add &lsquo;call the bank&rsquo; to my Reminders.&rdquo; (on a Mac)</li>
        </ul>
      </Sec>

      <Sec page={P} id="connect">
        <Diagram id="cal-svg" title="Where your calendar and to-dos come from" h={200}
          desc="Google Calendar connects through the Google Workspace skill. Apple Reminders connects through a skill on a Mac. Vixi reads and changes them directly, so changes show in your other apps too. You ask Vixi in the chat.">
          <Box x={20} y={20} w={190} h={70} t="Calendars" s={["Google Calendar"]} />
          <Box x={20} y={110} w={190} h={70} t="To-do lists" s={["Apple Reminders, on a Mac"]} />
          <Arrow both d="M212 55H262" /><Arrow both d="M212 145H262" />
          <Box x={265} y={20} w={190} h={160} t="Your Vixi" s={["Skills read and change", "your calendar and lists"]} tone="m" />
          <Arrow d="M457 100H487" />
          <Box x={490} y={56} w={170} h={88} t="Ask Vixi" s={["Check, add,", "invite, cancel"]} tone="k" />
        </Diagram>
        <Table label="Supported accounts" head={["Kind", "Accounts", "How to connect"]} rows={[
          ["Calendars", "Google Calendar", <>The Google Workspace skill. Ask Vixi to set it up, or see <Link href="/docs/integrations">Connected apps</Link>.</>],
          ["To-dos", "Apple Reminders, on a Mac", "The apple-reminders skill, on a Mac that runs Vixi"],
          ["Built in", "No built-in calendar or to-do list", "Scheduled tasks cover reminders and briefs"],
        ]} min={620} />
        <p>Vixi changes events directly in Google Calendar, so the change shows on your phone&apos;s calendar and other apps too. Outlook, iCloud and other calendars have no built-in connection. An MCP server for them can add one.</p>
      </Sec>

      <Sec page={P} id="calendar-page">
        <ul>
          <li>There is no Calendar page in the apps. You see your events in Google Calendar itself, or ask Vixi in the chat.</li>
          <li>Vixi can list the events in a date range (the next 7 days if you don&apos;t say), create events with a location and guests, and delete events.</li>
          <li>Vixi always writes times with a time zone, so say which one you mean if it isn&apos;t clear.</li>
          <li>Your scheduled tasks are listed under Routines in the desktop app, and with <code>hermes cron</code> on the command line.</li>
        </ul>
        <p>There are no calendar settings in Vixi. Which Google services it can use is set when you sign in, for example only email and calendar.</p>
      </Sec>

      <Sec page={P} id="find-time">
        <p>Ask for free time and Vixi reads your events and suggests a few slots in the chat. Pick one and it creates the event. It works from your own calendar and can&apos;t see other people&apos;s free and busy times.</p>
        <p>Moving or editing an event works best when the Google Workspace CLI (<code>gws</code>) is installed, which the skill uses for broader coverage. Without it, Vixi can list, add and delete events.</p>
      </Sec>

      <Sec page={P} id="todos">
        <ul>
          <li>There is no Today page or built-in to-do list.</li>
          <li>On a Mac that runs Vixi, it can add, list and complete Apple Reminders.</li>
          <li>During a long task, Vixi keeps its own step list in the chat. It isn&apos;t saved as your to-do list.</li>
          <li>A one-time reminder is a scheduled task that runs once at the time you asked for.</li>
          <li>A <strong>morning brief</strong> is a scheduled task at a time you choose. It can send today&apos;s events, conflicts and urgent email in one message. See <Link href="/docs/automations">Automations</Link> and the <Link href="/docs/guides/daily-briefing-bot">daily briefing guide</Link>.</li>
        </ul>
      </Sec>

      <Sec page={P} id="safety">
        <p>Calendar changes are made by the Google Workspace skill&apos;s commands. There is no Undo card for them, so check what Vixi will change when it matters.</p>
        <Table label="When Vixi asks first" head={["Change", "Approval"]} rows={[
          ["Reading your events", "Runs"],
          ["Adding an event, inviting guests or deleting an event", "Not a separate approval step. Ask Vixi to show you the change first if you want to check it."],
          ["A command that matches a dangerous pattern", "Follows your approval mode"],
        ]} min={560} />
        <Note title="Vixi needs the right access">
          <p>If you signed in without the calendar service, a change fails with a permission error. Ask Vixi to sign in to Google again with the services you need. See <Link href="/docs/connections#approval-modes">approval modes</Link>.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
