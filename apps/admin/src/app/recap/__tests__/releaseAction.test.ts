import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidatePath(...a) }));
const currentUser = vi.fn();
vi.mock("@clerk/nextjs/server", () => ({ currentUser: () => currentUser() }));

const setRecapRelease = vi.fn();
vi.mock("@/lib/api", () => ({
  ApiError: class extends Error {},
  setRecapRelease: (...a: unknown[]) => setRecapRelease(...a),
}));

import { setRecapReleaseAction } from "../actions";

const form = (state: string, year = "2026") => {
  const f = new FormData();
  f.set("state", state);
  f.set("year", year);
  return f;
};

describe("setRecapReleaseAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.ADMIN_USER_IDS = "user_admin";
    currentUser.mockResolvedValue({ id: "user_admin" });
  });

  // The action is its own POST endpoint: the page's layout does not guard it.
  it.each([null, { id: "user_stranger" }])("writes nothing for %o", async (user) => {
    currentUser.mockResolvedValue(user);
    await expect(setRecapReleaseAction({ status: "idle" }, form("live"))).rejects.toThrow(
      "Not authorized",
    );
    expect(setRecapRelease).not.toHaveBeenCalled();
  });

  it("saves the choice for the year on screen", async () => {
    await expect(setRecapReleaseAction({ status: "idle" }, form("live"))).resolves.toEqual({
      status: "saved",
      state: "live",
    });
    expect(setRecapRelease).toHaveBeenCalledWith({ state: "live", year: 2026 });
    expect(revalidatePath).toHaveBeenCalledWith("/recap");
  });

  it("refuses a choice it does not know", async () => {
    const result = await setRecapReleaseAction({ status: "idle" }, form("on"));
    expect(result.status).toBe("error");
    expect(setRecapRelease).not.toHaveBeenCalled();
  });

  it("reports a failed save instead of claiming success", async () => {
    setRecapRelease.mockRejectedValue(new Error("down"));
    const result = await setRecapReleaseAction({ status: "idle" }, form("off"));
    expect(result).toEqual({ status: "error", message: "Could not save the choice." });
    expect(revalidatePath).toHaveBeenCalledWith("/recap");
  });
});
