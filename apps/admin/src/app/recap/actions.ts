"use server";

import { revalidatePath } from "next/cache";

import { assertAdmin } from "@/lib/admin";
import { ApiError, setRecapRelease, type RecapReleaseState } from "@/lib/api";

export type ReleaseResult =
  | { status: "idle" }
  | { status: "saved"; state: RecapReleaseState }
  | { status: "error"; message: string };

const STATES: readonly RecapReleaseState[] = ["off", "scheduled", "live"];

/**
 * `assertAdmin` first: a server action is a POST endpoint of its own, whatever
 * layout the page sits under. The API checks the allowlist again.
 */
export async function setRecapReleaseAction(
  _prev: ReleaseResult,
  form: FormData,
): Promise<ReleaseResult> {
  await assertAdmin();
  const state = STATES.find((s) => s === form.get("state"));
  const year = Number(form.get("year"));
  if (!state || !Number.isInteger(year)) {
    return { status: "error", message: "Choose one of the three options." };
  }
  try {
    await setRecapRelease({ state, year });
  } catch (err) {
    // Part of a change may have landed, so show what the server holds now.
    revalidatePath("/recap");
    return {
      status: "error",
      message: err instanceof ApiError && err.detail ? err.detail : "Could not save the choice.",
    };
  }
  revalidatePath("/recap");
  return { status: "saved", state };
}
