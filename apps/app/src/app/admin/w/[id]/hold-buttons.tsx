"use client";

import { Button, Input } from "@openpromoter/ui";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useAction } from "@/components/use-action";
import { hideProgramAction, suspendWorkspaceAction } from "./actions";

/** Hide or show one program's public pages. */
export function HideButton({ programId, hidden }: { programId: string; hidden: boolean }) {
  const { pending, run } = useAction();
  const router = useRouter();
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      loading={pending}
      onClick={() =>
        run(
          () => hideProgramAction(programId, !hidden),
          undefined,
          () => router.refresh(),
        )
      }
    >
      {hidden ? "Show public pages" : "Hide public pages"}
    </Button>
  );
}

/** Suspend with a note only you read, or resume. Asks once before it closes anyone's dashboard. */
export function SuspendControl({ workspaceId, suspended }: { workspaceId: string; suspended: boolean }) {
  const { pending, run } = useAction();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const go = (suspend: boolean) =>
    run(
      () => suspendWorkspaceAction(workspaceId, suspend, reason),
      undefined,
      () => {
        setOpen(false);
        router.refresh();
      },
    );
  if (suspended)
    return (
      <Button type="button" variant="secondary" loading={pending} onClick={() => go(false)}>
        Resume workspace
      </Button>
    );
  if (!open)
    return (
      <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
        Suspend workspace
      </Button>
    );
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        go(true);
      }}
    >
      <Input
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="Note for yourself (optional)"
        aria-label="Reason for suspending"
        maxLength={300}
        className="w-64"
      />
      <Button type="submit" loading={pending}>
        Confirm suspend
      </Button>
      <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
        Cancel
      </Button>
    </form>
  );
}
