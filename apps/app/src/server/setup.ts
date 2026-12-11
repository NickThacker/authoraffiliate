import {
  billingPrice,
  commission,
  member,
  partner,
  partnerGroup,
  payout,
  program,
  prospect,
  referral,
  user,
  workspace,
} from "@openpromoter/db";
import { and, asc, eq, isNotNull } from "drizzle-orm";
import { createCode, createId, slugify } from "@/lib/id";
import { programSite, siteHost } from "@/lib/site";
import { RESERVED_SUBDOMAINS } from "@/lib/subdomain";
import { fetchSite } from "./ai/brand";
import { designProgram, type ProgramDesign } from "./ai/designer";
import { type Actor, audit } from "./audit";
import { db } from "./db";
import { enqueue } from "./jobs";
import { verifiedInWorkspace } from "./site-verify";

async function uniqueSlug(table: typeof program | typeof workspace, base: string) {
  let slug = slugify(base).slice(0, 48).replace(/-+$/, "") || "program";
  for (let i = 0; i < 6; i++) {
    const [taken] = await db().select({ id: table.id }).from(table).where(eq(table.slug, slug));
    // a program's slug is also its free subdomain, so our own host names stay free
    if (!taken && !(table === program && RESERVED_SUBDOMAINS.has(slug))) return slug;
    slug = `${slugify(base).slice(0, 30)}-${createCode(4)}`;
  }
  return `${slug}-${createCode(6)}`;
}

/**
 * A workspace is one business with one Stripe account: its programs share that connection and its customers.
 * A product billed through a different Stripe account gets its own workspace under the same login.
 */
export async function createWorkspace(userId: string, name: string) {
  const id = createId("ws");
  await db()
    .insert(workspace)
    .values({ id, name, slug: await uniqueSlug(workspace, name) });
  await db().insert(member).values({ workspaceId: id, userId, role: "owner" });
  return id;
}

/**
 * Moves a program into a new workspace of its own so it can connect its own Stripe account. Only before it has
 * partners or money history: those records belong to the Stripe account that produced them. Everyone in the old
 * workspace keeps their role. Recruiter suggestions drawn from the old workspace's customers are dropped.
 */
export async function moveProgramToOwnWorkspace(prog: typeof program.$inferSelect, actor: Actor) {
  const siblings = await db()
    .select({ id: program.id })
    .from(program)
    .where(eq(program.workspaceId, prog.workspaceId));
  if (siblings.length < 2) throw new Error("This program already has a workspace to itself");
  for (const t of [partner, referral, commission, payout]) {
    const [hit] = await db().select({ id: t.id }).from(t).where(eq(t.programId, prog.id)).limit(1);
    if (hit)
      throw new Error(
        "This program already has partners or sales, so it stays where it is. Its history belongs to the current Stripe account.",
      );
  }
  const members = await db().select().from(member).where(eq(member.workspaceId, prog.workspaceId));
  const wsId = createId("ws");
  const slug = await uniqueSlug(workspace, prog.name);
  await db().transaction(async (tx) => {
    await tx.insert(workspace).values({ id: wsId, name: prog.name, slug });
    await tx
      .insert(member)
      .values(members.map((m) => ({ workspaceId: wsId, userId: m.userId, role: m.role })));
    await tx.update(program).set({ workspaceId: wsId }).where(eq(program.id, prog.id));
    await tx.delete(prospect).where(and(eq(prospect.programId, prog.id), eq(prospect.source, "customer")));
  });
  const detail = { program: prog.name, from: prog.workspaceId, to: wsId };
  await audit(prog.workspaceId, actor, "program.move_workspace", { type: "program", id: prog.id }, detail);
  await audit(wsId, actor, "program.move_workspace", { type: "program", id: prog.id }, detail);
  return wsId;
}

/** WORKSPACE_CREATORS, lower-cased; empty means anyone who signs up may create a workspace. */
export const workspaceCreators = () =>
  (process.env.WORKSPACE_CREATORS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

/**
 * Whether this account may start a new workspace on this server. A listed address counts only once a
 * password reset proved it: sign-up doesn't verify email, and anyone can ask for a verification link to be
 * sent to an address they registered first, so emailVerified alone doesn't prove the owner.
 */
export function canCreateWorkspace(email: string, addressProven: boolean): boolean {
  const allowed = workspaceCreators();
  return allowed.length === 0 || (addressProven && allowed.includes(email.trim().toLowerCase()));
}

/** Step 1: one URL in, a branded workspace + program out. */
export async function createProgramFromUrl(
  userId: string,
  websiteUrl: string,
  opts: { workspaceId?: string; name?: string } = {},
) {
  if (!opts.workspaceId) {
    const [u] = await db()
      .select({ email: user.email, verified: user.addressProvenAt })
      .from(user)
      .where(eq(user.id, userId));
    if (!u || !canCreateWorkspace(u.email, !!u.verified))
      throw new Error(
        "This server only lets its owner create programs. Ask them to invite you to their team.",
      );
    // someone whose workspace was put on hold doesn't start a fresh one around it
    const [held] = await db()
      .select({ id: workspace.id })
      .from(member)
      .innerJoin(workspace, eq(workspace.id, member.workspaceId))
      .where(and(eq(member.userId, userId), eq(member.role, "owner"), isNotNull(workspace.suspendedAt)))
      .limit(1);
    if (held) throw new Error("Your workspace is on hold. Write to partners@authoraffiliate.com");
  }
  const site = await fetchSite(programSite(websiteUrl));
  // checked again after redirects: a site that forwards to a big brand is that brand
  const url = programSite(site.url);
  const host = siteHost(url);
  const name = opts.name?.trim() || site.name;
  const wsId = opts.workspaceId ?? (await createWorkspace(userId, name));
  const [p] = await db()
    .insert(program)
    .values({
      id: createId("prg"),
      workspaceId: wsId,
      name,
      slug: await uniqueSlug(program, name),
      websiteUrl: url,
      // a second program for a site this workspace already proved needs no new proof
      siteVerifiedHost: (await verifiedInWorkspace(wsId, host)) ? host : null,
      brand: {
        color: site.color,
        logoUrl: site.logoUrl,
        headline: `Earn by recommending ${name}`,
        description: site.description ?? site.headline ?? undefined,
      },
      autoApprove: {
        enabled: true,
        maxRiskScore: 40,
        requireWebsite: false,
        blockedCountries: [],
        allowedEmailDomains: [],
      },
      doubleSided: { enabled: false, percentOff: 0, durationMonths: 0 },
      terms: defaultTerms(name),
    })
    .returning();
  await db()
    .insert(partnerGroup)
    .values({ id: createId("grp"), programId: p!.id, name: "Partner", rank: 0, isDefault: true });
  await audit(
    wsId,
    { type: "user", id: userId },
    "program.create",
    { type: "program", id: p!.id },
    { websiteUrl: url },
  );
  await enqueue("content.generate", { programId: p!.id });
  return p!;
}

export function defaultTerms(name: string) {
  return `1. You earn commission on customers who buy ${name} through your link or code, as described on the program page.
2. Commissions are pending during the refund window and are reversed if the customer is refunded or charges back.
3. No self-referrals, no bidding on our brand name in paid search, no spam and no misleading claims.
4. We pay approved commissions once you reach the minimum payout. You are responsible for your own taxes.
5. We may change or end the program with 30 days' notice. Commissions that are earned and approved are always paid.`;
}

export async function proposeDesign(
  programId: string,
): Promise<ProgramDesign & { source: "ai" | "heuristic" }> {
  const [p] = await db().select().from(program).where(eq(program.id, programId));
  if (!p) throw new Error("Program not found");
  const prices = await db()
    .select()
    .from(billingPrice)
    .where(and(eq(billingPrice.workspaceId, p.workspaceId), eq(billingPrice.active, true)))
    .orderBy(asc(billingPrice.unitAmount))
    .limit(30);
  return designProgram({
    workspaceId: p.workspaceId,
    programName: p.name,
    description: p.brand.description,
    prices: prices.map((x) => ({
      productName: x.productName,
      unitAmount: x.unitAmount,
      currency: x.currency,
      interval: x.interval,
    })),
  });
}

/** One click: apply the AI design (program terms + tiers). */
export async function applyDesign(programId: string, d: ProgramDesign, actor: Actor) {
  const [p] = await db()
    .update(program)
    .set({
      commissionType: d.commissionType,
      commissionValue: d.commissionValue,
      commissionDuration: d.commissionDuration,
      commissionMonths: d.commissionMonths,
      cookieDays: d.cookieDays,
      holdDays: d.holdDays,
      minPayout: d.minPayout,
      doubleSided: { ...d.doubleSided },
      designRationale: d.rationale,
    })
    .where(eq(program.id, programId))
    .returning();
  if (!p) throw new Error("Program not found");
  const groups = await db().select().from(partnerGroup).where(eq(partnerGroup.programId, programId));
  for (const [rank, t] of d.tiers.entries()) {
    const existing = groups.find((g) => g.rank === rank);
    const values = {
      name: t.name,
      rank,
      commissionType: "percent" as const,
      commissionValue: d.commissionValue + t.bonusBps,
      promoteAtRevenue: t.promoteAtRevenue,
      isDefault: rank === 0,
    };
    if (existing) await db().update(partnerGroup).set(values).where(eq(partnerGroup.id, existing.id));
    else
      await db()
        .insert(partnerGroup)
        .values({ id: createId("grp"), programId, ...values });
  }
  await audit(
    p.workspaceId,
    actor,
    "program.design_applied",
    { type: "program", id: programId },
    { commissionValue: d.commissionValue, duration: d.commissionDuration },
  );
  return p;
}
