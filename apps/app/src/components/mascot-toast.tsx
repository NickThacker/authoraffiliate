"use client";

import type { BeaconPose } from "@openpromoter/ui";
import { toast } from "sonner";

/**
 * A success toast for the few friendly moments (payouts sent, invites, setup steps). Author Affiliate
 * dropped the inherited Beacon mascot, so this is a plain success toast; `pose` is kept so call sites
 * match upstream.
 */
export const mascotToast = (message: string, _pose: BeaconPose) => toast.success(message);
