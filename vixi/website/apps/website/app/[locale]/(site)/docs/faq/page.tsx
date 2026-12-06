import type { ReactNode } from "react";
import Link from "@vixi/ui/components/i18n/link";
import { DocPage, Sec, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("faq");
const P = "faq" as const;

function Q({ q, children }: { q: string; children: ReactNode }) {
  return (
    <div className="my-6">
      <h3 className="!mb-2 !mt-0 text-[18px]">{q}</h3>
      {children}
    </div>
  );
}

export default function Faq() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="basics">
        <Q q="What is Vixi, in one sentence?"><p>A personal AI agent that does tasks for you across the web, your apps and your devices, and asks before anything risky. Read <Link href="/docs/what-is-vixi">What is Vixi</Link>.</p></Q>
        <Q q="How is it different from a chat assistant?"><p>It takes the steps, not only the answer. It can browse, fill in forms, write files, run commands, work in the apps you connect and use your computer when you allow it, then report what it did. Each step shows in the chat.</p></Q>
        <Q q="Is it the same on my phone and the web?"><p>Yes. You have one Vixi. Every app you sign in on shows the same chats, memory and connections, so you can start on one device and finish on another.</p></Q>
        <Q q="What happens when I close the app?"><p>On Vixi Cloud or your own server, work keeps running. The phone app notifies you when a task is done or needs your input. When your Vixi has been idle for a while it sleeps, and it wakes in seconds when you send a message or a schedule fires. A Vixi on your own computer runs while the desktop app is open.</p></Q>
        <Q q="Which languages does it support?"><p>You can chat in your own language. This website comes in several languages. These docs are in English.</p></Q>
      </Sec>

      <Sec page={P} id="control">
        <Q q="Will Vixi spend money without asking?"><p>No. Vixi can fill in a card you saved only after you approve that fill, in every approval mode, and scheduled or unattended runs can&apos;t fill a card at all. See <Link href="/docs/user-guide/features/credential-vault">Passwords and logins</Link>.</p></Q>
        <Q q="Will it send messages or emails as me?"><p>Only through the apps you connect. Vixi asks before it sends as you, and before other risky steps, depending on your approval mode: <strong>Manual</strong>, <strong>Smart</strong> or <strong>Off</strong>. See <Link href="/docs/connections#approval-modes">Approval modes</Link>.</p></Q>
        <Q q="How do I stop it?"><p>Press <strong>Stop</strong> in the chat. To change direction instead, just send a new message. See <Link href="/docs/chat">Chat and steering</Link>.</p></Q>
        <Q q="How can I see what it did?"><p>Every step shows in the chat, and you can open it to see the details. Past chats stay in your chat history.</p></Q>
      </Sec>

      <Sec page={P} id="privacy">
        <Q q="Is my data used to train AI models?"><p>No. Vixi AI doesn&apos;t sell your data, use it for ads or use your conversations to train AI models. To answer you, Vixi sends what a request needs to the model provider you use. Read the <Link href="/privacy">Privacy policy</Link> and <Link href="/docs/privacy-security">Security and privacy</Link>.</p></Q>
        <Q q="Does the model see my passwords?"><p>Not saved website passwords. Vixi keeps them in an encrypted vault and fills them straight into the page, so they never appear in the chat or in logs. See <Link href="/docs/connections#vault">Secrets and the vault</Link>.</p></Q>
        <Q q="How do I see or delete what Vixi remembers?"><p>Open the memory settings to read, edit or delete any memory, or ask Vixi in chat to forget something. See <Link href="/docs/memory">Memory</Link>.</p></Q>
        <Q q="How do I download my data or delete my account?"><p>For Vixi Cloud, go to <Link href="https://app.tavix.dev">app.tavix.dev</Link>. You can download your data there, and deleting your account removes your Vixi, its files and its backups. On your own computer or server, your data is already yours: the desktop app&apos;s <strong>Back up</strong> saves everything in one file.</p></Q>
      </Sec>

      <Sec page={P} id="plans">
        <Q q="Is Vixi free?"><p>Vixi is free: the Free plan includes a small daily allowance of Vixi models, or you can use your own model key or your own server and pay your model provider directly. Vixi Cloud, your own private Vixi with model usage included, is on the Plus and Pro plans. See <Link href="/pricing">Pricing</Link>.</p></Q>
        <Q q="Which AI model does it use?"><p>On Vixi Cloud, models are included and your plan sets which ones you can use. With your own key you choose the provider and model, such as OpenRouter, OpenAI, Anthropic or a local model. See <Link href="/docs/models">Models</Link>.</p></Q>
        <Q q="Can I use my own Claude Code or Codex subscription?"><p>Yes. Connect them and Vixi can hand coding work to them. That usage is billed by Anthropic or OpenAI. See <Link href="/docs/coding">Coding</Link>.</p></Q>
      </Sec>

      <Sec page={P} id="open-source">
        <Q q="Is Vixi open source?"><p>Yes, under the MIT license. Vixi is based on <Link href="https://github.com/NousResearch/hermes-agent">Hermes Agent</Link> by Nous Research. See <Link href="/docs/contributing">Source and contributing</Link>.</p></Q>
        <Q q="Can I run it on my own server?"><p>Yes, with Docker Compose and your own model key. See <Link href="/docs/self-hosting">Self-hosting</Link>.</p></Q>
        <Q q="How well does it perform?"><p>Vixi doesn&apos;t publish its own benchmark results. How well it does depends mostly on the model you use.</p></Q>
        <Q q="Still stuck?"><p>Check the <Link href="/status">status page</Link>, <Link href="/support">contact support</Link>, or open an issue on <Link href="https://github.com/AradHajari/vixi/issues">GitHub</Link>.</p></Q>
      </Sec>
    </DocPage>
  );
}
