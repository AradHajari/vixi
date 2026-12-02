import "../auth.css";

/**
 * The brand line under the sign-in card (website auth layout and the app shell). Presentational: the caller passes the
 * localized `brand.tagline` and `auth.layout.body`, so a server layout and a client shell can both use it. Vixi itself
 * waves from the card (auth-form.tsx): one mascot per view.
 */
export function AuthBrandPanel({ tagline, body }: { tagline: string; body: string }) {
  return (
    <aside aria-hidden className="au-panel">
      <p className="au-panel-tagline">{tagline}</p>
      <p className="au-panel-body">{body}</p>
    </aside>
  );
}
