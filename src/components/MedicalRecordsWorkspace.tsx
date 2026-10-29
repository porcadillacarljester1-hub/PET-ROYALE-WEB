import { useMemo, useRef, useState } from "react";
import { Loader2, Plus } from "lucide-react";
import { NotificationBell } from "@/components/NotificationBell";
import PatientChartDialog from "@/components/PatientChartDialog";

/* The Medical Records screen: header, patient list on the left, the chart of
   the chosen patient on the right. The Clients page passes in the patients it
   has already loaded (each with its owner), so this file makes no queries.
   Page background and theme come from AdminLayout. */

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--accent))] focus-visible:ring-offset-2 focus-visible:ring-offset-[hsl(var(--background))]";
const BTN_PAGE_P =
  `inline-flex h-11 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-[hsl(var(--primary))] px-5 text-[15px] font-bold text-[hsl(var(--primary-foreground))] shadow-[0_6px_14px_hsl(var(--primary)/.25)] transition hover:brightness-125 disabled:opacity-50 disabled:shadow-none ${FOCUS_RING}`;

const breedLabel = (p: any) => {
  const species = (p.species ?? "").trim();
  const breed = (p.breed ?? "").trim();
  if (!breed) return species;
  return /^cat$/i.test(species) && !/cat/i.test(breed) ? `${breed} cat` : breed;
};

export default function MedicalRecordsWorkspace({
  patients, loading, error, onRetry,
}: {
  patients: any[]; loading: boolean; error: boolean; onRetry: () => void;
}) {
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [newExamToken, setNewExamToken] = useState(0);
  /* The chart tells us when it holds unsaved work, so picking another patient
     can ask first instead of throwing it away. */
  const dirty = useRef(false);

  const sorted = useMemo(
    () => [...patients].sort((a, b) => (a.name || "").localeCompare(b.name || "")),
    [patients]
  );
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter((p) =>
      `${p.name ?? ""} ${p.species ?? ""} ${p.breed ?? ""} ${p.owner?.name ?? ""} ${p.owner?.phone ?? ""}`
        .toLowerCase().includes(q));
  }, [sorted, query]);

  const selected = sorted.find((p) => String(p.id) === selectedId) ?? list[0] ?? null;

  const choose = (id: string) => {
    if (selected && String(selected.id) === id) return;
    if (dirty.current && !window.confirm("You have unsaved changes. Switch patient without saving?")) return;
    dirty.current = false;
    setSelectedId(id);
  };

  return (
    <div className="text-[hsl(var(--foreground))]">
      <div className="mx-auto w-full max-w-[1440px] px-5 pb-12 pt-8 sm:px-8 lg:px-10">

        <header className="flex flex-wrap items-start justify-between gap-4 print:hidden">
          <div className="min-w-0">
            <h1 className="display-face text-[36px] font-extrabold leading-[1.15] text-[hsl(var(--primary))]">Medical Records</h1>
            <p className="mt-1.5 text-[15px] text-[hsl(var(--muted-foreground))]">Physical examination form for every patient</p>
          </div>
          <div className="flex items-center gap-3">
            <button type="button" disabled={!selected} onClick={() => setNewExamToken((n) => n + 1)} className={BTN_PAGE_P}>
              <Plus size={16} strokeWidth={2.6} aria-hidden="true" /> New examination
            </button>
            {/* Phones already show the bell in the layout's slim bar. */}
            <div className="hidden h-11 items-center lg:flex"><NotificationBell /></div>
          </div>
        </header>

        <div className="mt-6 flex flex-wrap items-start gap-6">

          <section className="min-w-0 max-w-[360px] flex-[1_1_300px] print:hidden" aria-label="Patients">
            <label className="flex h-11 items-center gap-2.5 rounded-xl border border-[hsl(var(--input))] bg-[hsl(var(--card))] px-3.5 focus-within:border-[hsl(var(--primary))] focus-within:ring-2 focus-within:ring-[hsl(var(--accent)/.4)]">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className="text-[hsl(var(--muted-foreground))]">
                <circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" />
              </svg>
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search pet or owner"
                aria-label="Search pet or owner"
                className="min-w-0 flex-1 border-0 bg-transparent text-[15px] text-[hsl(var(--primary))] !outline-none !ring-0 !shadow-none placeholder:text-[hsl(var(--muted-foreground))]"
              />
            </label>

            <div className="workspace-card mt-3 max-h-[calc(100dvh-220px)] overflow-y-auto rounded-2xl [scrollbar-color:hsl(var(--border))_transparent] [scrollbar-width:thin]">
              {loading ? (
                <p className="flex items-center gap-2 px-4 py-4 text-[14px] text-[hsl(var(--muted-foreground))]" role="status">
                  <Loader2 size={15} className="animate-spin" aria-hidden="true" /> Loading patients…
                </p>
              ) : error ? (
                <div className="px-4 py-4 text-[14px]" role="alert">
                  <p>Couldn&apos;t load patients.</p>
                  <button type="button" onClick={onRetry} className="mt-1 font-bold text-[hsl(var(--primary))] hover:underline">Try again</button>
                </div>
              ) : list.length === 0 ? (
                <p className="px-4 py-4 text-[14px] text-[hsl(var(--muted-foreground))]">
                  {query ? `No patients match “${query}”.` : "No registered patients yet."}
                </p>
              ) : (
                list.map((p, i) => {
                  const on = !!selected && String(p.id) === String(selected.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      aria-current={on ? "true" : undefined}
                      onClick={() => choose(String(p.id))}
                      className={`block w-full px-4 py-3.5 text-left transition ${
                        on
                          ? "border-2 border-[hsl(var(--primary))] bg-[hsl(var(--secondary)/.6)]"
                          : `${i > 0 ? "border-t border-[hsl(var(--border)/.7)]" : ""} hover:bg-[hsl(var(--muted))]`
                      } ${FOCUS_RING}`}
                    >
                      <b className="block text-[15px] text-[hsl(var(--primary))]">{p.name}</b>
                      <span className="block text-[13px] text-[hsl(var(--muted-foreground))]">
                        {[breedLabel(p), p.owner?.name].filter(Boolean).join(" · ")}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </section>

          <section className="min-w-0 flex-[3_1_560px]" aria-label="Chart">
            {selected ? (
              <PatientChartDialog
                key={selected.id}
                pet={selected}
                onClose={() => {}}
                embedded
                newExamToken={newExamToken}
                onDirtyChange={(d) => { dirty.current = d; }}
              />
            ) : !loading && !error ? (
              <p className="workspace-card rounded-2xl px-6 py-8 text-center text-[14.5px] text-[hsl(var(--muted-foreground))]">
                Select a patient to see their record.
              </p>
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );
}
