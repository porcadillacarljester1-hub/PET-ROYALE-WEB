import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { X, ArrowLeft, Loader2, Plus, Upload, FileText, ChevronDown } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useAdminStore } from "@/store/adminStore";

/* ───────────────────────── Setup ─────────────────────────
   Table: public.medical_records, one row per pet. Examinations are kept in
   the `examinations` jsonb column. Run medical_records_examinations.sql once.
   Images use the private bucket created by medical_records_images.sql.
   The "Come back on" date needs medical_records_follow_up.sql.
   No database change is needed for this design: each column of the form may
   now also carry `svc` (the booked service) and `by` (who attended), which are
   simply extra keys inside the same jsonb.                                  */
const IMAGE_BUCKET = "medical-images";
const MAX_IMAGE_MB = 15;
const FILE_TYPES = [
  "image/jpeg", "image/png", "application/pdf", "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
];
const isImageName = (name: string) => /\.(jpe?g|png)$/i.test(name);
const fileExt = (file: File) => {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return /^[a-z0-9]{1,6}$/.test(ext) ? ext : "bin";
};
const IMAGE_KINDS = ["X-ray", "Ultrasound", "Urinalysis", "Lab result", "Photo", "Other"];
const CONDITIONS = ["Excellent", "Good", "Fair", "Poor", "Critical"];

/* A field that is not part of the booked service is stored as this text.
   A field that is part of it but left blank stays empty and is shown as
   "Not recorded". */
const NA = "Not applicable";

/* Which fields each booked service uses. A service that is not listed here
   shows every field. Only Grooming is filled in, as in the design. The clinic
   still has to confirm the lists for the other services. */
type Scope = { exam: string[]; lab: boolean; mon: boolean; vax: boolean };
const SERVICE_SCOPE: Record<string, Scope> = {
  grooming: {
    exam: ["history", "weight", "behavior", "condition", "integument", "ears", "comments"],
    lab: false, mon: false, vax: false,
  },
};
const scopeFor = (svc?: string): Scope | null => SERVICE_SCOPE[(svc ?? "").trim().toLowerCase()] ?? null;
const SERVICE_SUGGESTIONS = ["Grooming", "Vaccination", "Deworming", "General check-up", "Confinement & Emergency Care"];

/* Character limits. Free-text clinical fields take 5,000; short notes 500;
   short entries 200. Dates and numbers are not free text. */
const LONG = 5000;
const MID = 500;
const SHORT = 200;

/* ── Look: same theme as AdminLayout (colour tokens, Fraunces headings) ── */
const SERIF = {
  fontFamily: "'Fraunces', Georgia, serif",
  letterSpacing: "-.03em",
} as const;
const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--accent))] focus-visible:ring-offset-2 focus-visible:ring-offset-[hsl(var(--background))]";
const GOLD_BAR =
  "before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:z-10 before:h-[6px] before:bg-gradient-to-r before:from-[hsl(var(--accent))] before:to-[hsl(var(--accent)/.3)] before:content-['']";
const CARD = "workspace-card rounded-2xl";
const BTN_NAVY =
  "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] shadow-[0_6px_14px_hsl(var(--primary)/.25)]";
const BTN_PAGE_P =
  `inline-flex h-11 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-5 text-[15px] font-bold transition hover:brightness-125 disabled:opacity-50 disabled:shadow-none ${BTN_NAVY} ${FOCUS_RING}`;
const BTN_PAGE =
  `inline-flex h-11 items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-[hsl(var(--primary))] bg-[hsl(var(--card))] px-5 text-[15px] font-bold text-[hsl(var(--primary))] transition hover:bg-[hsl(var(--muted))] disabled:opacity-40 ${FOCUS_RING}`;
const BTN_SM =
  `inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-[hsl(var(--primary))] bg-[hsl(var(--card))] px-3.5 text-[13.5px] font-bold text-[hsl(var(--primary))] transition hover:bg-[hsl(var(--muted))] disabled:opacity-40 ${FOCUS_RING}`;
const MODAL_BTN =
  "h-11 rounded-xl border border-[hsl(var(--primary))] bg-[hsl(var(--card))] px-6 text-[15px] font-bold text-[hsl(var(--primary))] transition hover:bg-[hsl(var(--muted))] disabled:opacity-40";
const MODAL_BTN_P =
  `inline-flex h-11 items-center justify-center gap-2 rounded-xl px-6 text-[15px] font-bold transition hover:brightness-125 disabled:opacity-50 disabled:shadow-none ${BTN_NAVY}`;
const FIELD =
  "h-12 w-full min-w-0 rounded-xl border border-[hsl(var(--input))] bg-[hsl(var(--card))] px-3.5 text-[15px] text-[hsl(var(--foreground))] transition placeholder:text-[hsl(var(--muted-foreground))] focus:border-[hsl(var(--primary))] focus:outline-none focus:ring-2 focus:ring-[hsl(var(--accent)/.3)]";
const TEXTAREA = `${FIELD} h-[88px] resize-none py-2.5 leading-snug`;
const BAD = "!border-[hsl(var(--destructive))] ring-2 ring-[hsl(var(--destructive)/.2)]";
const LBL = "mb-1 block text-[12px] font-bold uppercase tracking-[.06em] text-[hsl(var(--muted-foreground))]";
const SEC =
  "mt-7 border-b-2 border-[hsl(var(--primary)/.25)] pb-2 text-[12px] font-bold uppercase tracking-[.08em] text-[hsl(var(--primary))]";
const NOTE_BOX =
  "rounded-xl border border-[hsl(var(--teal)/.25)] bg-[hsl(var(--secondary)/.45)] px-4 py-3 text-[14.5px] leading-snug text-[hsl(var(--foreground))]";
const NA_ROW =
  "mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--muted))] px-4 py-3 text-[14.5px] text-[hsl(var(--muted-foreground))]";
const TH_HEAD =
  "border-b-2 border-[hsl(var(--accent))] px-4 py-3.5 text-left align-top text-[12px] font-bold uppercase tracking-[.06em] text-[hsl(var(--primary-foreground))]";

/* ── Form content, in the order of the clinic's paper form ── */
type Group = "exam" | "lab" | "mon";
type RowType = "text" | "num" | "select";
type Row = {
  key: string; label: string; field?: string; hint?: string; unit?: string; type: RowType; limit?: number;
  line?: boolean; min?: number; max?: number; step?: number; options?: string[]; placeholder?: string;
};

const EXAM_ROWS: Row[] = [
  { key: "history", label: "Clinical history", type: "text", limit: LONG },
  { key: "temp", label: "Rectal temperature", field: "Rectal temperature (°C)", unit: "°C", type: "num", min: 25, max: 45, step: 0.1 },
  { key: "weight", label: "Weight (kg)", type: "num", min: 0.1, max: 200, step: 0.01 },
  { key: "behavior", label: "Behavior", type: "text", limit: MID, line: true },
  { key: "condition", label: "General condition", type: "select", options: CONDITIONS },
  { key: "integument", label: "Integument", field: "Integument (parasites, wounds, laceration, hydration)", type: "text", limit: LONG, line: true },
  { key: "head", label: "Head / mouth / neck", type: "text", limit: LONG, line: true },
  { key: "eyes", label: "Eyes", type: "text", limit: LONG, line: true },
  { key: "ears", label: "Ears", type: "text", limit: LONG, line: true },
  { key: "nose", label: "Nose", type: "text", limit: LONG, line: true },
  { key: "cardio", label: "Cardiovascular (HR)", field: "Cardiovascular, HR (bpm)", unit: "bpm", type: "num", min: 0, max: 300, step: 1 },
  { key: "resp", label: "Respiratory (RR)", field: "Respiratory, RR (per min)", unit: "/ min", type: "num", min: 0, max: 200, step: 1 },
  { key: "nervous", label: "Nervous", type: "text", limit: LONG, line: true },
  { key: "musculo", label: "Musculo-skeletal", type: "text", limit: LONG, line: true },
  { key: "abdomen", label: "Abdomen / GIT", type: "text", limit: LONG, line: true },
  { key: "genito", label: "Genito-urinary", type: "text", limit: LONG, line: true },
  { key: "pln", label: "PLN", field: "PLN (peripheral lymph nodes)", type: "text", limit: MID, line: true },
  { key: "comments", label: "Additional comments", type: "text", limit: LONG },
  { key: "recLabs", label: "Recommended lab works", type: "text", limit: LONG, line: true },
];
const LAB_ROWS: Row[] = [
  { key: "cbc", label: "CBC results", type: "text", limit: LONG, line: true },
  { key: "chem", label: "Blood chemistry", type: "text", limit: LONG, line: true },
  { key: "kits", label: "Test kits", type: "text", limit: LONG, line: true },
  { key: "imaging", label: "X-ray / UTZ / UA", type: "text", limit: LONG, line: true },
  { key: "other", label: "Other lab works", type: "text", limit: LONG, line: true },
  { key: "procedure", label: "Recommended procedure", type: "text", limit: LONG, line: true },
  { key: "dx", label: "Tentative diagnosis", type: "text", limit: LONG, line: true },
];
const MON_ROWS: Row[] = [
  { key: "tw", label: "Temp & wgt", type: "text", limit: SHORT, placeholder: "38.5 °C / 4.2 kg" },
  { key: "dx", label: "Diagnosis", type: "text", limit: LONG, line: true },
  { key: "obs", label: "Observations", type: "text", limit: LONG },
  { key: "med", label: "Medications / procedure", type: "text", limit: LONG, line: true },
  { key: "dose", label: "Dosage & frequency", type: "text", limit: SHORT, placeholder: "10 mg/kg, twice daily, 7 days" },
  { key: "rem", label: "Remarks", type: "text", limit: LONG, line: true },
];
const VAX_FIELDS: { key: VaxKey; label: string }[] = [
  { key: "multivalent", label: "Multivalent vaccines" },
  { key: "rabies", label: "Anti-rabies vaccine" },
  { key: "deworm", label: "Deworming / tick / flea / mites" },
];
type VaxKey = "multivalent" | "rabies" | "deworm";

/* In the "New examination" dialog, Integument comes right after Ears and runs
   the full width, as in the design. The saved table keeps the paper-form order. */
const dialogOrder = (rows: Row[]): Row[] => {
  const ig = rows.find((r) => r.key === "integument");
  if (!ig) return rows;
  const rest = rows.filter((r) => r.key !== "integument");
  const at = rest.findIndex((r) => r.key === "ears");
  rest.splice(at < 0 ? rest.length : at + 1, 0, ig);
  return rest;
};

/* ── Data shapes ── */
type Col = { at: string; f: Record<string, string>; svc?: string; by?: string };
type Img = { id: string; name: string; kind: string; at: string; note: string; path?: string; file?: File; url?: string };
type Exam = {
  id: string;
  vax: Record<VaxKey, string>;
  exam: Col[];
  lab: Col[];
  mon: Col[];
  images: Img[];
};
type StoredImg = { id: string; name: string; kind: string; at: string; note: string; path: string };
type StoredExam = Omit<Exam, "images"> & { images: StoredImg[] };

const newId = () => (crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const isEmptyCol = (c: Col) => !c.at && !Object.values(c.f).some((v) => (v ?? "").trim());
const cleanCols = (cols: any): Col[] =>
  Array.isArray(cols)
    ? cols.map((c) => ({
        at: String(c?.at ?? ""), f: { ...(c?.f ?? {}) },
        ...(c?.svc ? { svc: String(c.svc) } : {}), ...(c?.by ? { by: String(c.by) } : {}),
      }))
    : [];
const blankExam = (): Exam => ({
  id: newId(),
  vax: { multivalent: "", rabies: "", deworm: "" },
  exam: [], lab: [], mon: [], images: [],
});

/* Read the saved examinations. Records from the earlier single-table layout
   are converted into one examination so nothing is lost. */
function fromStored(x: any, urls: Record<string, string>): Exam {
  return {
    id: x.id ?? newId(),
    vax: { multivalent: x.vax?.multivalent ?? "", rabies: x.vax?.rabies ?? "", deworm: x.vax?.deworm ?? "" },
    exam: cleanCols(x.exam),
    lab: cleanCols(x.lab),
    mon: cleanCols(x.mon),
    images: (x.images ?? []).map((i: StoredImg) => ({ ...i, url: urls[i.path] })),
  };
}
function fromLegacy(rec: any, urls: Record<string, string>): Exam[] {
  const hasOld = [rec.physical_exam, rec.lab, rec.monitoring].some((a) => Array.isArray(a) && a.length);
  if (!hasOld) return [];
  const pi = rec.patient_info ?? {};
  return [{
    id: newId(),
    vax: {
      multivalent: pi.multivalent_vaccines ?? "",
      rabies: pi.anti_rabies_vaccine ?? "",
      deworm: pi.deworming_tick_flea_mites ?? "",
    },
    exam: cleanCols(rec.physical_exam),
    lab: cleanCols(rec.lab),
    mon: cleanCols((rec.monitoring ?? []).map((m: any) => ({
      at: m.at ?? "",
      f: { tw: m.tw ?? "", dx: m.dx ?? "", obs: m.obs ?? "", med: m.med ?? "", dose: m.dose ?? "", rem: m.rem ?? "" },
    }))),
    images: (rec.images ?? []).map((i: any) => ({ ...i, url: urls[i.path] })),
  }];
}

/* ── Display helpers ── */
const fmtDate = (v?: string | null) => {
  if (!v) return null;
  const d = new Date(v.length === 10 ? v + "T00:00:00" : v);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
};
const fmtStamp = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
/* "Oct 24, 2026 · 1:30 PM" */
const stamp = (at: string) => {
  if (!at) return "No date";
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at;
  return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} · ${d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
};
const nowLocal = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};
const fmtPhone = (p?: string | null) => {
  if (!p) return "";
  const m = String(p).trim().match(/^\+63(\d{3})(\d{3})(\d{4})$/);
  return m ? `+63 ${m[1]} ${m[2]} ${m[3]}` : String(p);
};
/* "3" becomes "3 yrs". Anything that isn't a plain number (a date of birth, "6 months") is left as typed. */
const ageLabel = (v?: string) => {
  const t = (v ?? "").trim();
  return /^\d+(\.\d+)?$/.test(t) ? `${t} ${Number(t) === 1 ? "yr" : "yrs"}` : t;
};
const breedLabel = (p: Record<string, string>) => {
  const species = (p.species ?? "").trim();
  const breed = (p.breed ?? "").trim();
  if (!breed) return species;
  return /^cat$/i.test(species) && !/cat/i.test(breed) ? `${breed} cat` : breed;
};
const firstDate = (ex: Exam) => ex.exam.find((c) => c.at)?.at || ex.lab.find((c) => c.at)?.at || "";
const numBad = (r: Row, v: string) => {
  const t = v.trim();
  if (r.type !== "num" || !t || t === NA) return false;
  const n = Number(t);
  return !/^\d+(\.\d+)?$/.test(t) || n < (r.min ?? -Infinity) || n > (r.max ?? Infinity);
};
const nonEmpty = (f: Record<string, string>) => {
  const out: Record<string, string> = {};
  Object.entries(f).forEach(([k, v]) => { const t = (v ?? "").trim(); if (t && t !== NA) out[k] = t; });
  return out;
};
const deNA = (f?: Record<string, string>) =>
  Object.fromEntries(Object.entries(f ?? {}).map(([k, v]) => [k, v === NA ? "" : v]));

function checkFile(f: File): string | null {
  if (!FILE_TYPES.includes(f.type)) return `${f.name}: only JPG, PNG, PDF or Word files can be added.`;
  if (f.size > MAX_IMAGE_MB * 1024 * 1024) return `${f.name}: larger than ${MAX_IMAGE_MB} MB.`;
  return null;
}

/* Value in a table cell. */
function Val({ v, unit }: { v?: string; unit?: string }) {
  const t = (v ?? "").trim();
  if (!t) return <span className="italic text-[hsl(var(--muted-foreground))]">Not recorded</span>;
  if (t === NA) return <span className="italic text-[hsl(var(--muted-foreground))]">Not applicable</span>;
  return <span className="whitespace-pre-wrap break-words">{t}{unit ? ` ${unit}` : ""}</span>;
}

/* Counter under every long free-text field. Turns amber near the limit, red over. */
function Counter({ value, limit }: { value: string; limit: number }) {
  const n = value.length;
  const tone = n > limit ? "text-[hsl(var(--destructive))] font-bold" : n > limit * 0.9 ? "text-[hsl(40_70%_30%)] font-bold" : "text-[hsl(var(--muted-foreground))]";
  return <p className={`mt-1 text-right text-[11.5px] tabular-nums ${tone}`}>{n.toLocaleString()} / {limit.toLocaleString()}</p>;
}

/* One control for one row type. */
function Control({ row, value, onChange, label, bad }: {
  row: Row; value: string; onChange: (v: string) => void; label: string; bad?: boolean;
}) {
  const cls = bad ? BAD : "";
  if (row.type === "select") {
    return (
      <select value={value} aria-label={label} onChange={(e) => onChange(e.target.value)} className={`${FIELD} ${cls}`}>
        <option value="">Select</option>
        {row.options!.map((o) => <option key={o}>{o}</option>)}
      </select>
    );
  }
  if (row.type === "num") {
    return (
      <input type="number" inputMode="decimal" value={value} aria-label={label} min={row.min} max={row.max} step={row.step}
        onChange={(e) => onChange(e.target.value)} className={`${FIELD} ${cls}`} />
    );
  }
  if (!row.line && (row.limit ?? SHORT) >= MID) {
    return (
      <div>
        <textarea value={value} aria-label={label} maxLength={row.limit} onChange={(e) => onChange(e.target.value)}
          className={`${TEXTAREA} ${cls}`} />
        <Counter value={value} limit={row.limit!} />
      </div>
    );
  }
  return (
    <input type="text" value={value} aria-label={label} maxLength={row.limit} placeholder={row.placeholder}
      onChange={(e) => onChange(e.target.value)} className={`${FIELD} ${cls}`} />
  );
}

function Field({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="block min-w-0">
      <span className={LBL}>{label}</span>
      <input type="text" value={value} onChange={(e) => onChange(e.target.value)} className={FIELD} />
    </label>
  );
}

/* ── Read-only checklist table: items down the side, one column per visit ── */
type View = { col: Col; i: number };
function ReadGrid({ rows, cols, onEdit, onRemove, entryLabel }: {
  rows: Row[]; cols: View[]; onEdit: (i: number) => void; onRemove: (i: number) => void; entryLabel: string;
}) {
  return (
    <div className="w-full overflow-x-auto">
      <table className="w-full border-collapse" style={{ minWidth: 220 + 200 * cols.length }}>
        <thead className="bg-[hsl(var(--primary))]">
          <tr>
            <th scope="col" className={`${TH_HEAD} sticky left-0 z-[1] min-w-[200px] bg-[hsl(var(--primary))]`}>Checklist</th>
            {cols.map(({ col, i }) => (
              <th key={i} scope="col" className={`${TH_HEAD} min-w-[200px]`}>
                <span title={col.by ? `Attended by ${col.by}` : undefined}>{stamp(col.at)}</span>
                {col.svc && <span className="mt-0.5 block text-[12.5px] font-medium normal-case tracking-normal">{col.svc}</span>}
                <span className="mt-1.5 flex gap-3 text-[12.5px] font-bold normal-case tracking-normal print:hidden">
                  <button type="button" onClick={() => onEdit(i)} aria-label={`Edit ${entryLabel} ${stamp(col.at)}`} className="underline underline-offset-2">Edit</button>
                  <button type="button" onClick={() => onRemove(i)} aria-label={`Remove ${entryLabel} ${stamp(col.at)}`} className="underline underline-offset-2">Remove</button>
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <th scope="row" className="sticky left-0 z-[1] min-w-[200px] border-t border-[hsl(var(--card-border))] bg-[hsl(var(--muted))] px-4 py-3 text-left align-top text-[14.5px] font-bold text-[hsl(var(--primary))]">{r.label}</th>
              {cols.map(({ col, i }) => (
                <td key={i} className="min-w-[200px] border-t border-[hsl(var(--card-border))] px-4 py-3 align-top text-[14.5px] text-[hsl(var(--foreground))]">
                  <Val v={col.f[r.key]} unit={r.unit} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="px-6 py-8 text-center text-[14.5px] text-[hsl(var(--muted-foreground))]">{text}</p>;
}

/* ───────────── The "New examination" dialog ───────────── */
type Mode = { kind: "new" } | { kind: Group; index: number };
type Draft = {
  at: string; svc: string; by: string;
  exam: Record<string, string> | null; lab: Record<string, string> | null; mon: Record<string, string> | null;
  vax: Record<VaxKey, string> | null; imgs: Img[];
};

function VisitDialog({ mode, sheet, subtitle, defaultService, defaultBy, onClose, onSubmit }: {
  mode: Mode; sheet: Exam; subtitle: string; defaultService: string; defaultBy: string;
  onClose: () => void; onSubmit: (d: Draft) => Promise<boolean>;
}) {
  const isNew = mode.kind === "new";
  const base: Col | null = mode.kind === "new" ? null : sheet[mode.kind][mode.index] ?? null;
  const [at, setAt] = useState(base?.at || nowLocal());
  const [svc, setSvc] = useState(base?.svc ?? (isNew ? defaultService : ""));
  const [by, setBy] = useState(base?.by ?? defaultBy);
  const [exF, setExF] = useState<Record<string, string>>(mode.kind === "exam" ? deNA(base?.f) : {});
  const [labF, setLabF] = useState<Record<string, string>>(mode.kind === "lab" ? deNA(base?.f) : {});
  const [monF, setMonF] = useState<Record<string, string>>(mode.kind === "mon" ? deNA(base?.f) : {});
  const [vax, setVax] = useState<Record<VaxKey, string>>({ ...sheet.vax });
  const [rev, setRev] = useState({ exam: false, lab: mode.kind === "lab", mon: mode.kind === "mon", vax: false });
  const [files, setFiles] = useState<{ id: string; file: File; kind: string }[]>([]);
  const [errs, setErrs] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const scope = scopeFor(svc);
  const hasVal = (f: Record<string, string>, k: string) => !!(f[k] ?? "").trim() && f[k] !== NA;
  const examOn = (r: Row) => !scope || rev.exam || scope.exam.includes(r.key) || hasVal(exF, r.key);
  const labOn = !scope || scope.lab || rev.lab;
  const monOn = !scope || scope.mon || rev.mon;
  const vaxOn = !scope || scope.vax || rev.vax;
  const hiddenExam = EXAM_ROWS.filter((r) => !examOn(r));
  const showExam = isNew || mode.kind === "exam";
  const showLab = isNew || mode.kind === "lab";
  const showMon = isNew || mode.kind === "mon";

  const addPicked = (list: FileList | File[] | null) => {
    Array.from(list ?? []).forEach((f) => {
      const bad = checkFile(f);
      if (bad) { toast.error(bad); return; }
      setFiles((l) => [...l, { id: newId(), file: f, kind: isImageName(f.name) ? "X-ray" : "Lab result" }]);
    });
  };

  const validate = () => {
    const e = new Set<string>();
    if (!at) e.add("at");
    if (!by.trim() && showExam) e.add("by");
    if (showExam) EXAM_ROWS.forEach((r) => { if (examOn(r) && numBad(r, exF[r.key] ?? "")) e.add(`ex|${r.key}`); });
    return e;
  };

  const submit = async () => {
    const e = validate();
    setErrs(e);
    if (e.size) return;
    const draft: Draft = { at, svc: svc.trim(), by: by.trim(), exam: null, lab: null, mon: null, vax: null, imgs: [] };
    if (showExam) {
      const f: Record<string, string> = {};
      EXAM_ROWS.forEach((r) => {
        if (examOn(r)) { const v = (exF[r.key] ?? "").trim(); if (v) f[r.key] = v; } else f[r.key] = NA;
      });
      draft.exam = f;
    }
    if (showLab) {
      if (labOn) { const f = nonEmpty(labF); if (Object.keys(f).length || mode.kind === "lab") draft.lab = f; }
      else draft.lab = Object.fromEntries(LAB_ROWS.map((r) => [r.key, NA]));
    }
    if (showMon && monOn) {
      const f = nonEmpty(monF);
      if (Object.keys(f).length || mode.kind === "mon") draft.mon = f;
    }
    if (isNew && vaxOn) draft.vax = vax;
    if (isNew) {
      draft.imgs = files.map(({ id, file, kind }) => ({
        id, name: file.name, kind, at, note: "", file, url: URL.createObjectURL(file),
      }));
    }
    setBusy(true);
    const ok = await onSubmit(draft);
    setBusy(false);
    if (ok) onClose();
  };

  const title = isNew ? "New examination"
    : mode.kind === "exam" ? "Edit physical examination"
    : mode.kind === "lab" ? "Edit laboratory results" : "Edit monitoring entry";

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      {/* Opaque on purpose (not workspace-card): a dialog must not show the page through it. */}
      <DialogContent aria-describedby={undefined}
        className={`!flex max-h-[94vh] max-w-[576px] flex-col gap-0 overflow-hidden rounded-[28px] border border-[hsl(var(--card-border))] bg-[hsl(var(--card))] p-0 shadow-[0_24px_60px_-20px_hsl(220_45%_18%/.5)] [&>button]:hidden ${GOLD_BAR}`}>
        <div className="shrink-0 px-8 pb-1 pt-9">
          <DialogTitle style={SERIF} className="text-[26px] font-bold leading-8 text-[hsl(var(--primary))]">{title}</DialogTitle>
          <p className="mt-2 text-[14.5px] leading-snug text-[hsl(var(--muted-foreground))]">{subtitle}{svc.trim() ? ` · ${svc.trim()}` : ""}</p>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-8 pb-4 pt-4 [scrollbar-color:hsl(var(--border))_transparent] [scrollbar-width:thin]">
          {isNew && (
            <div className={NOTE_BOX}>
              {scope
                ? <>Booked service: <b>{svc.trim()}</b>. Fields that are not part of it are saved as <b>Not applicable</b>. </>
                : <>Fields left blank are shown as <b>Not recorded</b>. </>}
              Only the date and who attended are required.
            </div>
          )}

          <p className={`${SEC} !mt-5`}>Visit</p>
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="block min-w-0">
              <span className={LBL}>Date &amp; time (required)</span>
              <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} className={`${FIELD} ${errs.has("at") ? BAD : ""}`} />
            </label>
            {showExam && (
              <label className="block min-w-0">
                <span className={LBL}>Attended by (required)</span>
                <input type="text" value={by} maxLength={SHORT} onChange={(e) => setBy(e.target.value)} className={`${FIELD} ${errs.has("by") ? BAD : ""}`} />
              </label>
            )}
          </div>
          {showExam && (
            <label className="mt-4 block">
              <span className={LBL}>Booked service</span>
              <input type="text" list="visit-services" value={svc} maxLength={SHORT} placeholder="e.g. Grooming"
                onChange={(e) => setSvc(e.target.value)} className={FIELD} />
              <datalist id="visit-services">{SERVICE_SUGGESTIONS.map((s) => <option key={s} value={s} />)}</datalist>
            </label>
          )}

          {isNew && (vaxOn ? (
            <>
              <p className={SEC}>Vaccines and prevention</p>
              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                {VAX_FIELDS.map(({ key, label }) => (
                  <label key={key} className={`block min-w-0 ${key === "deworm" ? "sm:col-span-2" : ""}`}>
                    <span className={LBL}>{label}</span>
                    <input type="text" value={vax[key]} maxLength={SHORT} placeholder="Date given"
                      onChange={(e) => setVax((v) => ({ ...v, [key]: e.target.value }))} className={FIELD} />
                  </label>
                ))}
              </div>
            </>
          ) : (
            <div className={NA_ROW}>
              <span><b className="text-[hsl(var(--primary))]">Vaccines and prevention</b> · Not applicable for {svc.trim()}</span>
              <button type="button" onClick={() => setRev((r) => ({ ...r, vax: true }))} className={`${BTN_SM} ml-auto`}>Add anyway</button>
            </div>
          ))}

          {showExam && (
            <>
              <p className={SEC}>Physical examination</p>
              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                {dialogOrder(EXAM_ROWS.filter(examOn)).map((r) => (
                  <label key={r.key} className={`block min-w-0 ${r.key === "integument" || (!r.line && r.type === "text" && (r.limit ?? 0) >= MID) ? "sm:col-span-2" : ""}`}>
                    <span className={LBL}>{r.field ?? r.label}</span>
                    <Control row={r} value={exF[r.key] ?? ""} label={r.label} bad={errs.has(`ex|${r.key}`)}
                      onChange={(v) => setExF((f) => ({ ...f, [r.key]: v }))} />
                  </label>
                ))}
              </div>
              {hiddenExam.length > 0 && (
                <div className={NA_ROW}>
                  <span><b className="text-[hsl(var(--primary))]">Not applicable for {svc.trim()}:</b> {hiddenExam.map((r) => r.label.toLowerCase()).join(", ")}</span>
                  <button type="button" onClick={() => { setRev((r) => ({ ...r, exam: true })); setExF((f) => deNA(f)); }} className={`${BTN_SM} ml-auto`}>Examine anyway</button>
                </div>
              )}
            </>
          )}

          {showLab && (labOn ? (
            <>
              <p className={SEC}>Laboratory tests and diagnosis</p>
              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                {LAB_ROWS.map((r) => (
                  <label key={r.key} className={`block min-w-0 ${r.key === "dx" || r.key === "procedure" ? "sm:col-span-2" : ""}`}>
                    <span className={LBL}>{r.label}</span>
                    <Control row={r} value={labF[r.key] ?? ""} label={r.label} onChange={(v) => setLabF((f) => ({ ...f, [r.key]: v }))} />
                  </label>
                ))}
              </div>
            </>
          ) : (
            <div className={NA_ROW}>
              <span><b className="text-[hsl(var(--primary))]">Laboratory tests and diagnosis</b> · Not applicable for {svc.trim()}</span>
              <button type="button" onClick={() => { setRev((r) => ({ ...r, lab: true })); setLabF((f) => deNA(f)); }} className={`${BTN_SM} ml-auto`}>Add anyway</button>
            </div>
          ))}

          {showMon && (monOn ? (
            <>
              <p className={SEC}>Monitoring and treatment plan</p>
              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                {MON_ROWS.map((r) => (
                  <label key={r.key} className={`block min-w-0 ${r.key === "obs" || r.key === "med" || r.key === "dx" ? "sm:col-span-2" : ""}`}>
                    <span className={LBL}>{r.label}</span>
                    <Control row={r} value={monF[r.key] ?? ""} label={r.label} onChange={(v) => setMonF((f) => ({ ...f, [r.key]: v }))} />
                  </label>
                ))}
              </div>
            </>
          ) : (
            <div className={NA_ROW}>
              <span><b className="text-[hsl(var(--primary))]">Monitoring and treatment plan</b> · Not applicable for {svc.trim()}</span>
              <button type="button" onClick={() => setRev((r) => ({ ...r, mon: true }))} className={`${BTN_SM} ml-auto`}>Add anyway</button>
            </div>
          ))}

          {isNew && (
            <>
              <p className={SEC}>Attachments (X-ray, lab results, photos)</p>
              <div
                onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
                onDragLeave={() => setDrag(false)}
                onDrop={(e) => { e.preventDefault(); setDrag(false); addPicked(e.dataTransfer.files); }}
                className={`mt-4 flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed p-6 text-center text-[14.5px] text-[hsl(var(--foreground))] transition ${drag ? "border-[hsl(var(--primary))] bg-[hsl(var(--muted))]" : "border-[hsl(var(--teal)/.45)] bg-[hsl(var(--secondary)/.45)]"}`}
              >
                <b>Drag files here</b>
                <span>or</span>
                <button type="button" onClick={() => picker.current?.click()} className={BTN_SM}>
                  <Upload size={14} aria-hidden="true" /> Choose files
                </button>
                <span className="text-[13.5px] text-[hsl(var(--muted-foreground))]">JPG, PNG, PDF or Word · up to {MAX_IMAGE_MB} MB each · optional</span>
                <input ref={picker} type="file" accept="image/jpeg,image/png,application/pdf,.doc,.docx" multiple hidden
                  onChange={(e) => { addPicked(e.target.files); e.target.value = ""; }} />
              </div>
              {files.map((f) => (
                <div key={f.id} className="mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-[hsl(var(--card-border))] px-3.5 py-2.5">
                  <span className="min-w-0 flex-1 basis-[140px]">
                    <b className="block break-all text-[14.5px] text-[hsl(var(--primary))]">{f.file.name}</b>
                    <small className="text-[hsl(var(--muted-foreground))]">{(f.file.size / 1048576).toFixed(1)} MB</small>
                  </span>
                  <label className="w-[170px] shrink-0">
                    <span className="sr-only">Type of {f.file.name}</span>
                    <select value={f.kind} onChange={(e) => setFiles((l) => l.map((x) => (x.id === f.id ? { ...x, kind: e.target.value } : x)))}
                      className={`${FIELD} !h-10 !px-3`}>
                      {IMAGE_KINDS.map((k) => <option key={k}>{k}</option>)}
                    </select>
                  </label>
                  <button type="button" onClick={() => setFiles((l) => l.filter((x) => x.id !== f.id))} className={BTN_SM}>Remove</button>
                </div>
              ))}
            </>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-3 border-t border-[hsl(var(--card-border))] px-8 pb-7 pt-4">
          {errs.size > 0 && <p role="alert" className="mr-auto text-[13.5px] font-bold text-[hsl(var(--destructive))]">Fix the highlighted fields.</p>}
          <button type="button" onClick={onClose} disabled={busy} className={MODAL_BTN}>Cancel</button>
          <button type="button" onClick={() => void submit()} disabled={busy} className={MODAL_P_CLASS}>
            {busy ? <><Loader2 size={15} className="animate-spin" aria-hidden="true" /> Saving…</> : isNew ? "Save examination" : "Save changes"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
const MODAL_P_CLASS = MODAL_BTN_P;

/* ── Entry point ──
   embedded: the Medical Records page draws the header, so the chart leaves
   out its own and drops the Back link.
   newExamToken: the page's "+ New examination" button raises this number to
   open the dialog.                                                        */
export default function PatientChartDialog({ pet, onClose, embedded = false, newExamToken = 0, onDirtyChange }: {
  pet: any | null; onClose: () => void; embedded?: boolean; newExamToken?: number;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  return pet
    ? <Chart key={pet.id} pet={pet} onClose={onClose} embedded={embedded} newExamToken={newExamToken} onDirtyChange={onDirtyChange} />
    : null;
}

function Chart({ pet, onClose, embedded, newExamToken, onDirtyChange }: {
  pet: any; onClose: () => void; embedded: boolean; newExamToken: number; onDirtyChange?: (dirty: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const owner = pet.owner ?? {};
  const meName = useAdminStore((s) => s.fullName);
  const meTitle = useAdminStore((s) => s.title);
  const me = meName ? (meTitle ? `${meTitle} ${meName}` : meName) : "";

  const [exams, setExams] = useState<Exam[]>([blankExam()]);
  const [active, setActive] = useState(0);
  /* Downloaded images, kept in memory for this page. They have no expiry. */
  const blobUrls = useRef<Map<string, string>>(new Map());
  const [oInfo, setOInfo] = useState<Record<string, string>>({
    name: owner.name ?? "", phone: owner.phone ?? "", email: owner.email ?? "",
    address: owner.address ?? "", messenger: owner.fb_messenger ?? owner.messenger ?? "",
  });
  const [pInfo, setPInfo] = useState<Record<string, string>>({
    name: pet.name ?? "", species: pet.species ?? "", breed: pet.breed ?? "",
    age: pet.age != null ? String(pet.age) : "", gender: pet.gender ?? "", neutered: pet.neutered ?? "",
  });
  const [editingDetails, setEditingDetails] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [follow, setFollow] = useState<{ date: string; note: string }>({ date: "", note: "" });
  const savedFollow = useRef<{ date: string | null; setOn: string | null }>({ date: null, setOn: null });
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Mode | null>(null);
  const loadedAt = useRef<string | null>(null);
  const recordExists = useRef(false);
  const hydrated = useRef(false);
  const removedPaths = useRef<string[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);

  const { data: saved, isLoading, isError, error: loadError, refetch } = useQuery({
    queryKey: ["medical-record", pet.id],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("medical_records")
        .select("owner_info, patient_info, examinations, physical_exam, lab, monitoring, images, updated_at, follow_up_date, follow_up_note, follow_up_set_on")
        .eq("pet_id", pet.id)
        .maybeSingle();
      if (error) throw error;
      return { rec: data ?? null, urls: {} as Record<string, string>, updatedAt: data?.updated_at ?? null };
    },
  });

  /* Load once, when the record arrives. */
  useEffect(() => {
    if (hydrated.current || isLoading || isError || !saved) return;
    hydrated.current = true;
    loadedAt.current = saved.updatedAt;
    recordExists.current = !!saved.rec;
    const rec = saved.rec;
    if (rec) {
      setFollow({ date: rec.follow_up_date ?? "", note: rec.follow_up_note ?? "" });
      savedFollow.current = { date: rec.follow_up_date ?? null, setOn: rec.follow_up_set_on ?? null };
      if (rec.owner_info && Object.keys(rec.owner_info).length) setOInfo((p) => ({ ...p, ...rec.owner_info }));
      if (rec.patient_info && Object.keys(rec.patient_info).length) setPInfo((p) => ({ ...p, ...rec.patient_info }));
      const list: Exam[] = Array.isArray(rec.examinations) && rec.examinations.length
        ? rec.examinations.map((x: any) => fromStored(x, saved.urls))
        : fromLegacy(rec, saved.urls);
      if (list.length) {
        setExams(list);
        const paths = list.flatMap((e) => e.images.map((i) => i.path)).filter((p): p is string => !!p && isImageName(p));
        void Promise.all(paths.map((p) => fetchImage(p).catch(() => null))).then(attachBlobUrls);
      }
    }
    if (saved.updatedAt) setSavedAt(saved.updatedAt);
  }, [saved, isLoading, isError]);

  /* Tell the page when there is unsaved work, so it can ask before switching patient. */
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty]); // eslint-disable-line react-hooks/exhaustive-deps

  /* Warn before leaving with unsaved work. */
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  /* Saving is blocked until the record has loaded, so nothing overwrites it. */
  const canEdit = !isLoading && !isError;

  /* The page's "+ New examination" button raises newExamToken. Only a change
     after this chart appeared opens the dialog, so picking another patient
     does not. */
  const seenToken = useRef(newExamToken);
  useEffect(() => {
    if (newExamToken === seenToken.current) return;
    seenToken.current = newExamToken;
    if (canEdit) setDialog({ kind: "new" });
  }, [newExamToken, canEdit]);

  const sheetIdx = Math.min(active, exams.length - 1);
  const current = exams[sheetIdx];
  const touch = () => setDirty(true);

  const patchExam = (id: string, fn: (e: Exam) => Exam) => {
    setExams((list) => list.map((e) => (e.id === id ? fn(e) : e)));
    touch();
  };
  const setInfo = (set: Dispatch<SetStateAction<Record<string, string>>>, key: string, v: string) => {
    set((p) => ({ ...p, [key]: v })); touch();
  };
  const setVaxVal = (examId: string, key: VaxKey, v: string) => patchExam(examId, (e) => ({ ...e, vax: { ...e.vax, [key]: v } }));

  const removeCol = (group: Group, i: number) => {
    const col = current[group][i];
    if (!col) return;
    if (!window.confirm(`Remove ${group === "mon" ? "this entry" : "this column"} (${stamp(col.at)}) and everything entered in it?`)) return;
    patchExam(current.id, (e) => ({ ...e, [group]: e[group].filter((_, j) => j !== i) }));
  };

  /* ── Images and files ── */
  const addFiles = (examId: string, files: FileList | File[] | null) => {
    Array.from(files ?? []).forEach((f) => {
      const bad = checkFile(f);
      if (bad) { toast.error(bad); return; }
      patchExam(examId, (e) => ({
        ...e,
        images: [...e.images, { id: newId(), name: f.name, kind: isImageName(f.name) ? "X-ray" : "Lab result", at: "", note: "", file: f, url: URL.createObjectURL(f) }],
      }));
    });
  };
  const removeImg = (examId: string, img: Img) => {
    if (!window.confirm(`Remove ${img.name}?`)) return;
    if (img.path) removedPaths.current.push(img.path);
    if (img.file && img.url) URL.revokeObjectURL(img.url);
    patchExam(examId, (e) => ({ ...e, images: e.images.filter((i) => i.id !== img.id) }));
  };

  /* Each image is downloaded once through the signed-in session, so the
     storage rules decide who can see it, and it never expires. */
  const fetchImage = async (path: string) => {
    const cached = blobUrls.current.get(path);
    if (cached) return cached;
    const { data, error } = await supabase.storage.from(IMAGE_BUCKET).download(path);
    if (error || !data) throw error ?? new Error("Image not found");
    const url = URL.createObjectURL(data);
    blobUrls.current.set(path, url);
    return url;
  };
  const attachBlobUrls = () => {
    setExams((list) => list.map((e) => ({
      ...e,
      images: e.images.map((im) => {
        const url = im.path ? blobUrls.current.get(im.path) : undefined;
        return url && im.url !== url ? { ...im, url } : im;
      }),
    })));
  };
  const retryImage = (im: Img) => {
    if (!im.path) return;
    blobUrls.current.delete(im.path);
    fetchImage(im.path).then(attachBlobUrls).catch(() => toast.error("Couldn't load this image. Reload the page to try again."));
  };
  const downloadFile = async (im: Img) => {
    try {
      const href = im.file ? URL.createObjectURL(im.file) : await fetchImage(im.path!);
      const a = document.createElement("a");
      a.href = href;
      a.download = im.name;
      a.click();
      if (im.file) URL.revokeObjectURL(href);
    } catch {
      toast.error("Couldn't download this file. Try again.");
    }
  };
  const openImage = async (im: Img) => {
    if (!isImageName(im.name)) return downloadFile(im);
    if (im.file && im.url) { window.open(im.url, "_blank"); return; }
    if (!im.path) return;
    const w = window.open("", "_blank");
    if (w) w.opener = null;
    try {
      const url = await fetchImage(im.path);
      if (w) w.location.href = url; else window.open(url, "_blank");
    } catch {
      w?.close();
      toast.error("Couldn't open this image. Try again.");
    }
  };
  useEffect(() => () => { blobUrls.current.forEach((u) => URL.revokeObjectURL(u)); }, []);

  /* ── Validation (the dialog checks its own fields; this is the last guard) ── */
  const validate = (list: Exam[]) => {
    const errs = new Set<string>();
    const check = (ex: Exam, group: Group, rows: Row[], cols: Col[]) => {
      cols.forEach((c, i) => {
        const prefix = `${ex.id}|${group}|${i}|`;
        const hasData = rows.some((r) => (c.f[r.key] ?? "").trim());
        if (hasData && !c.at) errs.add(`${prefix}at`);
        rows.forEach((r) => { if (numBad(r, c.f[r.key] ?? "")) errs.add(`${prefix}${r.key}`); });
      });
    };
    list.forEach((ex) => { check(ex, "exam", EXAM_ROWS, ex.exam); check(ex, "lab", LAB_ROWS, ex.lab); check(ex, "mon", MON_ROWS, ex.mon); });
    return errs;
  };

  /* Saves the given examinations (the ones on screen unless told otherwise).
     Returns true when the save went through. */
  const save = async (list: Exam[] = exams): Promise<boolean> => {
    if (!canEdit || saving) return false;
    const errs = validate(list);
    if (errs.size) {
      toast.error(describeErrors(errs, list).slice(0, 3).join(" · "), { duration: 8000 });
      return false;
    }

    setSaving(true);
    const uploaded: string[] = [];
    try {
      /* Upload new images first. If the save fails, these are removed again. */
      const pathFor = new Map<string, string>();
      const payload: StoredExam[] = [];
      for (const ex of list) {
        const images: StoredImg[] = [];
        for (const im of ex.images) {
          let path = im.path;
          if (im.file) {
            path = `${pet.id}/${ex.id}/${im.id}.${fileExt(im.file)}`;
            const { error } = await supabase.storage.from(IMAGE_BUCKET).upload(path, im.file, { contentType: im.file.type, upsert: false });
            if (error) throw error;
            uploaded.push(path);
            pathFor.set(im.id, path);
          }
          if (!path) continue;
          images.push({ id: im.id, name: im.name, kind: im.kind, at: im.at, note: im.note, path });
        }
        payload.push({
          id: ex.id, vax: ex.vax,
          exam: ex.exam.filter((c) => !isEmptyCol(c)),
          lab: ex.lab.filter((c) => !isEmptyCol(c)),
          mon: ex.mon.filter((c) => !isEmptyCol(c)),
          images,
        });
      }

      const localToday = () => new Date().toLocaleDateString("en-CA");
      const sameDate = (follow.date || null) === savedFollow.current.date;
      const followBody = {
        follow_up_date: follow.date || null,
        follow_up_note: follow.note.trim() || null,
        // A new or changed date counts from today. The same date keeps its original start.
        follow_up_set_on: follow.date
          ? (sameDate && savedFollow.current.setOn ? savedFollow.current.setOn : localToday())
          : null,
      };
      const body = { owner_info: oInfo, patient_info: pInfo, examinations: payload, ...followBody };
      let row: { updated_at: string };
      if (recordExists.current) {
        /* The update only matches if nobody saved since this record was loaded,
           so the check and the save cannot be separated by another save. */
        let query = (supabase as any).from("medical_records").update(body).eq("pet_id", pet.id);
        query = loadedAt.current ? query.eq("updated_at", loadedAt.current) : query.is("updated_at", null);
        const { data, error } = await query.select("updated_at");
        if (error) throw error;
        if (!data || data.length === 0) {
          throw new Error("This record was changed by someone else after you opened it. Reload the patient before saving. Your entries are still on screen.");
        }
        row = data[0];
      } else {
        const { data, error } = await (supabase as any)
          .from("medical_records")
          .insert({ pet_id: pet.id, ...body })
          .select("updated_at")
          .single();
        if (error) throw error;
        row = data;
        recordExists.current = true;
      }

      if (removedPaths.current.length) {
        await supabase.storage.from(IMAGE_BUCKET).remove(removedPaths.current).catch(() => {});
        removedPaths.current = [];
      }
      loadedAt.current = row.updated_at;
      savedFollow.current = { date: followBody.follow_up_date, setOn: followBody.follow_up_set_on };
      setExams(list.map((e) => ({
        ...e,
        images: e.images.map((im) => (pathFor.has(im.id) ? { ...im, path: pathFor.get(im.id), file: undefined } : im)),
      })));
      setDirty(false);
      setSavedAt(row.updated_at);
      /* Keep the owner record in step with the owner details on this chart. */
      if (owner?.id) {
        const { error: ownerError } = await (supabase as any).from("clients").update({
          name: oInfo.name || null,
          phone: oInfo.phone || null,
          email: oInfo.email || null,
          address: oInfo.address || null,
          fb_messenger: oInfo.messenger || null,
        }).eq("id", owner.id);
        if (ownerError) throw ownerError;
      }
      queryClient.invalidateQueries({ queryKey: ["medical-record", pet.id] });
      queryClient.invalidateQueries({ queryKey: ["clients"] });
      toast.success("Medical record saved.");
      return true;
    } catch (err: any) {
      if (uploaded.length) await supabase.storage.from(IMAGE_BUCKET).remove(uploaded).catch(() => {});
      toast.error(err?.message || "Couldn't save the record. Your entries are still on screen.");
      return false;
    } finally {
      setSaving(false);
    }
  };

  /* Puts the dialog's entries into the current examination, then saves. */
  const applyDraft = (mode: Mode, d: Draft) => {
    const list = exams.map((ex, idx) => {
      if (idx !== sheetIdx) return ex;
      const next: Exam = { ...ex };
      if (mode.kind === "new") {
        if (d.exam) next.exam = [...ex.exam, { at: d.at, svc: d.svc || undefined, by: d.by || undefined, f: d.exam }];
        if (d.lab) next.lab = [...ex.lab, { at: d.at, svc: d.svc || undefined, f: d.lab }];
        if (d.mon) next.mon = [...ex.mon, { at: d.at, by: d.by || undefined, f: d.mon }];
        if (d.vax) next.vax = d.vax;
        next.images = [...ex.images, ...d.imgs];
      } else {
        const g = mode.kind;
        const f = d[g] ?? {};
        next[g] = ex[g].map((c, j) => {
          if (j !== mode.index) return c;
          const meta = g === "exam" ? { at: d.at, svc: d.svc || undefined, by: d.by || undefined } : { at: d.at };
          return { ...c, ...meta, f };
        });
      }
      return next;
    });
    return save(list);
  };

  const requestClose = () => {
    if (dirty && !window.confirm("You have unsaved changes. Close without saving?")) return;
    onClose();
  };

  /* ── What the tables show: columns with content, newest first (monitoring: oldest first) ── */
  const view = (cols: Col[], asc = false): View[] =>
    cols.map((col, i) => ({ col, i })).filter(({ col }) => !isEmptyCol(col))
      .sort((a, b) => (asc ? 1 : -1) * a.col.at.localeCompare(b.col.at));
  const examView = view(current.exam);
  const labView = view(current.lab);
  const monView = view(current.mon, true);
  const subtitle = [pInfo.name || pet.name, breedLabel(pInfo)].filter(Boolean).join(", ") + (oInfo.name ? ` · ${oInfo.name}` : "");
  const status = saving ? "Saving…" : dirty ? "Unsaved changes" : savedAt ? `Saved ${fmtStamp(savedAt)}` : "";
  const sectionH = "mt-8 mb-3 text-[22px] font-bold leading-tight text-[hsl(var(--primary))]";

  /* Page background and gradient come from AdminLayout, so no wrapper colours here. */
  return (
    <div className="text-[hsl(var(--foreground))]">
      <div className={embedded ? "w-full pb-12" : "mx-auto w-full max-w-[1440px] px-5 pb-12 pt-6 sm:px-8 lg:px-10"}
        onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void save(); } }}>

        {!embedded && (
          <>
            <button type="button" onClick={requestClose}
              className={`inline-flex min-h-11 items-center gap-1.5 rounded-xl text-[14.5px] font-medium text-[hsl(var(--muted-foreground))] transition hover:text-[hsl(var(--primary))] print:hidden ${FOCUS_RING}`}>
              <ArrowLeft size={16} aria-hidden="true" /> {pet.visit ? "Back to appointments" : "Back"}
            </button>

            {/* ── Page header ── */}
            <header className="mt-1 flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <h1 className="display-face text-[36px] font-extrabold leading-[1.15] text-[hsl(var(--primary))]">Medical Records</h1>
                <p className="mt-1.5 text-[15px] text-[hsl(var(--muted-foreground))]">Physical examination form{status ? ` · ${status}` : ""}</p>
              </div>
              <button type="button" onClick={() => setDialog({ kind: "new" })} disabled={!canEdit} className={`${BTN_PAGE_P} print:hidden`}>
                <Plus size={16} strokeWidth={2.6} aria-hidden="true" /> New examination
              </button>
            </header>
          </>
        )}

        {/* ── Patient card ── */}
        <section className={`${CARD} ${embedded ? "" : "mt-6 "}p-6 sm:px-7`} aria-label="Patient and owner details">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 style={SERIF} className="break-words text-[30px] font-bold leading-tight text-[hsl(var(--primary))]">{pInfo.name || pet.name}</h2>
              {pet.visit && (
                <p className="mt-1 text-[15px] text-[hsl(var(--muted-foreground))]">
                  {[pet.visit.service, pet.visit.when].filter(Boolean).join(", ")}{pet.visit.status ? ` · ${pet.visit.status}` : ""}
                </p>
              )}
              {embedded && status && <p className="mt-1 text-[13.5px] text-[hsl(var(--muted-foreground))] print:hidden">{status}</p>}
            </div>
            <div className="flex gap-3 print:hidden">
              <button type="button" className={BTN_PAGE} onClick={() => setEditingDetails((v) => !v)} disabled={!canEdit}>
                {editingDetails ? "Done" : "Edit details"}
              </button>
              <button type="button" className={BTN_PAGE} onClick={() => window.print()}>Print form</button>
            </div>
          </div>

          {editingDetails ? (
            <div className="mt-5 grid gap-x-5 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Owner's name" value={oInfo.name ?? ""} onChange={(v) => setInfo(setOInfo, "name", v)} />
              <Field label="Contact no." value={oInfo.phone ?? ""} onChange={(v) => setInfo(setOInfo, "phone", v)} />
              <Field label="FB Messenger" value={oInfo.messenger ?? ""} onChange={(v) => setInfo(setOInfo, "messenger", v)} />
              <Field label="Address" value={oInfo.address ?? ""} onChange={(v) => setInfo(setOInfo, "address", v)} />
              <Field label="Pet's name" value={pInfo.name ?? ""} onChange={(v) => setInfo(setPInfo, "name", v)} />
              <Field label="Species" value={pInfo.species ?? ""} onChange={(v) => setInfo(setPInfo, "species", v)} />
              <Field label="Breed" value={pInfo.breed ?? ""} onChange={(v) => setInfo(setPInfo, "breed", v)} />
              <Field label="Age / DOB" value={pInfo.age ?? ""} onChange={(v) => setInfo(setPInfo, "age", v)} />
              <Field label="Sex" value={pInfo.gender ?? ""} onChange={(v) => setInfo(setPInfo, "gender", v)} />
              <Field label="Neutered / spayed" value={pInfo.neutered ?? ""} onChange={(v) => setInfo(setPInfo, "neutered", v)} />
              {VAX_FIELDS.map(({ key, label }) => (
                <Field key={key} label={label} value={current.vax[key]} onChange={(v) => setVaxVal(current.id, key, v)} />
              ))}
            </div>
          ) : (
            <>
              <dl className="mt-5 grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-x-4 gap-y-4">
                {([
                  ["Owner's name", oInfo.name],
                  ["Address", oInfo.address],
                  ["Contact no. / FB Messenger", [fmtPhone(oInfo.phone), oInfo.messenger].filter(Boolean).join(" · ")],
                  ["Species", pInfo.species],
                  ["Breed", pInfo.breed],
                  ["Age / DOB", ageLabel(pInfo.age)],
                  ["Sex", pInfo.gender],
                  ["Neutered / spayed", pInfo.neutered],
                ] as [string, string | undefined][]).map(([k, v]) => (
                  <div key={k} className="min-w-0">
                    <dt className={LBL}>{k}</dt>
                    <dd className="break-words text-[15px]"><Val v={v} /></dd>
                  </div>
                ))}
              </dl>
              <div className="mt-5 grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-3">
                {VAX_FIELDS.map(({ key, label }) => (
                  <div key={key} className="rounded-xl border border-[hsl(var(--teal)/.25)] bg-[hsl(var(--secondary)/.45)] px-4 py-3">
                    <span className={LBL}>{label}</span>
                    <b className="text-[hsl(var(--primary))]"><Val v={current.vax[key]} /></b>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>

        {/* ── Come back on ── */}
        <section className={`${CARD} mt-4 flex flex-wrap items-end gap-x-5 gap-y-4 px-7 py-5 print:hidden`} aria-label="Come back on">
          <div className="min-w-[200px] flex-1">
            <h3 className="text-[16px] font-bold text-[hsl(var(--primary))]">Come back on</h3>
            <p className="mt-0.5 text-[13.5px] text-[hsl(var(--muted-foreground))]">One date per patient. Clears after the next visit.</p>
          </div>
          <label className="block min-w-0">
            <span className={LBL}>Date</span>
            <input type="date" value={follow.date} disabled={!canEdit}
              onChange={(e) => { setFollow((f) => ({ ...f, date: e.target.value })); touch(); }}
              className={`${FIELD} w-[180px]`} />
          </label>
          <label className="block min-w-[280px] flex-[2]">
            <span className={LBL}>Reason (optional)</span>
            <input type="text" value={follow.note} maxLength={SHORT} placeholder="e.g. Recheck the skin in 10 days" disabled={!canEdit}
              onChange={(e) => { setFollow((f) => ({ ...f, note: e.target.value })); touch(); }}
              className={FIELD} />
          </label>
          {follow.date && (
            <button type="button" className={`${BTN_PAGE} !h-12`} disabled={!canEdit}
              onClick={() => { setFollow({ date: "", note: "" }); touch(); }}>Clear</button>
          )}
        </section>

        {/* ── Sheets (only when an older record has more than one) ── */}
        {exams.length > 1 && (
          <div className="mt-6 flex flex-wrap gap-2 print:hidden" role="group" aria-label="Sheets">
            {exams.map((ex, i) => {
              const d = fmtDate(firstDate(ex));
              const on = i === sheetIdx;
              return (
                <button key={ex.id} type="button" aria-pressed={on} onClick={() => setActive(i)}
                  className={`h-10 rounded-xl border px-4 text-[14px] font-bold transition ${FOCUS_RING} ${on ? `border-transparent ${BTN_NAVY}` : "border-[hsl(var(--primary))] bg-[hsl(var(--card))] text-[hsl(var(--primary))] hover:bg-[hsl(var(--muted))]"}`}>
                  Sheet {i + 1}{d ? ` · ${d}` : ""}
                </button>
              );
            })}
          </div>
        )}

        {isLoading ? (
          <div className={`${CARD} mt-6 flex items-center gap-2 p-6 text-[14.5px] text-[hsl(var(--muted-foreground))]`} role="status">
            <Loader2 size={16} className="animate-spin" aria-hidden="true" /> Loading the record…
          </div>
        ) : isError ? (
          <div className={`${CARD} mt-6 p-6 text-[14.5px]`} role="alert">
            <p>Couldn&apos;t load this patient&apos;s record. Saving is off so existing data isn&apos;t overwritten.</p>
            <p className="mt-1 text-[13px] text-[hsl(var(--muted-foreground))]">{(loadError as any)?.message}</p>
            <button type="button" onClick={() => void refetch()} className="mt-2 font-bold text-[hsl(var(--primary))] hover:underline">Try again</button>
          </div>
        ) : (
          <>
            <p className="mt-8 text-[14px] text-[hsl(var(--muted-foreground))]">
              <i>Not applicable</i> means the field was not part of the service booked for that visit. A blank in a field that was part of it shows as <i>Not recorded</i>.
            </p>

            <h3 style={SERIF} className={`${sectionH} !mt-3`}>Physical examination</h3>
            <div className={`${CARD} overflow-hidden`}>
              {examView.length
                ? <ReadGrid rows={EXAM_ROWS} cols={examView} entryLabel="examination"
                    onEdit={(i) => setDialog({ kind: "exam", index: i })} onRemove={(i) => removeCol("exam", i)} />
                : <Empty text="No physical examination recorded yet. Use New examination to add one." />}
            </div>

            <h3 style={SERIF} className={sectionH}>Laboratory tests, recommendation and diagnosis</h3>
            <div className={`${CARD} overflow-hidden`}>
              {labView.length
                ? <ReadGrid rows={LAB_ROWS} cols={labView} entryLabel="lab results"
                    onEdit={(i) => setDialog({ kind: "lab", index: i })} onRemove={(i) => removeCol("lab", i)} />
                : <Empty text="No laboratory results recorded yet." />}
            </div>

            <div className="mt-8 mb-3 flex flex-wrap items-end justify-between gap-3">
              <div>
                <h3 style={SERIF} className="text-[22px] font-bold leading-tight text-[hsl(var(--primary))]">Attachments</h3>
                <p className="mt-1 text-[14px] text-[hsl(var(--muted-foreground))]">X-ray images, lab result files and photos, kept with this record. JPG, PNG, PDF or Word, up to {MAX_IMAGE_MB} MB each. Only staff can open them.</p>
              </div>
              <button type="button" onClick={() => fileInput.current?.click()} className={`${BTN_PAGE} print:hidden`}>
                <Upload size={16} aria-hidden="true" /> Add files
              </button>
              <input ref={fileInput} type="file" accept="image/jpeg,image/png,application/pdf,.doc,.docx" multiple hidden
                onChange={(e) => { addFiles(current.id, e.target.files); e.target.value = ""; }} />
            </div>
            {current.images.length === 0 ? (
              <div className={CARD}><Empty text="No files attached." /></div>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-4">
                {current.images.map((im) => (
                  <article key={im.id} className={`${CARD} overflow-hidden`}>
                    {isImageName(im.name) && im.url ? (
                      <button type="button" onClick={() => void openImage(im)} aria-label={`Open ${im.name} full size`} className="block w-full">
                        <img src={im.url} alt={im.name} onError={() => retryImage(im)} className="h-[130px] w-full bg-black object-cover" />
                      </button>
                    ) : (
                      <div className="flex h-[130px] items-center justify-center bg-gradient-to-br from-[hsl(var(--secondary))] to-[hsl(var(--muted))] text-[13px] text-[hsl(var(--muted-foreground))]" role="img"
                        aria-label={isImageName(im.name) ? "Preview unavailable" : "File"}>
                        {isImageName(im.name)
                          ? <span className="text-center">Preview unavailable{im.path && <button type="button" onClick={() => retryImage(im)} className="mt-1 block w-full font-bold text-[hsl(var(--primary))] hover:underline">Try again</button>}</span>
                          : <b className="inline-flex items-center gap-1.5 rounded-md border border-[#C4605A] bg-[hsl(var(--card))] px-3 py-1.5 text-[#8A2A24]"><FileText size={14} aria-hidden="true" />{(im.name.split(".").pop() ?? "FILE").toUpperCase()}</b>}
                      </div>
                    )}
                    <div className="p-3.5">
                      <b className="block break-all text-[14.5px] text-[hsl(var(--primary))]" title={im.name}>{im.name}</b>
                      <span className="mt-0.5 block text-[13px] text-[hsl(var(--muted-foreground))]">
                        {im.kind}{fmtDate(im.at) ? ` · ${fmtDate(im.at)}` : ""}
                      </span>
                      {im.note && <span className="mt-0.5 block break-words text-[13px] text-[hsl(var(--muted-foreground))]">{im.note}</span>}
                      <div className="mt-2.5 flex flex-wrap gap-2 print:hidden">
                        <button type="button" onClick={() => void openImage(im)} className={BTN_SM}>View</button>
                        <button type="button" onClick={() => void downloadFile(im)} className={BTN_SM}>Download</button>
                        <button type="button" onClick={() => removeImg(current.id, im)} aria-label={`Remove ${im.name}`} className="inline-flex h-9 items-center px-1 text-[13.5px] font-bold text-[hsl(var(--destructive))] underline underline-offset-2">Remove</button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}

            <h3 style={SERIF} className={sectionH}>Monitoring and treatment plan</h3>
            <div className={`${CARD} overflow-hidden`}>
              {monView.length ? (
                <div className="w-full overflow-x-auto">
                  <table className="w-full min-w-[900px] border-collapse">
                    <thead className="bg-[hsl(var(--primary))]">
                      <tr>
                        {["Date & time", "Temp & wgt", "Diagnosis", "Observations", "Medications / procedure", "Dosage & frequency", "Remarks"].map((h) => (
                          <th key={h} scope="col" className={TH_HEAD}>{h}</th>
                        ))}
                        <th scope="col" className={`${TH_HEAD} print:hidden`}><span className="sr-only">Actions</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {monView.map(({ col, i }) => (
                        <tr key={i}>
                          <td className="border-t border-[hsl(var(--card-border))] px-4 py-3 align-top text-[14.5px]">{stamp(col.at)}</td>
                          {MON_ROWS.map((r) => (
                            <td key={r.key} className="border-t border-[hsl(var(--card-border))] px-4 py-3 align-top text-[14.5px]"><Val v={col.f[r.key]} /></td>
                          ))}
                          <td className="whitespace-nowrap border-t border-[hsl(var(--card-border))] px-4 py-3 align-top text-[13.5px] font-bold print:hidden">
                            <button type="button" onClick={() => setDialog({ kind: "mon", index: i })} className="mr-3 text-[hsl(var(--primary))] underline underline-offset-2">Edit</button>
                            <button type="button" onClick={() => removeCol("mon", i)} className="text-[hsl(var(--destructive))] underline underline-offset-2">Remove</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <Empty text="No monitoring or treatment entries yet." />}
            </div>

            {(dirty || saving) && (
              /* Opaque on purpose: this bar floats over the page content. */
              <div className="sticky bottom-4 z-10 mt-8 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[hsl(var(--primary)/.25)] bg-[hsl(var(--card))] px-5 py-3.5 shadow-[0_8px_24px_-12px_hsl(220_45%_18%/.4)] print:hidden">
                <p role="status" aria-live="polite" className="text-[14px] font-bold text-[hsl(40_70%_26%)]">
                  {saving ? "Saving…" : "You have unsaved changes."}
                </p>
                <button type="button" className={BTN_PAGE_P} disabled={saving} onClick={() => void save()}>
                  {saving && <Loader2 size={15} className="animate-spin" aria-hidden="true" />}
                  {saving ? "Saving…" : "Save record"}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {dialog && current && (
        <VisitDialog
          mode={dialog}
          sheet={current}
          subtitle={subtitle}
          defaultService={pet.visit?.service ?? ""}
          defaultBy={me}
          onClose={() => setDialog(null)}
          onSubmit={(d) => applyDraft(dialog, d)}
        />
      )}
    </div>
  );
}

/* Plain-language list of what needs fixing, e.g.
   "Sheet 1, Physical examination check 2: add the date & time". */
function describeErrors(errs: Set<string>, exams: Exam[]): string[] {
  const groupName: Record<string, string> = { exam: "Physical examination", lab: "Lab results", mon: "Monitoring" };
  const entryName: Record<string, string> = { exam: "check", lab: "result", mon: "entry" };
  const rowsByGroup: Record<string, Row[]> = { exam: EXAM_ROWS, lab: LAB_ROWS, mon: MON_ROWS };
  return [...errs].map((key) => {
    const [examId, group, idx, field] = key.split("|");
    const n = exams.findIndex((e) => e.id === examId) + 1;
    const where = `Sheet ${n}, ${groupName[group]} ${entryName[group]} ${Number(idx) + 1}`;
    if (field === "at") return `${where}: add the date & time`;
    const label = rowsByGroup[group]?.find((r) => r.key === field)?.label ?? field;
    return `${where}, ${label}: value is outside the allowed range`;
  });
}
