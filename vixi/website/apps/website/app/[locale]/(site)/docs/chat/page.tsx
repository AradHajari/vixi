import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("chat");
const P = "chat" as const;

export default function Chat() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p>Everything starts in a chat. You say what you want in plain words, and Vixi plans the steps, uses its tools and devices, and shows each step as it works. You can add to the request, change course or stop it at any time, from any of your devices.</p>
        <p>A chat is not a single question and answer. Vixi can search, open pages, run code, edit files, use your connected apps and start helpers inside one turn, and it can keep working while you do something else.</p>
      </Sec>

      <Sec page={P} id="ask">
        <ul>
          <li>&ldquo;Read these three PDFs and give me a one-page summary with the differences.&rdquo;</li>
          <li>&ldquo;Find me a dentist near work that is open on Saturdays.&rdquo;</li>
          <li>&ldquo;Plan my week: move anything that clashes and block two hours for deep work each morning.&rdquo;</li>
          <li>&ldquo;Fix the failing test in my project and show me the diff before you commit.&rdquo;</li>
          <li>While it works: &ldquo;Actually, only look at flights after 6 pm.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="composer">
        <p>Type in the message box and press <kbd>Enter</kbd> to send. <kbd>Shift</kbd>+<kbd>Enter</kbd> adds a new line, and <kbd>Esc</kbd> stops a turn that is running. Where your browser or app supports it, a microphone button lets you dictate.</p>
        <p>The controls under the message box apply to this chat:</p>
        <Table label="Composer controls" head={["Control", "What it does"]} rows={[
          ["Attach", "Adds files and photos. You can also paste or drop files. On a phone you can take a photo or scan pages."],
          ["Model", "Default thinks a medium amount. Best thinks the most and is included in paid plans. Fast gives the quickest answers. Switching keeps the chat's history."],
          ["Thinking", "Turns extra thinking on or off for faster or more careful answers."],
          ["Approvals", <>Ask every time, Smart or Auto for this chat. See <Link href="/docs/connections#approval-modes">approval modes</Link>.</>],
          ["Devices", <>Which of your computers Vixi can use in this chat. The cloud is always available. See <Link href="/docs/computers">Your computers</Link>.</>],
        ]} />
        <p>One message can carry up to 20 files of up to 512 MB each. Vixi looks at up to 12 images at once and opens the rest when it needs them. Read <Link href="/docs/files">Files and documents</Link> for what it can do with them.</p>
        <p>If you are offline, your message waits and sends by itself when you are back. Messages with attachments need a connection.</p>
      </Sec>

      <Sec page={P} id="steering">
        <p>You don&apos;t have to wait for Vixi to finish. A message you send while it works goes into a queue above the message box and waits there: nothing reaches the running turn until you say so. You can queue several, and each shows the time you sent it.</p>
        <Diagram id="steer-svg" title="Three ways to send while Vixi works" h={262}
          desc="While a turn runs, a message you send waits in a queue and goes when Vixi is done. Send now has Vixi answer it after the current step instead. Stop ends the turn and keeps queued messages unsent.">
          <Box x={20} y={20} w={200} h={70} t="Vixi is working" s={["A turn with several steps"]} tone="m" />
          <Arrow d="M222 55H262" />
          <Box x={265} y={20} w={395} h={70} t="You send a message" s={["It waits in the queue above the message box"]} />
          <Arrow d="M340 92V143" /><Arrow d="M462 92V118H130V143" /><Arrow d="M560 92V143" />
          <Box x={20} y={146} w={210} h={96} t="Queued (Enter)" s={["Waits until Vixi is done,", "then goes as the next turn,", "oldest first"]} tone="k" />
          <Box x={245} y={146} w={200} h={96} t="Send now" s={["The turn ends now.", "Nothing planned runs.", "Your message goes first."]} tone="k" />
          <Box x={460} y={146} w={200} h={96} t="Stop" s={["The turn ends.", "Queued messages", "are held, not sent."]} />
          <Label x={340} y={258} mid>Send now and Stop both halt side effects at the next step.</Label>
        </Diagram>
        <Table label="Sending while Vixi works" head={["Action", "What happens"]} rows={[
          ["Send (Enter)", "The message joins the queue. When the turn ends, queued messages go out one per turn, oldest first."],
          ["Send now", "On a queued message, or Cmd/Ctrl+Enter in the message box. The step Vixi is on finishes, nothing more it planned runs, and it answers your message first. A long command that was already running moves to the background list, where you can stop it."],
          ["Stop", "Ends the turn. Background commands this chat started in the cloud are closed too. A message still in the queue is marked Not sent: send it or discard it."],
          ["Edit or remove", "Edit a queued message in place (it keeps its spot) or remove it. Nothing is sent while you edit."],
        ]} />
        <p>If Vixi is waiting for your approval, Send now keeps the message first in the queue until you answer that card. Nothing an interrupted turn had planned keeps running in the background.</p>
      </Sec>

      <Sec page={P} id="edit-fork">
        <ul>
          <li><strong>Edit</strong> one of your earlier messages to send it again from that point. Later messages in the chat are replaced.</li>
          <li><strong>Fork chat</strong> from a message to continue in a new chat from that point. The original stays as it was.</li>
          <li><strong>Try again</strong> appears when a turn fails or doesn&apos;t finish. Some steps of the failed turn may already have run.</li>
          <li><strong>Copy</strong> a reply, or show and hide Vixi&apos;s thinking.</li>
        </ul>
        <p>You can&apos;t edit while Vixi or its helpers are still working in the chat. Stop them first.</p>
      </Sec>

      <Sec page={P} id="what-you-see">
        <p>Each turn shows what Vixi is doing as it happens:</p>
        <ul>
          <li><strong>Tool steps</strong>: searches, pages read, commands run and files changed, each with details you can open.</li>
          <li><strong>A plan</strong> with progress for longer tasks.</li>
          <li><strong>Approval cards</strong> when an action needs your OK. Answer on any device; the answer applies everywhere.</li>
          <li><strong>Live cards</strong>: interactive cards for choices, forms, comparisons, progress, time slots and diffs, updated in place.</li>
          <li><strong>Changed files</strong> with a diff, and <strong>Undo</strong> and Redo for changes Vixi made.</li>
          <li><strong>Background tasks</strong>: long commands that keep running, with their time and a Stop button.</li>
          <li><strong>Live view</strong>: the pages and computer screens Vixi is using. You can take over the cloud browser. See <Link href="/docs/research#take-over">take over</Link>.</li>
          <li><strong>Helpers</strong>: when Vixi splits work, each helper&apos;s progress. See <Link href="/docs/delegation">Helpers</Link>.</li>
        </ul>
      </Sec>

      <Sec page={P} id="long-chats">
        <p>The ring next to the message box shows how much of the model&apos;s context window the chat uses, what fills it and what it has cost so far, including helpers. When a chat gets long, Vixi summarizes earlier messages and keeps going. The messages above stay visible to you.</p>
        <p>If a chat is too long even after summarizing, Vixi offers <strong>Continue in a new chat</strong>, which starts with a summary of this one. Read <Link href="/docs/compaction">Context and compaction</Link> for the details.</p>
      </Sec>

      <Sec page={P} id="notifications">
        <p>Vixi sends one notification when a chat finishes, when it has a question for you, or when it needs your OK. Selecting it opens the chat.</p>
        <ul>
          <li>Web: browser notifications. Phone: push notifications. Desktop app: notices while the app runs.</li>
          <li>You aren&apos;t notified about the chat you are looking at. If you are active on one device, notifications go only to that device.</li>
          <li>Turn notifications on or off in Settings, per event type, and for one chat, project or workspace from its menu. The most specific setting wins.</li>
        </ul>
      </Sec>

      <Sec page={P} id="anywhere">
        <p>Your chats are the same on every device: start on your laptop, approve on your phone, read the answer on the web. A chat can also show which device a message came from and which computer it ran on. See <Link href="/docs/downloads">Apps and downloads</Link>.</p>
        <Note title="Safety">
          <p>Risky actions such as sending as you, deleting or uploading ask first, depending on the chat&apos;s approval mode. Payments always need your approval on your device. Read <Link href="/docs/connections">Approvals and secrets</Link>.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
