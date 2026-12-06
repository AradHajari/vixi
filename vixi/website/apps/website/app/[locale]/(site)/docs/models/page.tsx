import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { Code, DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("models");
const P = "models" as const;
const c = (s: string) => <code key={s}>{s}</code>;

export default function Models() {
  return (
    <DocPage page={P}>
      <p>Vixi doesn&apos;t make its own language model. It sends each step of your task to a model provider and acts on the answer. On Vixi Cloud, model access is included in your plan. On your own computer or server, you bring a key and choose the provider and model.</p>

      <Sec page={P} id="choices">
        <p>On Vixi Cloud, the model menu in a chat offers two choices:</p>
        <Table label="Model choices in a chat" head={["Choice", "What it is", "Good for"]} rows={[
          ["Best", "The most capable model in your plan", "Writing, code, research and hard questions"],
          ["Fast", "A smaller, quicker model", "Quick answers, lookups and simple steps"],
        ]} />
        <p>Switching keeps the chat&apos;s history. Next to the model, the thinking control sets how hard the model thinks, for models that support it. With your own key, the menu lists the models your provider offers instead.</p>
      </Sec>

      <Sec page={P} id="helpers">
        <p>When Vixi splits a task between <Link href="/docs/delegation">subagents</Link>, they use the main chat&apos;s model unless you give them their own. In the desktop app&apos;s model settings, or with <code>delegation.model</code> in the configuration, you can pick a cheaper model for the work they do.</p>
        <p>A common setup keeps the main chat on the best model, which plans the work, and runs subagents on a cheaper one, since they use most of the tokens.</p>
        <p>Some background jobs, such as summarizing a long chat or reviewing memory and skills after a turn, use an auxiliary model. By default that is your main model. You can point each job at a cheaper one in the configuration.</p>
      </Sec>

      <Sec page={P} id="cloud">
        <p>On Vixi Cloud, models are included in your plan. You don&apos;t need a key.</p>
        <Table label="Model choices by plan on Vixi Cloud" head={["Plan", "Choices you can pick"]} rows={[
          ["Free", "The apps with your own model key, or your own server. See Pricing for what else the free plan includes."],
          ["Plus and Pro", "Best and Fast. Pro has the larger allowance."],
        ]} />
        <p>Each plan has a usage allowance. You can see how much you&apos;ve used at app.tavix.dev. When you reach it, wait for it to reset, move to a bigger plan, or add your own model key. See <Link href="/pricing">Pricing</Link> for the current plans. The <Link href="/privacy">privacy policy</Link> says which providers process your requests on Vixi Cloud.</p>
        <p>A Vixi on your own computer can use Vixi Cloud&apos;s models too: sign in with your Vixi account in the desktop app&apos;s provider settings.</p>
      </Sec>

      <Sec page={P} id="self-hosted">
        <p>A self-hosted server uses your own provider key. Everyone on the server gets Best and Fast, and there are no plan limits: you pay the provider directly. Each user has a daily spending cap, 10 US dollars by default, which you can change with <code>VIXI_DAILY_USD</code>.</p>
        <Diagram id="models-svg" title="How a self-hosted server reaches a model" h={180}
          desc="Your Vixi asks the model proxy for Best or Fast. The proxy, LiteLLM, holds your provider key and sends each request to the model you chose for that name.">
          <Box x={20} y={50} w={180} h={80} t="Your Vixi" s={["Asks for Best", "or Fast"]} tone="m" />
          <Arrow d="M202 90H247" />
          <Box x={250} y={50} w={180} h={80} t="Model proxy" s={["LiteLLM, keys", "stay here"]} tone="k" />
          <Arrow d="M432 70H477" /><Arrow d="M432 110H477" />
          <Box x={480} y={20} w={180} h={64} t="Best model" s={["VIXI_MODEL_BEST"]} />
          <Box x={480} y={98} w={180} h={64} t="Fast model" s={["VIXI_MODEL_FAST"]} />
        </Diagram>
        <Table label="Supported providers" head={["Provider", "Installer choice", "Best by default", "Fast by default"]} min={680} rows={[
          ["Anthropic", c("anthropic"), c("anthropic/claude-sonnet-5-5"), c("anthropic/claude-haiku-5-5")],
          ["OpenAI", c("openai"), c("openai/gpt-5"), c("openai/gpt-5-mini")],
          ["Google Gemini", c("gemini"), c("gemini/gemini-2.5-pro"), c("gemini/gemini-2.5-flash")],
          ["OpenRouter", c("openrouter"), c("openrouter/anthropic/claude-sonnet-4.5"), c("openrouter/anthropic/claude-haiku-4.5")],
          ["Anything else LiteLLM supports", <span key="o"><code>VIXI_MODEL_BEST</code> and <code>VIXI_MODEL_FAST</code></span>, "None: you must name one", "None: you must name one"],
        ]} />
        <p>Set <code>VIXI_MODEL_BEST</code> and <code>VIXI_MODEL_FAST</code> to LiteLLM model ids to use other models, and <code>VIXI_MODEL_API_BASE</code> for an OpenAI-compatible endpoint, such as a local model server. Pick models that support tool calls. Small local models often struggle with Vixi&apos;s tools.</p>
        <Note title="One key for both models"><p>The self-hosted stack has one provider key, <code>VIXI_MODEL_API_KEY</code>, so Best and Fast should come from the same provider. A Vixi on your own computer is different: it can use any of the many <Link href="/docs/integrations/providers">providers Hermes Agent supports</Link>, each with its own key.</p></Note>
      </Sec>

      <Sec page={P} id="add-key">
        <p>There are three places to add a provider:</p>
        <ol>
          <li><strong>The self-host installer</strong> asks for a provider and its key, and writes them to <code>.env</code>.</li>
          <li><strong>The desktop app</strong>, when you run Vixi on your computer, walks you through choosing a provider and pasting your key. You can also sign in with your Vixi account to use Vixi Cloud&apos;s models.</li>
          <li><strong>The command line</strong>: <code>hermes model</code> picks a provider and model, and <code>hermes setup</code> runs the whole setup again.</li>
        </ol>
        <p>On a self-hosted server, only the model proxy sees your provider key. Each user&apos;s Vixi gets its own virtual key for the proxy, never the provider key. On your own computer, keys are kept in the <code>.env</code> file in your Vixi folder, which holds secrets only.</p>
        <p>To change the key on a self-hosted server, edit <code>.env</code>:</p>
        <Code lang=".env" label="Copy example model setting">{"VIXI_MODEL_API_KEY=your-key\nVIXI_MODEL_BEST=   # optional\nVIXI_MODEL_FAST=   # optional"}</Code>
        <p>Then run <code>docker compose up -d</code>. See <Link href="/docs/self-host">Self-host</Link> for the whole stack, and <Link href="/docs/user-guide/configuring-models">Configuring models</Link> for a Vixi on your computer.</p>
      </Sec>

      <Sec page={P} id="embeddings">
        <p>Vixi&apos;s built-in <Link href="/docs/memory">memory</Link> doesn&apos;t need an embedding model: it keeps short notes in files and searches past chats by their words. Some optional memory providers use embeddings of their own. Two other kinds of model have their own settings:</p>
        <ul>
          <li><strong>Image generation</strong> uses an image service, FAL.ai by default, with its own key. It isn&apos;t part of the chat model.</li>
          <li><strong>Vision</strong>: images you send go to the chat model when it can see images. If it can&apos;t, Vixi uses a separate vision model to describe them.</li>
        </ul>
        <p>Speech, image generation and web search each have their own provider settings. On a Vixi on your computer, set them with <code>hermes tools</code>.</p>
      </Sec>

      <Sec page={P} id="coding-accounts">
        <p>For coding, Vixi can also run Claude Code or Codex with your own account. Those use your subscription with that company, not Vixi&apos;s models. See <Link href="/docs/coding">Coding</Link>.</p>
      </Sec>
    </DocPage>
  );
}
