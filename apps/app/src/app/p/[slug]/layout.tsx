import { member, program } from "@openpromoter/db";
import { and, eq } from "drizzle-orm";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { PATH_HEADER } from "@/lib/client-ip";
import { currentUser } from "@/server/context";
import { db } from "@/server/db";
import { siteVerified } from "@/server/site-verify";
import { BrandScope } from "./brand";

/**
 * Who may see this program's pages: everyone once its website is proven; a teammate previewing it before
 * then; and, when the admin hid the program, its partners in their portal (the portal asks them to sign in
 * and shows only their own earnings). Null means not found.
 */
async function canSee(p: typeof program.$inferSelect): Promise<"public" | "team" | "partner" | null> {
  if (siteVerified(p)) return "public";
  const u = await currentUser().catch(() => null);
  if (u) {
    const [m] = await db()
      .select({ id: member.userId })
      .from(member)
      .where(and(eq(member.workspaceId, p.workspaceId), eq(member.userId, u.id)));
    if (m) return "team";
  }
  const path = (await headers()).get(PATH_HEADER) ?? "";
  if (p.hiddenAt && /(^|\/)portal(\/|$)/.test(path)) return "partner";
  return null;
}

/** The program's own logo as the tab icon, and a link preview with its name: these links get shared in DMs. */
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const [p] = await db()
    .select({
      id: program.id,
      workspaceId: program.workspaceId,
      websiteUrl: program.websiteUrl,
      siteVerifiedHost: program.siteVerifiedHost,
      name: program.name,
      brand: program.brand,
    })
    .from(program)
    .where(eq(program.slug, slug));
  // an unverified page is hidden, so its link preview says nothing either
  if (!p || !siteVerified(p)) return {};
  const logo = p.brand.logoUrl && /^https?:\/\//i.test(p.brand.logoUrl) ? p.brand.logoUrl : null;
  const title = `${p.name} partner program`;
  return {
    ...(logo ? { icons: { icon: logo, apple: logo } } : {}),
    openGraph: {
      type: "website",
      siteName: p.name,
      title,
      description: p.brand.description,
      ...(logo ? { images: [{ url: logo, alt: `${p.name} logo` }] } : {}),
    },
    twitter: { card: "summary", title, description: p.brand.description },
  };
}

export default async function ProgramPublicLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const [p] = await db().select().from(program).where(eq(program.slug, slug));
  // on Cloud a program's pages stay private until its owner proves the website is theirs
  const who = p ? await canSee(p) : null;
  if (!p || !who) notFound();
  return (
    <BrandScope color={p.brand.color} className="min-h-dvh bg-canvas">
      {who !== "team" ? null : p.hiddenAt ? (
        <p className="border-b border-border bg-warning-soft px-4 py-2.5 text-center text-[13px] text-warning">
          Only your team and your partners can see these pages for now. Write to partners@authoraffiliate.com and
          we will help.
        </p>
      ) : (
        <p className="border-b border-border bg-warning-soft px-4 py-2.5 text-center text-[13px] text-warning">
          Only your team can see this page. It goes public once you verify your website in Settings &gt;
          Portal &amp; domain.
        </p>
      )}
      {children}
    </BrandScope>
  );
}
