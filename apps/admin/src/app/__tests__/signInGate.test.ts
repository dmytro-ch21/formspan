import { readdirSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const gate = vi.hoisted(() => ({ patterns: [] as string[] }));

vi.mock("@clerk/nextjs/server", () => ({
  clerkMiddleware: (handler: unknown) => handler,
  createRouteMatcher: (patterns: string[]) => {
    gate.patterns = patterns;
    return () => true;
  },
}));

const app = join(__dirname, "..");

/** Every page tree that checks the allowlist itself, so needs a signed-in visitor. */
const gated = readdirSync(app, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .filter((d) => {
    const layout = join(app, d.name, "layout.tsx");
    return existsSync(layout) && readFileSync(layout, "utf8").includes("isAllowedAdmin");
  })
  .map((d) => d.name);

describe("the sign-in gate", () => {
  it("covers every allowlisted section", async () => {
    await import("../../proxy");
    expect(gated).toContain("recap");
    for (const name of gated) expect(gate.patterns).toContain(`/${name}(.*)`);
  });

  it("makes a listed page require sign-in", async () => {
    const { default: middleware } = await import("../../proxy");
    const protect = vi.fn();
    const run = middleware as unknown as (auth: unknown, req: unknown) => Promise<void>;
    await run({ protect }, {});
    expect(protect).toHaveBeenCalled();
  });
});
