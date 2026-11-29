import { Vixi } from "./vixi";
import "../auth.css";

/**
 * The mascot panel beside the sign-in form on wide screens only (website auth layout and the app shell). Presentational:
 * the caller passes the localized `brand.tagline` and `auth.layout.body`, so a server layout and a client shell can both use it.
 * Vixi greets once (wave), then idles: the one mascot of the sign-in view.
 */
export function AuthBrandPanel({ tagline, body }: { tagline: string; body: string }) {
  return (
    <aside aria-hidden className="au-panel">
      <div className="au-panel-card">
        <Vixi state="wave" size={220} priority />
        <p className="au-panel-tagline">{tagline.split(/(?<=[.。!?])\s*/).filter(Boolean).map((l) => <span key={l}>{l}</span>)}</p>
        <p className="au-panel-body">{body}</p>
      </div>
    </aside>
  );
}
