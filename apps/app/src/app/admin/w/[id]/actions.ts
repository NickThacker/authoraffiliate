"use server";

import { program, workspace } from "@openpromoter/db";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { siteHost } from "@/lib/site";
import { requireAdmin } from "@/server/admin";
import { audit } from "@/server/audit";
import { safe } from "@/server/context";
import { db } from "@/server/db";

/**
 * Marks a program's website as proven without the DNS or meta tag check, for a founder you have
 * confirmed another way (an email from their domain, a call). Admins only, written to the audit log.
 */
export async function verifySiteAction(programId: string) {
  return safe(async () => {
    const admin = await requireAdmin();
    const [p] = await db().select().from(program).where(eq(program.id, programId));
    if (!p) throw new Error("Program not found");
    const host = siteHost(p.websiteUrl);
    if (!host) throw new Error("This program's website is not a valid domain");
    await db().update(program).set({ siteVerifiedHost: host }).where(eq(program.id, programId));
    await audit(
      p.workspaceId,
      { type: "user", id: admin.id },
      "program.site_verified_by_admin",
      {
        type: "program",
        id: programId,
      },
      { host },
    );
    revalidatePath(`/admin/w/${p.workspaceId}`);
    return true;
  }, "Website marked as verified");
}

/** Hides a program's public pages and marketplace listing (or shows them again). The founder keeps the dashboard. */
export async function hideProgramAction(programId: string, hide: boolean) {
  return safe(async () => {
    const admin = await requireAdmin();
    const [p] = await db().select().from(program).where(eq(program.id, programId));
    if (!p) throw new Error("Program not found");
    await db()
      .update(program)
      .set({ hiddenAt: hide ? new Date() : null })
      .where(eq(program.id, programId));
    await audit(
      p.workspaceId,
      { type: "user", id: admin.id },
      hide ? "program.hidden_by_admin" : "program.shown_by_admin",
      { type: "program", id: programId },
    );
    revalidatePath(`/admin/w/${p.workspaceId}`);
    return true;
  }, "Done");
}

/**
 * Puts a workspace on hold: its people lose the dashboard and its API keys (MCP included) stop, and every
 * program goes private. Clicks, sales and payouts already in motion keep being recorded. Resuming reopens
 * the programs too, so hide one again by hand if it was hidden on its own before.
 */
export async function suspendWorkspaceAction(workspaceId: string, suspend: boolean, reason = "") {
  return safe(
    async () => {
      const admin = await requireAdmin();
      const note = z.string().trim().max(300).parse(reason);
      const [ws] = await db()
        .select({ id: workspace.id })
        .from(workspace)
        .where(eq(workspace.id, workspaceId));
      if (!ws) throw new Error("Workspace not found");
      await db()
        .update(workspace)
        .set({ suspendedAt: suspend ? new Date() : null, suspendedReason: suspend ? note || null : null })
        .where(eq(workspace.id, workspaceId));
      await db()
        .update(program)
        .set({ hiddenAt: suspend ? new Date() : null })
        .where(eq(program.workspaceId, workspaceId));
      await audit(
        workspaceId,
        { type: "user", id: admin.id },
        suspend ? "workspace.suspended_by_admin" : "workspace.resumed_by_admin",
        // the note stays on the workspace row: the founder can read and export this log
        { type: "workspace", id: workspaceId },
      );
      revalidatePath(`/admin/w/${workspaceId}`);
      return true;
    },
    suspend ? "Workspace suspended" : "Workspace resumed",
  );
}
