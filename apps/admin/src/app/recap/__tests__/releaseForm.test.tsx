// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const save = vi.fn();
vi.mock("../actions", () => ({ setRecapReleaseAction: (...a: unknown[]) => save(...a) }));

import { ReleaseForm } from "../ReleaseForm";

const radio = (name: RegExp) => screen.getByRole("radio", { name }) as HTMLInputElement;
const button = () => screen.getByRole("button") as HTMLButtonElement;

describe("ReleaseForm", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  // A retry must send what the admin chose, not what was saved before.
  it("keeps the choice after a failed save", async () => {
    save.mockResolvedValue({ status: "error", message: "Could not save the choice." });
    render(<ReleaseForm release={{ state: "scheduled", year: 2026 }} />);
    fireEvent.click(radio(/Live now/));
    fireEvent.click(button());
    await screen.findByRole("alert");
    expect(radio(/Live now/).checked).toBe(true);
    expect(screen.queryByRole("status")).toBeNull();

    fireEvent.click(button());
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect((save.mock.calls[1][1] as FormData).get("state")).toBe("live");
  });

  it("says it saved, and stops saying so once the choice changes", async () => {
    save.mockResolvedValue({ status: "saved", state: "live" });
    render(<ReleaseForm release={{ state: "scheduled", year: 2026 }} />);
    fireEvent.click(radio(/Live now/));
    fireEvent.click(button());
    await screen.findByRole("status");
    fireEvent.click(radio(/Off/));
    expect(screen.queryByRole("status")).toBeNull();
  });
});
