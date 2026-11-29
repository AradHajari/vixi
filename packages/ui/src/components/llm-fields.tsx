"use client";
/** One provider's key (or Ollama address) and optional model. The key is a password field and never leaves component state. */
import type { LlmDraft } from "../lib/llm-providers";
import { usesUrl } from "../lib/llm-providers";
import { useT } from "./i18n/provider";

export function LlmFields({ draft, onChange, error }: { draft: LlmDraft; onChange: (d: LlmDraft) => void; error: "needKey" | "needUrl" | null }) {
  const t = useT("app.selfHosted.setup");
  const url = usesUrl(draft.provider);
  return (
    <>
      <div className="au-field" key={draft.provider}>
        <label htmlFor="llm-secret" className="label">{t(url ? "baseUrl" : "apiKey")}</label>
        {url
          ? <input id="llm-secret" className="input" type="url" autoComplete="off" spellCheck={false} dir="ltr" placeholder="http://ollama:11434" value={draft.secret} onChange={(e) => onChange({ ...draft, secret: e.target.value })} aria-invalid={!!error} aria-describedby={error ? "llm-error" : undefined} />
          // "off" alone is ignored on password fields: the manager attributes keep an API key out of saved logins.
          : <input id="llm-secret" className="input" type="password" autoComplete="off" data-1p-ignore="true" data-lpignore="true" data-bwignore="true" spellCheck={false} dir="ltr" maxLength={500} value={draft.secret} onChange={(e) => onChange({ ...draft, secret: e.target.value })} aria-invalid={!!error} aria-describedby={error ? "llm-error" : undefined} />}
        {error && <p id="llm-error" role="alert" className="field-error">{t(`errors.${error}`)}</p>}
      </div>
      <div>
        <label htmlFor="llm-model" className="label">{t("model")}</label>
        <input id="llm-model" className="input" autoComplete="off" autoCapitalize="none" spellCheck={false} dir="ltr" maxLength={200} value={draft.model} onChange={(e) => onChange({ ...draft, model: e.target.value })} />
      </div>
    </>
  );
}
