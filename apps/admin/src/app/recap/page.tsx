import { getRecapRelease } from "@/lib/api";
import { AdminMasthead } from "../AdminMasthead";
import { ReleaseForm } from "./ReleaseForm";

/** The year recap's switch (N601). */
export const dynamic = "force-dynamic";

export default async function RecapPage() {
  const release = await getRecapRelease();

  return (
    <div className="min-h-screen w-full">
      <AdminMasthead title="Year recap" section="recap" />
      <main className="px-10 py-8">
        <ReleaseForm release={release} />
      </main>
    </div>
  );
}
