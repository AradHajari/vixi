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
        <Q q="How is it different from a chat assistant?"><p>It takes the steps, not only the answer. It can browse, fill in forms, write files, work in the apps you connect and use your computer, then report what it did. Each step shows in the chat.</p></Q>
        <Q q="Is it the same on my phone and the web?"><p>Yes. You have one Vixi. Every app shows the same chats, memory and connections, so you can start on one device and finish on another.</p></Q>
        <Q q="What happens when I close the app?"><p>Work keeps running in your workspace. You get a notification when a chat is done or needs your input. After about five idle hours your Vixi sleeps, and it wakes in seconds when you come back.</p></Q>
        <Q q="Which languages does it support?"><p>The apps and website come in 23 languages, and you can chat in your own language. These docs are in English.</p></Q>
      </Sec>

      <Sec page={P} id="control">
        <Q q="Will Vixi spend money without asking?"><p>No. Every payment needs your approval on your device with Face ID, a fingerprint or a passkey, in every approval mode, and it can&apos;t go over the spending limits you set. See <Link href="/docs/payments">Payments</Link>.</p></Q>
        <Q q="Will it send messages or emails as me?"><p>Only with the access you allow. Sending as you is a risky action: in <strong>Ask every time</strong> and <strong>Smart</strong> it asks first, and in <strong>Auto</strong> it asks unless you turned that action on in Settings → Auto mode. See <Link href="/docs/connections#approval-modes">Approval modes</Link>.</p></Q>
        <Q q="How do I stop it?"><p>Press <strong>Stop</strong> in the chat, or <kbd>Esc</kbd> on a computer. To change direction instead, just send a new message. See <Link href="/docs/chat">Chat and steering</Link>.</p></Q>
        <Q q="How can I see what it did?"><p>Open any step in the chat to see its details. <strong>Activity</strong> lists what Vixi did in your chats, plus sign-ins, devices, apps and payments.</p></Q>
      </Sec>

      <Sec page={P} id="privacy">
        <Q q="Is my data used to train AI models?"><p>No. Vixi AI doesn&apos;t sell your data, use it for ads or use your conversations to train AI models. Read the <Link href="/privacy">Privacy policy</Link> and <Link href="/docs/privacy">Privacy and your data</Link>.</p></Q>
        <Q q="Does the model see my passwords?"><p>No. Passwords and keys are saved in an encrypted vault through a secure form, and the model never sees their values. See <Link href="/docs/connections#vault">Secrets and the vault</Link>.</p></Q>
        <Q q="How do I see or delete what Vixi remembers?"><p>Open <strong>What Vixi knows</strong> to read, edit or delete any memory, or ask Vixi in chat. See <Link href="/docs/memory">Memory</Link>.</p></Q>
        <Q q="How do I download my data or delete my account?"><p>In Settings, <strong>Download your data</strong> gives you your chats, memory, files, activity and payment history in one file. <strong>Delete account</strong> permanently deletes your account and everything Vixi keeps for you.</p></Q>
      </Sec>

      <Sec page={P} id="plans">
        <Q q="Is Vixi free?"><p>Vixi Cloud has a free plan and paid plans. See <Link href="/pricing">Pricing</Link>. Self-hosting has no license fee: you pay for your server and your model provider.</p></Q>
        <Q q="Which AI model does it use?"><p>On Vixi Cloud, Vixi picks the model for each job, and your plan sets how capable it is. On your own server you choose the models. See <Link href="/docs/models">Models</Link>.</p></Q>
        <Q q="Can I use my own Claude Code or Codex subscription?"><p>Yes. Connect them and Vixi hands coding work to them. See <Link href="/docs/coding">Coding</Link>.</p></Q>
      </Sec>

      <Sec page={P} id="open-source">
        <Q q="Is Vixi open source?"><p>Yes. The server and agent runtime use AGPL-3.0, and the apps, SDK, protocol and computer connector use Apache-2.0. See <Link href="/docs/contributing">Source and contributing</Link>.</p></Q>
        <Q q="Can I run it on my own server?"><p>Yes, with Docker Compose and your own model keys or Ollama. See <Link href="/docs/self-hosting">Self-hosting</Link>.</p></Q>
        <Q q="How well does it perform?"><p>We publish every registered benchmark run, including ties and losses. See <Link href="/docs/benchmarks">Benchmarks</Link>.</p></Q>
        <Q q="Still stuck?"><p>Check the <Link href="/status">status page</Link> or <Link href="/support">contact support</Link>. In the app, Settings → <strong>Report a problem</strong> sends a note straight to the team.</p></Q>
      </Sec>
    </DocPage>
  );
}
