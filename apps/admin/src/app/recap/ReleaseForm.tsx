"use client";

import { startTransition, useActionState, useState } from "react";

import type { RecapRelease, RecapReleaseState } from "@/lib/api";
import { setRecapReleaseAction, type ReleaseResult } from "./actions";

/** What each choice does to athletes, in the words shown beside it. */
function options(year: number): { state: RecapReleaseState; title: string; detail: string }[] {
  return [
    {
      state: "off",
      title: "Off",
      detail: "Nobody sees a recap, including past years.",
    },
    {
      state: "scheduled",
      title: "Opens on 1 January",
      detail: `The ${year} recap appears on phones once ${year} has ended.`,
    },
    {
      state: "live",
      title: "Live now",
      detail: `The ${year} recap appears today, with the year's training so far.`,
    },
  ];
}

export function ReleaseForm({ release }: { release: RecapRelease }) {
  const [result, formAction, pending] = useActionState<ReleaseResult, FormData>(
    setRecapReleaseAction,
    { status: "idle" },
  );
  const [chosen, setChosen] = useState<RecapReleaseState>(release.state);

  return (
    // Not `action={formAction}`: React resets such a form after every action,
    // failed ones included, which put the old choice back under the radios.
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startTransition(() => formAction(data));
      }}
      className="flex max-w-xl flex-col gap-4"
    >
      <input type="hidden" name="year" value={release.year} />
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-3 font-semibold">{release.year} year recap</legend>
        {options(release.year).map((o) => (
          <label
            key={o.state}
            className="flex cursor-pointer items-start gap-3 rounded-[10px] border border-border bg-card px-4 py-3"
          >
            <input
              type="radio"
              name="state"
              value={o.state}
              checked={chosen === o.state}
              onChange={() => setChosen(o.state)}
              className="mt-1"
            />
            <span className="flex flex-col">
              <span className="font-semibold">
                {o.title}
                {release.state === o.state ? (
                  <span className="ml-2 text-[13px] font-normal text-text-secondary">current</span>
                ) : null}
              </span>
              <span className="text-[13px] text-text-secondary">{o.detail}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={pending || chosen === release.state}
          className="pressable rounded-[10px] bg-accent-dark px-4 py-2 font-semibold text-page disabled:opacity-60"
        >
          {pending ? "Saving…" : "Save"}
        </button>
        {result.status === "saved" && result.state === chosen && !pending ? (
          <span role="status" className="text-[13px] text-text-secondary">
            Saved. Phones pick it up within an hour.
          </span>
        ) : null}
      </div>

      {result.status === "error" ? (
        <p role="alert" className="text-[13px] text-danger-text">
          {result.message}
        </p>
      ) : null}
    </form>
  );
}
