import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram, Label } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("chat");
const P = "chat" as const;

export default function Chat() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p>Everything starts in a chat. You say what you want in plain words, and Vixi plans the steps, uses its tools and shows each step as it works. You can add to the request, steer it or stop it at any time, from the web, desktop or mobile app, or from a messaging app you connected.</p>
        <p>A chat is not a single question and answer. In one turn Vixi can search the web, open pages, run commands and code, read and write files, use the apps you connected and hand parts of the work to subagents. Long work keeps running while you do something else.</p>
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
        <p>Type in the message box and press <kbd>Enter</kbd> to send. <kbd>Shift</kbd>+<kbd>Enter</kbd> adds a new line, and <kbd>Esc</kbd> or the Stop button ends a turn that is running. Where your browser or app allows it, the microphone button lets you dictate.</p>
        <p>The controls under the message box apply to this chat:</p>
        <Table label="Composer controls" head={["Control", "What it does"]} rows={[
          ["Attach", "Adds files and images. You can also drag and drop or paste them. In the web app each file can be up to 16 MiB."],
          ["Model", "Picks the model for this chat. On Vixi Cloud that's Best or Fast, depending on your plan. With your own key, any model your provider offers. Switching keeps the chat's history."],
          ["Thinking", "Sets how hard the model thinks before it answers, for models that support it."],
          ["Approvals", <>Manual, Smart or Off for risky commands. See <Link href="/docs/privacy-security">Security and privacy</Link>.</>],
          ["Where it runs", <>A chat runs where your Vixi runs: in Vixi Cloud, on your computer through the desktop app, or on your own server. See <Link href="/docs/getting-started">Getting started</Link>.</>],
        ]} />
        <p>Images go straight to the model when it can see images. If it can&apos;t, Vixi describes them with a vision tool. Other files are saved where Vixi runs, so it can read them when it needs them. Read <Link href="/docs/files">Files and documents</Link> for what it can do with them.</p>
        <p>Every app shows the same chats, because they all talk to your one Vixi.</p>
      </Sec>

      <Sec page={P} id="steering">
        <p>You don&apos;t have to wait for Vixi to finish. A message you send while it works goes into a queue above the message box and goes as the next turn. You can queue several. The queue lives in your Vixi, so every window on the chat sees the same list.</p>
        <Diagram id="steer-svg" title="Three ways to send while Vixi works" h={262}
          desc="While a turn runs, a message you send waits in a queue and goes when Vixi is done. Steer adds a note Vixi reads after its next tool call, without stopping. Stop ends the turn and pauses the queue.">
          <Box x={20} y={20} w={200} h={70} t="Vixi is working" s={["A turn with several steps"]} tone="m" />
          <Arrow d="M222 55H262" />
          <Box x={265} y={20} w={395} h={70} t="You send a message" s={["It waits in the queue above the message box"]} />
          <Arrow d="M340 92V143" /><Arrow d="M462 92V118H130V143" /><Arrow d="M560 92V143" />
          <Box x={20} y={146} w={210} h={96} t="Queued (Enter)" s={["Waits until Vixi is done,", "then goes as the next turn,", "oldest first"]} tone="k" />
          <Box x={245} y={146} w={200} h={96} t="Steer" s={["Vixi keeps working.", "Your note arrives after", "its next tool call."]} tone="k" />
          <Box x={460} y={146} w={200} h={96} t="Stop" s={["The turn ends.", "The queue pauses", "until you resume it."]} />
          <Label x={340} y={258} mid>/stop also ends this chat&apos;s background commands and subagents.</Label>
        </Diagram>
        <Table label="Sending while Vixi works" head={["Action", "What happens"]} rows={[
          ["Send (Enter)", "The message joins the queue. When the turn ends, queued messages go out one per turn, oldest first. In a messaging app, /queue does the same."],
          ["Steer", "Type /steer and a note. The note reaches Vixi after its next tool call, so it can change direction without stopping the turn or starting a new one."],
          ["Stop", "Ends the turn. Queued messages wait: resume the queue, or send, edit or delete them one by one. Type /stop to also end the background commands and subagents this chat started."],
          ["Edit or remove", "Edit a queued message in place or delete it before it is sent."],
        ]} />
        <p>If Vixi is waiting for your approval, answer the card first. An approval you don&apos;t answer in time, 5 minutes by default, counts as no.</p>
      </Sec>

      <Sec page={P} id="edit-fork">
        <ul>
          <li><strong>Rewind</strong> (<code>/rewind</code> in the terminal app) to pick one of your earlier messages, edit it and send it again from that point. Later messages are set aside.</li>
          <li><strong>Branch</strong> (<code>/branch</code>, or <code>/fork</code>) to copy the chat and try a different path. The original stays as it was.</li>
          <li><strong>Retry</strong> (<code>/retry</code>) to send your last message again. Some steps of a failed turn may already have run.</li>
          <li><strong>Undo</strong> (<code>/undo</code>) to remove the last exchange. You can also copy a reply, and show or hide Vixi&apos;s thinking.</li>
        </ul>
        <p>Commands that throw away part of a chat, such as <code>/undo</code>, ask you to confirm first. Stop a running turn before you use them.</p>
      </Sec>

      <Sec page={P} id="what-you-see">
        <p>Each turn shows what Vixi is doing as it happens:</p>
        <ul>
          <li><strong>Tool steps</strong>: searches, pages read, commands run and files changed, each with details you can open.</li>
          <li><strong>Task progress</strong> above the message box for longer work.</li>
          <li><strong>Approval cards</strong> when a command needs your OK. Answer in whichever app you have open.</li>
          <li><strong>Previews</strong>: in the desktop app, web pages, files and tool output open in a side panel while you keep chatting.</li>
          <li><strong>Changed files</strong>: in the desktop app, a review pane shows what Vixi changed in the last turn, and checkpoints let you roll file changes back.</li>
          <li><strong>Background processes</strong>: long commands that keep running, with their time and latest output.</li>
          <li><strong>Browser steps</strong>: what Vixi does when it uses a browser. See <Link href="/docs/research">Research and the browser</Link>.</li>
          <li><strong>Subagents</strong>: when Vixi splits work, each subagent&apos;s progress, with Steer and Stop. See <Link href="/docs/delegation">Subagents</Link>.</li>
        </ul>
      </Sec>

      <Sec page={P} id="long-chats">
        <p>The context meter shows how much of the model&apos;s context window the chat uses. Click it, or type <code>/context</code>, to see what fills it. <code>/usage</code> shows the tokens and estimated cost so far. When a chat gets long, Vixi summarizes older messages and keeps going in the same chat.</p>
        <p>You can also summarize now with <code>/compress</code>, or start fresh with <code>/new</code>. Read <Link href="/docs/compaction">Context and compaction</Link> for the details.</p>
      </Sec>

      <Sec page={P} id="notifications">
        <p>On Vixi Cloud, Vixi sends a notification to your phone or browser when a chat finishes, when it has a question for you, or when it needs your OK. Selecting it opens the chat.</p>
        <ul>
          <li>Phone: push notifications from the mobile app. Web: browser notifications. Desktop app: system notifications while it runs.</li>
          <li>You aren&apos;t notified about a chat you are actively using, or about a reply that already went to a messaging app.</li>
          <li>Vixi can also notify you itself during a task, for example when a scheduled job finds something.</li>
        </ul>
      </Sec>

      <Sec page={P} id="anywhere">
        <p>Your chats are the same in every app: start on your laptop, approve on your phone, read the answer on the web. They all connect to your one Vixi. You can also talk to it from Telegram, WhatsApp, Slack, Discord and other messaging apps. See <Link href="/docs/downloads">Apps and downloads</Link>.</p>
        <Note title="Safety">
          <p>Risky commands, such as deleting files or changing system settings, ask first, depending on your approval mode. Some actions are always refused, whatever the mode. Read <Link href="/docs/privacy-security">Security and privacy</Link>.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
