import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("teams");
const P = "teams" as const;

export default function Teams() {
  return (
    <DocPage page={P}>
      <p>Vixi AI for Work brings Vixi to a company. Everyone keeps their own private Vixi, and the organization adds shared company knowledge, AI teammates that do recurring jobs, workflows, and admin controls with approvals and an audit log. On Vixi Cloud it is in early access through a pilot. See <Link href="/enterprise">Vixi AI for Work</Link> and <Link href="/pricing#work">pricing</Link>.</p>

      <Sec page={P} id="examples">
        <ul>
          <li>&ldquo;What&apos;s our refund policy?&rdquo;</li>
          <li>&ldquo;Who owns the pricing deck?&rdquo;</li>
          <li>&ldquo;Assign this vendor follow-up to Penny.&rdquo;</li>
          <li>&ldquo;Remember for the team that invoices need a PO number.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="organizations">
        <p>An organization has members with roles, groups, invites and verified email domains. Your personal Vixi, its memory and its connections stay private and separate from the organization&apos;s.</p>
      </Sec>

      <Sec page={P} id="company-knowledge">
        <p>Admins choose which folders, channels and projects from connected apps go into <strong>Spaces</strong>. A Space can be personal, team, company-wide or restricted. Vixi searches Spaces and answers with numbered citations, the owner and the last update of each source.</p>
        <Diagram id="two-key-svg" title="The two-key rule" h={190}
          desc="A document is used in an answer only if the person can open it in its app and its owner shared it to a Space the person is in.">
          <Box x={20} y={20} w={250} h={64} t="Can open it in its app" s={["Checked for the person"]} tone="k" />
          <Box x={20} y={106} w={250} h={64} t="Shared to a Space they are in" s={["Chosen by the owner"]} tone="k" />
          <Arrow d="M272 52H340V82H377" />
          <Arrow d="M272 138H340V108H377" />
          <Box x={380} y={60} w={280} h={70} t="Used in the answer" s={["Only when both are true"]} tone="m" />
        </Diagram>
        <ul>
          <li>Documents carry a label: public, internal, confidential or restricted.</li>
          <li>When you can&apos;t open a document, Vixi can say who owns it and offer to send an access request, without showing what is in it. Restricted Spaces stay hidden.</li>
          <li>When nothing matches, Vixi says what it searched and logs it as a knowledge gap.</li>
          <li>Teams can save shared memories, which are checked against each person&apos;s access.</li>
        </ul>
        <p>Each organization also has an MCP server with two tools, search and answer, so other AI tools can use the company&apos;s knowledge. It follows the same access rules, and every call is logged.</p>
      </Sec>

      <Sec page={P} id="teammates">
        <p>An AI teammate has a name, a job, an owner and a budget. It works on its own cloud computer, can have its own mailbox, takes tasks from people and other teammates, and reports to its owner. Trust grows in stages:</p>
        <Table label="Teammate stages" head={["Stage", "What it can do"]} rows={[
          ["Draft or Shadow", "Reads, and turns every other action into a proposal for its owner"],
          ["Supervised", "Acts, but riskier actions need approval"],
          ["Autonomous", "Works on its own within the organization's policy"],
          ["Paused or Retired", "Stopped"],
        ]} />
        <p>A teammate becomes eligible for the next stage after at least 10 decided proposals with an accept rate of 80% or more. An organization with the Team plan can have up to 3 teammates.</p>
      </Sec>

      <Sec page={P} id="workflows">
        <p>A workflow is a repeatable job, such as answering a security questionnaire. You can build one from a description or from a chat that went well, start from a starter kit, try it as a dry run, and replay past runs. Workflows can start on a schedule, from a webhook, from email, from Slack, or by hand. Each delivery starts at most one run, and a rate limit stops loops.</p>
      </Sec>

      <Sec page={P} id="governance">
        <ul>
          <li><strong>Policies:</strong> approval rules for the organization, a role, a group, a teammate or a workflow.</li>
          <li><strong>Approvals:</strong> organization-required approvals go to the named approvers. No chat mode skips them. An approval request expires after 24 hours by default.</li>
          <li><strong>Outside content:</strong> once a run reads content from outside the organization, such as a web page or an email from an outside sender, sending something out can need approval.</li>
          <li><strong>Kill switch:</strong> stops a teammate, a workflow, a connector or the whole organization within seconds.</li>
          <li><strong>More controls:</strong> data loss prevention settings, allowed and blocked websites for teammates, a retention period and legal hold.</li>
        </ul>
        <Note title="What isn't in the public release"><p>SAML single sign-on, SCIM provisioning, audit log exports and organization billing are Vixi Cloud business features. Their code isn&apos;t in the public repository, so a self-hosted server doesn&apos;t have them.</p></Note>
      </Sec>

      <Sec page={P} id="limits">
        <ul>
          <li>Features roll out during early access. The <Link href="/enterprise">Vixi AI for Work page</Link> marks what is still coming.</li>
          <li>Automatic checks for outside content and sensitive data reduce risk but can miss things.</li>
        </ul>
        <p>Related: <Link href="/docs/connections">Approvals and secrets</Link>, <Link href="/docs/security">Security model</Link>, <Link href="/docs/integrations">Connected apps</Link>.</p>
      </Sec>
    </DocPage>
  );
}
