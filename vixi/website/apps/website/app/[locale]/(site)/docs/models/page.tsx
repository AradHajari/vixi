import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { Code, DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("models");
const P = "models" as const;
const c = (s: string) => <code key={s}>{s}</code>;

export default function Models() {
  return (
    <DocPage page={P}>
      <p>Vixi doesn&apos;t make its own language model. It sends each step of your task to a model provider and acts on the answer. On Vixi Cloud, your plan decides which models you get. On your own server, you bring the key, and every chat uses the provider you choose.</p>

      <Sec page={P} id="choices">
        <p>Each chat has a model menu with three choices. They differ in how much the model thinks before it answers:</p>
        <Table label="Model choices in a chat" head={["Choice", "Thinking", "Good for"]} rows={[
          ["Default", "Medium", "Careful, balanced answers. A chat uses it until you pick something else."],
          ["Best", "Most", "Writing, code and hard questions"],
          ["Fast", "A little", "Quick answers, lookups and simple steps"],
        ]} />
        <p>Switching keeps the chat&apos;s history. The choice belongs to that chat only. Vixi never shows model names in the app, only these choices.</p>
      </Sec>

      <Sec page={P} id="helpers">
        <p>When Vixi splits a task between <Link href="/docs/delegation">helpers</Link>, it picks <strong>Best</strong> or <strong>Fast</strong> for each one: Best for hard analysis, writing, code and decisions, Fast for lookups, simple steps and repetitive work. The helper&apos;s card shows which one it uses.</p>
        <p>A chat set to Fast keeps all of its helpers on Fast, at every level, even if the agent asks for Best. That keeps a cheap chat cheap. To get Best helpers, switch the chat to Best or Default.</p>
        <p>Some small background jobs, such as naming helpers and reviewing memory and skills, always use the Fast model.</p>
      </Sec>

      <Sec page={P} id="cloud">
        <p>On Vixi Cloud, models are included in your plan. You don&apos;t need a key.</p>
        <Table label="Model choices by plan on Vixi Cloud" head={["Plan", "Choices you can pick"]} rows={[
          ["Free and Plus", "Fast and Default. Best shows as locked."],
          ["Pro", "Best, Default and Fast"],
        ]} />
        <p>Each plan has a daily usage allowance. When a chat reaches it, Vixi says so and stops. See <Link href="/pricing">Pricing</Link> for the current plans. The <Link href="/privacy">privacy policy</Link> says which providers process your requests on Vixi Cloud.</p>
      </Sec>

      <Sec page={P} id="self-hosted">
        <p>A self-hosted server needs at least one provider. Everyone on the server gets every choice, and there are no plan limits: you pay the provider directly.</p>
        <Diagram id="models-svg" title="How a self-hosted server reaches a model" h={180}
          desc="The workspace asks the model proxy for a model by its Vixi name. The proxy, LiteLLM, sends every chat name to the one chat provider the owner chose, and embeddings and images to a provider that supports them.">
          <Box x={20} y={50} w={180} h={80} t="Workspace" s={["Asks for a Vixi", "model name"]} tone="m" />
          <Arrow d="M202 90H247" />
          <Box x={250} y={50} w={180} h={80} t="Model proxy" s={["LiteLLM, keys", "stay here"]} tone="k" />
          <Arrow d="M432 70H477" /><Arrow d="M432 110H477" />
          <Box x={480} y={20} w={180} h={64} t="Chat provider" s={["Every chat choice"]} />
          <Box x={480} y={98} w={180} h={64} t="Embeddings, images" s={["If a provider has them"]} />
        </Diagram>
        <Table label="Supported providers" head={["Provider", "Setting", "Chat model if you name none", "Also gives"]} min={680} rows={[
          ["OpenAI", c("OPENAI_API_KEY"), c("gpt-5.6"), "Embeddings, images"],
          ["Anthropic", c("ANTHROPIC_API_KEY"), c("claude-opus-5-5"), "Chat only"],
          ["Google Gemini", c("GEMINI_API_KEY"), c("gemini-3.8-flash"), "Embeddings, images"],
          ["OpenRouter", c("OPENROUTER_API_KEY"), c("anthropic/claude-opus-5.5"), "Chat only"],
          ["Ollama", <span key="o"><code>OLLAMA_BASE_URL</code> and <code>OLLAMA_MODEL</code></span>, "None: you must name one", "Chat only"],
        ]} />
        <p>Name another chat model with <code>&lt;PROVIDER&gt;_MODEL</code> in <code>.env</code>, or in the owner&apos;s settings. For Ollama, pick a model you have downloaded that supports tool calls. Small local models often struggle with Vixi&apos;s tools.</p>
        <Note title="One chat provider at a time"><p>On a self-hosted server, Best, Default and Fast all go to the same chat model. With Gemini they still think at different levels. With other providers, the difference depends on what the provider supports. If you set up several providers, the one the owner saved last answers chats. Without a saved choice, the first configured one in the order above does.</p></Note>
      </Sec>

      <Sec page={P} id="add-key">
        <p>There are three places to add a provider:</p>
        <ol>
          <li><strong>The installer</strong> asks for one. You can skip it.</li>
          <li><strong>The setup page</strong>, where you create the owner account, has a <strong>Connect an AI model</strong> step.</li>
          <li><strong>Settings</strong>, as the owner. The <strong>AI models</strong> section shows each provider as Ready, Not set up, or Set in the server&apos;s configuration.</li>
        </ol>
        <p>A key you save in the app is encrypted with a key derived from <code>VAULT_MASTER_KEY</code>. It is never shown again or written to logs, and it is used instead of a key in <code>.env</code>. Control applies the saved state to the model proxy when you save, and again every time it starts. To change a provider&apos;s address, enter its key again, so a key is never sent to an address it wasn&apos;t saved for.</p>
        <p>To set a key in <code>.env</code> instead:</p>
        <Code lang=".env" label="Copy example model setting">{"GEMINI_API_KEY=your-key\nGEMINI_MODEL=   # optional"}</Code>
        <p>Then run <code>./vixi-ctl.sh up</code>. See the <Link href="/docs/configuration#models">configuration reference</Link> for every model setting.</p>
      </Sec>

      <Sec page={P} id="embeddings">
        <p>Vixi uses two extra kinds of model when one is available:</p>
        <ul>
          <li><strong>Embeddings</strong> let <Link href="/docs/memory#recall">memory search</Link> match by meaning, not only by words. Without them, memory search still matches words.</li>
          <li><strong>Image generation</strong> lets Vixi make pictures.</li>
        </ul>
        <p>On a self-hosted server, Vixi takes both from OpenAI or Gemini, if either is set up with the provider&apos;s standard address rather than a custom one. So an Anthropic, OpenRouter or Ollama server has neither unless you also add an OpenAI or Gemini key. The chat provider stays the one you chose.</p>
      </Sec>

      <Sec page={P} id="coding-accounts">
        <p>For coding, Vixi can also run Claude Code or Codex with your own account. Those use your subscription with that company, not Vixi&apos;s models. See <Link href="/docs/coding">Coding</Link>.</p>
      </Sec>
    </DocPage>
  );
}
