import { SectionHeading, Section, PillLink } from "@/components/marketing/section";

export default function Home() {
  return (
    <Section>
      <SectionHeading size={1} title="Vixi" lead="Placeholder">
        <PillLink href="/pricing">Pricing</PillLink>
      </SectionHeading>
    </Section>
  );
}
