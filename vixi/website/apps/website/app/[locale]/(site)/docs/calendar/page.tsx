import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("calendar");
const P = "calendar" as const;

export default function Calendar() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p>Vixi has a calendar and a to-do list built in, and it keeps them in step with the ones you already use. You can plan your week yourself on the Calendar page, or ask Vixi to find time, move meetings, answer invites and plan your day. Every change Vixi makes can be undone.</p>
        <p>The Calendar page also has <strong>Today</strong>: your to-dos for today, what is overdue, and what Vixi is working on for you.</p>
      </Sec>

      <Sec page={P} id="ask">
        <ul>
          <li>&ldquo;What&apos;s on my calendar tomorrow?&rdquo;</li>
          <li>&ldquo;Find an hour with Sam next week and send the invite.&rdquo;</li>
          <li>&ldquo;Move all my Friday meetings to Thursday.&rdquo;</li>
          <li>&ldquo;Block two hours for deep work every morning this week.&rdquo;</li>
          <li>&ldquo;Accept the design review invite and decline the 4 pm one.&rdquo;</li>
          <li>&ldquo;Add &lsquo;renew passport&rsquo; to my list for Monday.&rdquo; &ldquo;Plan my day.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="connect">
        <Diagram id="cal-svg" title="Where your calendar and to-dos come from" h={200}
          desc="Google, Outlook and CalDAV calendars such as iCloud sync with Vixi's own calendar. Todoist, Google Tasks and Microsoft To Do sync with Vixi's to-do lists. Vixi writes to the provider first, so changes show in your other apps too.">
          <Box x={20} y={20} w={190} h={70} t="Calendars" s={["Google, Outlook, CalDAV"]} />
          <Box x={20} y={110} w={190} h={70} t="To-do lists" s={["Todoist, Tasks, To Do"]} />
          <Arrow both d="M212 55H262" /><Arrow both d="M212 145H262" />
          <Box x={265} y={20} w={190} h={160} t="Vixi Calendar" s={["Events, to-dos,", "Today, Vixi AI tasks"]} tone="m" />
          <Arrow d="M457 100H487" />
          <Box x={490} y={56} w={170} h={88} t="Ask Vixi" s={["Find time, plan,", "move, answer"]} tone="k" />
        </Diagram>
        <Table label="Supported accounts" head={["Kind", "Accounts", "How to connect"]} rows={[
          ["Calendars", "Google Calendar, Outlook (Microsoft), and CalDAV servers such as iCloud or Fastmail", <>Google and Microsoft from <Link href="/docs/integrations">Connected apps</Link>. CalDAV with your server address and an app-specific password.</>],
          ["To-dos", "Todoist, Google Tasks, Microsoft To Do", "From Connected apps. Choose which lists show in Vixi."],
          ["Built in", "Vixi's own calendar and lists", "Works right away, with no account needed"],
        ]} min={620} />
        <p>When Vixi changes an event, it writes to the provider first, so the change shows on your phone&apos;s calendar and other apps too.</p>
      </Sec>

      <Sec page={P} id="calendar-page">
        <ul>
          <li>Views: Day, 3 days, Week, Month and Agenda.</li>
          <li>Create, move and resize events, set repeats, guests, reminders and a video link, and answer invites.</li>
          <li>Quick add: type &ldquo;Dinner with Sam Fri 7pm at Nora&rdquo; or &ldquo;Call bank tomorrow !high&rdquo;. You see the draft event or to-do before it saves.</li>
          <li>Vixi&apos;s suggestions appear as ghost events with Accept and Discard.</li>
          <li>Overlapping events are marked.</li>
          <li>Upcoming automation runs can show as dashed Vixi AI tasks. You can also add them to a &ldquo;Vixi AI&rdquo; calendar in Google, so they show on your phone.</li>
        </ul>
        <p>Settings cover your default calendar, week start, working hours and days, default event length, a second time zone and whether to show declined events.</p>
      </Sec>

      <Sec page={P} id="find-time">
        <p>Ask for time and Vixi looks at free and busy times across all your calendars, inside your working hours, and shows the best few slots on a card. Pick one and it books it. With a Google account, it can also check guests&apos; free and busy times.</p>
        <p>For a recurring event, Vixi asks whether a change is for this event, this and following events, or all of them, unless you already said.</p>
      </Sec>

      <Sec page={P} id="todos">
        <ul>
          <li><strong>Today</strong> shows what is overdue, what is planned for today, what Vixi is working on, and what you finished.</li>
          <li><strong>Plan my day</strong> suggests time blocks for your to-dos in free time. Nothing is booked until you accept.</li>
          <li>Drag a to-do onto the calendar to block time for it.</li>
          <li>Unfinished to-dos can move to today at midnight, wait for you to decide, or stay where they are.</li>
          <li>When you ask Vixi to handle something, it can add a to-do assigned to itself and mark it done when it finishes.</li>
          <li>A <strong>morning brief</strong> at a time you choose sends today&apos;s events and top to-dos in one message. It runs as an <Link href="/docs/automations">automation</Link>.</li>
        </ul>
      </Sec>

      <Sec page={P} id="safety">
        <p>Every calendar or to-do change Vixi makes shows an <strong>Undo</strong> card in the chat and is listed under changes by Vixi.</p>
        <Table label="When Vixi asks first" head={["Change", "Approval"]} rows={[
          ["Your own events with no guests, to-dos", "Goes ahead, with Undo"],
          ["Inviting guests, editing an event with guests, answering an invite", "Counts as sending as you, so it follows your approval mode"],
          ["Deleting an event with guests, or a whole repeating series", "Counts as a destructive action, so it follows your approval mode"],
        ]} min={560} />
        <Note title="Vixi needs edit access">
          <p>If an account is connected for reading only, Vixi shows an <strong>Allow</strong> button the first time it needs to change something. See <Link href="/docs/connections#approval-modes">approval modes</Link>.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
