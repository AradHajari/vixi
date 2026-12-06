import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("coding");
const P = "coding" as const;

export default function Coding() {
  return (
    <DocPage page={P}>
      <p>Vixi writes, runs and fixes code with its own tools: a terminal, file editing and code execution. It works wherever your Vixi runs: on your computer with the desktop app, on your own server, or in Vixi Cloud. If you already use Claude Code or Codex, Vixi can hand work to it, on your own subscription, and follow it until it finishes.</p>

      <Sec page={P} id="examples">
        <ul>
          <li>&ldquo;Write a script that renames these photos by the date they were taken.&rdquo;</li>
          <li>&ldquo;Build me a small to-do app and show me a preview.&rdquo;</li>
          <li>&ldquo;Clone my repo, fix the failing test and push a branch.&rdquo;</li>
          <li>&ldquo;Use Claude Code to migrate this project to the new API.&rdquo;</li>
          <li>&ldquo;Roll back the last change.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="where-code-runs">
        <p>Code runs where your Vixi runs. Vixi either does the work with its own tools or hands it to your coding agent, and you can name one.</p>
        <Diagram id="code-where-svg" title="Who does the coding" h={232}
          desc="Your chat goes to Vixi. Vixi either codes with its own tools, or runs your coding agent's command-line tool on the same machine and checks what it reports back.">
          <Box x={250} y={16} w={180} h={64} t="Your chat" s={["Vixi plans the work"]} tone="m" />
          <Arrow d="M300 82V112H130V139" />
          <Arrow d="M380 82V112H550V139" />
          <Box x={20} y={142} w={240} h={76} t="Vixi's own tools" s={["Terminal, files, code", "No setup needed"]} tone="k" />
          <Box x={420} y={142} w={240} h={76} t="Your coding agent" s={["Claude Code, Codex, OpenCode", "Your own subscription"]} />
        </Diagram>
        <Table label="Where code runs" head={["", "Vixi's own tools", "Your coding agent"]} min={620} rows={[
          ["Who writes the code", "Vixi", "Claude Code, Codex or OpenCode"],
          ["Where", "The computer, server or Cloud instance that runs Vixi", "The same machine: Vixi runs the agent's command-line tool in its terminal"],
          ["Who pays for the model", "Your Vixi Cloud plan, or your own model key", "Your own subscription with that agent"],
          ["Setup", "None", "Install the agent's command-line tool and sign in"],
        ]} />
        <p>A Vixi Cloud instance has Node.js, npm, Python with uv, ripgrep and Chromium. Vixi can install more packages when it needs them. On your own computer, it uses the tools you have installed.</p>
      </Sec>

      <Sec page={P} id="your-coding-agents">
        <p>Vixi hands a coding task to another agent through its skills: <strong>Claude Code</strong> and <strong>Codex</strong> come with Vixi, and <strong>OpenCode</strong> is an optional skill. Vixi runs the agent&apos;s command-line tool in its terminal, either for one task that returns a result or as a longer session it keeps talking to.</p>
        <ol>
          <li>Install the agent on the machine where Vixi runs and sign in, for example with <code>npm install -g @anthropic-ai/claude-code</code> and then <code>claude</code>.</li>
          <li>Ask Vixi to use it, for example &ldquo;use Codex for this&rdquo;.</li>
          <li>Vixi follows the run and tells you what changed.</li>
        </ol>
        <p>A long run can keep going in the background. While it runs:</p>
        <ul>
          <li>It shows as a background process, and Vixi is notified when it finishes.</li>
          <li>You can ask Vixi to check on it, send it more instructions, or stop it.</li>
          <li>When it finishes, Vixi reads the result, checks it and tells you what changed.</li>
          <li>Your Claude or ChatGPT subscription can also be Vixi&apos;s own model: sign in with Claude Code, or run <code>hermes auth add openai-codex</code>.</li>
        </ul>
        <p>For several independent parts, Vixi can work in separate git worktrees, each on its own branch, and it can split work between its own <Link href="/docs/delegation">helpers</Link>.</p>
        <Note title="Your agent, your login"><p>Vixi uses the agent&apos;s own login on that machine. If you also use Claude Code or Codex yourself, give Vixi its own login, because both programs refresh the same tokens and can sign each other out. See <Link href="/docs/user-guide/security#borrowed-cli-logins">Borrowed CLI logins</Link>.</p></Note>
      </Sec>

      <Sec page={P} id="projects">
        <p>A project is a folder or repository in the desktop app&apos;s Projects sidebar. The app finds the Git repositories in your home folder, and you can add others. With a project open, you have:</p>
        <ul>
          <li>its chats, grouped under the project when you group the sidebar by project;</li>
          <li>worktrees, each shown as its own lane under the project;</li>
          <li>project instructions in files such as <code>AGENTS.md</code>, which Vixi reads when it works there;</li>
          <li>the Git review pane and a terminal beside the chat;</li>
          <li>a preview pane for pages and files.</li>
        </ul>
        <p>You can pick the model for each chat in the model picker.</p>
      </Sec>

      <Sec page={P} id="git-github">
        <p>The desktop app&apos;s review pane (<strong>Cmd/Ctrl+G</strong>) shows the branch, changed files and diffs for uncommitted work, the whole branch, or just what Vixi changed in its last turn. From it you can stage and unstage files, revert changes, commit with a written or generated message, commit and push, create and switch branches, and create a pull request with the GitHub CLI or ask Vixi to open it.</p>
        <p>To reach GitHub, Vixi uses its GitHub skill with the <code>gh</code> command-line tool, signed in with your account. It can clone private repos, open and review pull requests, and push.</p>
        <p>A <Link href="/docs/user-guide/git-worktrees">git worktree</Link> lets Vixi work on a parallel copy of the repo on a new branch, without touching your checkout.</p>
      </Sec>

      <Sec page={P} id="preview">
        <p>Vixi runs installs, tests and builds in its terminal. Long ones run in the background and notify Vixi when they finish, so it doesn&apos;t sit and wait. For a web app, Vixi starts a dev server and can open it in the desktop app&apos;s preview pane, where it can also click through the page. If Vixi runs on another machine, its localhost isn&apos;t yours: ask for a push to GitHub, or download the files from the file browser.</p>
      </Sec>

      <Sec page={P} id="undo">
        <p>Undo for files comes from <strong>checkpoints</strong>, which are off by default. Turn them on with <code>checkpoints.enabled: true</code> in <code>config.yaml</code>, or start a chat with <code>hermes chat --checkpoints</code>. Vixi then snapshots files before destructive changes, and <code>/rollback</code> lists and restores them.</p>
        <ul>
          <li>Checkpoints are kept in a separate git store in Vixi&apos;s folder. Your own <code>.git</code> is never touched.</li>
          <li>In the desktop app, the review pane&apos;s <strong>Last turn</strong> view shows what Vixi just changed, and you can revert uncommitted changes there.</li>
          <li>In a chat, <code>/undo</code> removes the last exchange from the conversation. It doesn&apos;t change files.</li>
          <li>Older changes can be undone with git.</li>
        </ul>
        <p>Read more in <Link href="/docs/user-guide/checkpoints-and-rollback">Checkpoints and rollback</Link>.</p>
      </Sec>

      <Sec page={P} id="safety">
        <p>Coding follows your <Link href="/docs/connections#approval-modes">approval mode</Link>. Commands that match a dangerous pattern, such as recursive deletes, piping a download into a shell, or overwriting system files, ask first in Manual. When your coding agent runs through Vixi&apos;s terminal, its own permission settings apply inside it.</p>
        <p>On an approval you can allow once, for this session, or always. A scheduled task or other run with nobody present can&apos;t merge a pull request, publish a release or push to <code>main</code> by default. Pushes to other branches still run.</p>
        <p>File writes to <code>~/.ssh</code> and to Vixi&apos;s own secret files are always blocked. Vixi can create a project&apos;s <code>.env</code> file, but it can&apos;t read the values back.</p>
      </Sec>

      <Sec page={P} id="limits">
        <ul>
          <li>Your coding agent must be installed and signed in where Vixi runs. Vixi can&apos;t reach a coding agent on another computer.</li>
          <li>Cost and token numbers for your own agent come from that agent. Some agents don&apos;t report them.</li>
          <li>Apps Vixi builds on a remote machine aren&apos;t on your computer. It can share files, or push to GitHub.</li>
        </ul>
        <p>Related: <Link href="/docs/files">Files and documents</Link>, <Link href="/docs/delegation">Helpers</Link>, <Link href="/docs/computers">Your computers</Link>.</p>
      </Sec>
    </DocPage>
  );
}
