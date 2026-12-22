import { withPageI18n } from "../../ui/i18n/page";
import { Mascot } from "../../ui/brand/mascot";
import { Link } from "../../ui/link";
import { Chevron, PillLink } from "../marketing";

const LINKS = [
  { href: "/use-cases", title: "Use cases", line: "What you can do with Vixi" },
  { href: "/download", title: "Download", line: "Mac, Windows, Linux and Android" },
  { href: "/integrations", title: "Integrations", line: "Agents, code hosts and tools" },
  { href: "/docs/faq", title: "Common questions", line: "Short answers from the docs" },
];

function NotFoundPageBody() {
  return (
    <div className="container-text flex flex-col items-center pb-24 pt-16 text-center sm:pt-24 lg:pb-32">
      <Mascot pose="peek" size={180} alt="" priority className="h-auto w-[150px] sm:w-[180px]" />
      <p className="mt-6 text-[15px] font-semibold tabular-nums text-muted">404</p>
      <h1 className="display-1 mt-3">This page isn’t here.</h1>
      <p className="lead mt-5 max-w-[560px] text-balance">
        It may have moved, or the link may have a typo.
      </p>
      <div className="mt-8 flex flex-wrap justify-center gap-3">
        <PillLink href="/" size="lg">
          Go home
        </PillLink>
        <PillLink href="/docs/" variant="secondary" size="lg" chevron>
          Read the docs
        </PillLink>
      </div>
      <ul className="mt-16 grid w-full gap-3 text-start sm:grid-cols-2">
        {LINKS.map((link) => (
          <li key={link.href}>
            <Link
              href={link.href}
              className="group flex items-center justify-between gap-4 rounded-[22px] bg-mist px-6 py-5 transition-colors hover:bg-[color-mix(in_oklab,var(--mist)_92%,var(--ink))]"
            >
              <span>
                <span className="block text-[17px] font-semibold tracking-[-0.012em] text-ink">
                  {link.title}
                </span>
                <span className="mt-0.5 block text-[14.5px] text-muted">{link.line}</span>
              </span>
              <Chevron className="text-muted transition-transform group-hover:translate-x-0.5" />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

export const NotFoundPage = withPageI18n(NotFoundPageBody);
