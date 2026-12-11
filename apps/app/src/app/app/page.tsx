import { workspace } from "@openpromoter/db";
import { and, inArray, isNull } from "drizzle-orm";
import { redirect } from "next/navigation";
import { requireUser, userPrograms } from "@/server/context";
import { db } from "@/server/db";

export default async function AppIndex() {
  const u = await requireUser();
  const programs = await userPrograms(u.id);
  if (programs.length === 0) redirect("/onboarding");
  // someone in a suspended workspace and another one lands in the open one
  const open = await db()
    .select({ id: workspace.id })
    .from(workspace)
    .where(
      and(
        inArray(workspace.id, [...new Set(programs.map((p) => p.workspaceId))]),
        isNull(workspace.suspendedAt),
      ),
    );
  const first = programs.find((p) => open.some((w) => w.id === p.workspaceId)) ?? programs[0]!;
  redirect(`/app/${first.id}`);
}
