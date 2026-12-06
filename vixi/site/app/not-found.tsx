import { getTranslations } from "next-intl/server";
import { Mascot } from "@/components/brand/mascot";
import { PillLink } from "@/components/marketing/section";

export async function generateMetadata() {
  const t = await getTranslations("common.notFound");
  return { title: t("title"), robots: { index: false } };
}

export default async function NotFound() {
  const t = await getTranslations("common.notFound");
  return (
    <section className="section container-wide flex flex-col items-center text-center">
      <Mascot pose="peek" size={160} />
      <h1 className="display-2 mt-6">{t("title")}</h1>
      <p className="lead mt-4">{t("lead")}</p>
      <div className="mt-8 flex flex-wrap justify-center gap-3">
        <PillLink href="/" size="lg">{t("home")}</PillLink>
        <PillLink href="/docs" size="lg" variant="secondary">{t("docs")}</PillLink>
      </div>
    </section>
  );
}
