import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("coding");
const P = "coding" as const;

export default function Coding() {
  return (
    <DocPage page={P}>
      <p>Vixi writes, runs and fixes code. By default it works on its own cloud computer, so you don&apos;t need anything installed. If you already use a coding agent such as Claude Code or Codex, Vixi can hand work to it on your own computer, on your own subscription, and follow it until it finishes.</p>

      <Sec page={P} id="examples">
        <ul>
          <li>&ldquo;Write a script that renames these photos by the date they were taken.&rdquo;</li>
          <li>&ldquo;Build me a small to-do app and show me a preview.&rdquo;</li>
          <li>&ldquo;Clone my repo, fix the failing test and push a branch.&rdquo;</li>
          <li>&ldquo;Use Claude Code on my laptop to migrate this project to the new API.&rdquo;</li>
          <li>&ldquo;Undo that last change.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="where-code-runs">
        <p>There are two places code can run. Vixi picks one from what you ask, and you can name one.</p>
        <Diagram id="code-where-svg" title="Where coding work runs" h={232}
          desc="Your chat goes to Vixi. Vixi either codes on its own cloud computer, or hands the task to your coding agent on your paired computer, which reports back.">
          <Box x={250} y={16} w={180} h={64} t="Your chat" s={["Vixi plans the work"]} tone="m" />
          <Arrow d="M300 82V112H130V139" />
          <Arrow d="M380 82V112H550V139" />
          <Box x={20} y={142} w={240} h={76} t="Vixi's cloud computer" s={["Vixi codes itself", "No setup needed"]} tone="k" />
          <Box x={420} y={142} w={240} h={76} t="Your computer" s={["Claude Code, Codex and others", "Your own subscription"]} />
        </Diagram>
        <Table label="Where code runs" head={["", "Vixi's cloud computer", "Your coding agent"]} min={620} rows={[
          ["Who writes the code", "Vixi", "Claude Code, Codex, Gemini CLI, OpenCode, Cursor or Antigravity"],
          ["Where", "A private workspace folder in your Vixi workspace", "Your paired computer"],
          ["Who pays for the model", "Your Vixi plan", "Your own subscription with that agent"],
          ["Setup", "None", "Pair a computer and connect or sign in to the agent"],
        ]} />
        <p>The cloud computer has Node.js, pnpm, Python with uv, a C and C++ compiler, git, ripgrep and the GitHub CLI. Vixi can install more packages in user space. It works in one folder per project.</p>
      </Sec>

      <Sec page={P} id="your-coding-agents">
        <p>Vixi can hand a coding task to an agent on your computer with the <code>code_delegate</code> tool. Supported agents are <strong>Claude Code</strong>, <strong>Codex</strong>, <strong>Gemini CLI</strong>, <strong>OpenCode</strong>, <strong>Cursor</strong> and <strong>Antigravity</strong>.</p>
        <ol>
          <li><Link href="/docs/computers">Pair your computer</Link> with Vixi.</li>
          <li>Install the agent there and sign in. For Claude Code you can also paste a token from <code>claude setup-token</code> or an Anthropic API key in Connections. Codex connects with a device code.</li>
          <li>Ask Vixi to use it, for example &ldquo;use Codex for this&rdquo;. Vixi can also choose it when a project sets it as the default.</li>
        </ol>
        <p>The task starts in seconds and runs in the background on your computer. It has no time limit, and it keeps going if you close the app or Vixi restarts. While it runs:</p>
        <ul>
          <li>It appears as a helper in the chat, with its live step and what it costs on your plan, when the agent reports that.</li>
          <li>You can send it a message to steer it, or stop it.</li>
          <li>If it has a question, Vixi answers it or asks you.</li>
          <li>When it finishes, Vixi gets a short report, checks the result and tells you what changed.</li>
        </ul>
        <p>A chat that isn&apos;t in a project works in a scratch folder on your computer with its own git repository, so every change shows as a diff. For several independent parts, Vixi can start one agent per part, each in its own git worktree and branch, then review and merge them.</p>
        <Note title="Only agents you allowed"><p>Vixi only calls agents that your computer reports as installed and signed in, and that you haven&apos;t switched off. A project can narrow this list further. Vixi refuses to run these agents through the plain shell instead.</p></Note>
      </Sec>

      <Sec page={P} id="projects">
        <p>A project is a folder or repository you open in Vixi: on your computer, or on Vixi&apos;s cloud computer. You can add a folder path or bring a repo in from GitHub. The project home shows:</p>
        <ul>
          <li>its chats and which are working or waiting for you;</li>
          <li>which coding agents are ready, need sign-in or aren&apos;t installed, and which ones the project allows;</li>
          <li>project memory, which Vixi writes as it learns and you can edit;</li>
          <li>a Git panel and the project&apos;s scripts;</li>
          <li>the commands and edits you allowed for this project.</li>
        </ul>
        <p>Each project can set a default agent and model, and you can pick another agent and model for one chat.</p>
      </Sec>

      <Sec page={P} id="git-github">
        <p>The Git panel shows changes, branches and history. From it you can stage files or hunks, commit with a written or suggested message, pull, push, switch or create branches, merge or rebase, stash, and open a pull request. Discarding changes, force pushing and deleting a branch ask you to confirm and say what would be lost.</p>
        <p>To reach GitHub, Vixi uses your <Link href="/docs/integrations">connected GitHub account</Link> through the <code>github_git</code> tool. It can clone private repos, pull, fetch and push. The token never reaches the model, the terminal or a file. Vixi pushes only when you ask, on a new branch, and a push asks for approval in Ask every time and Smart modes.</p>
        <p>When you review a diff in the app, you can comment on a line and add the comment to your next message.</p>
      </Sec>

      <Sec page={P} id="preview">
        <p>Vixi runs installs, tests and builds in the terminal. Long ones run in the background and notify Vixi when they finish, so it doesn&apos;t sit and wait. For a web app, Vixi starts a dev server and opens it in its <Link href="/docs/research">cloud browser</Link> to check the page, because you can&apos;t open the cloud computer&apos;s localhost yourself. To get the code, ask for a zip or a push to GitHub.</p>
      </Sec>

      <Sec page={P} id="undo">
        <p>Each message that changes files gets a <strong>Files changed</strong> card under Vixi&apos;s reply, with the number of files and lines added and removed. Open it to see each diff, then select <strong>Undo</strong> or <strong>Redo</strong>. You can also ask Vixi to undo.</p>
        <ul>
          <li>Vixi keeps the last 5 messages with file changes in each chat. Older changes can be undone with git.</li>
          <li>If a later message changed the same files, Vixi offers to undo that change too.</li>
          <li>If a file changed by hand since, Vixi asks before overwriting it.</li>
          <li>Undo isn&apos;t available while a reply is still running.</li>
          <li>Undo covers the workspace folder. It skips folders such as <code>.git</code>, <code>node_modules</code>, <code>dist</code> and <code>build</code>, and files over 5 MB. It never touches your own <code>.git</code>.</li>
          <li>Change records older than 30 days are removed.</li>
        </ul>
      </Sec>

      <Sec page={P} id="safety">
        <p>Coding follows your <Link href="/docs/connections#approval-modes">approval mode</Link>. When your coding agent runs on your computer, most permission questions are answered on the computer by the run&apos;s policy: reading, editing inside the run folder, and safe commands are allowed. Risky actions such as <code>git push</code>, <code>sudo</code> or anything outside the folder come to you as an approval card.</p>
        <p>On that card you can allow once, decline with feedback, or <strong>Allow for this project</strong>. Project rules can only cover commands and file edits. Deleting, force pushing, pushing, network transfers, privilege changes, payments and deploys are never saved as a project rule.</p>
        <p>In your workspace, Vixi keeps secrets in a gitignored <code>.env</code> file or environment variables, never in code or commits, and asks before rewriting pushed history or deleting other people&apos;s work.</p>
      </Sec>

      <Sec page={P} id="limits">
        <ul>
          <li>Your coding agent needs a paired computer that is online. If it is offline, Vixi says so and can do the work itself.</li>
          <li>Cost and token numbers for your own agent come from that agent. Some agents don&apos;t report them.</li>
          <li>Vixi can&apos;t open apps it builds on its cloud computer for you to use directly. It can share files and zips, or push to GitHub.</li>
        </ul>
        <p>Related: <Link href="/docs/files">Files and documents</Link>, <Link href="/docs/delegation">Helpers</Link>, <Link href="/docs/computers">Your computers</Link>.</p>
      </Sec>
    </DocPage>
  );
}
