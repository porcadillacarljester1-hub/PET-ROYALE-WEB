import { useMemo, useState } from "react";
import AdminLayout from "@/components/AdminLayout";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { fetchStaffDirectory, staffDisplayName, type Appointment } from "@/api/appointments";
import { fetchProducts } from "@/api/products";
import { fetchInventory } from "@/api/inventory";
import { Link } from "react-router-dom";
import {
  CalendarCheck, Check, Clock3, X,
  ChevronRight, AlertTriangle, PawPrint, CreditCard, Package, Users,
  type LucideIcon,
} from "lucide-react";

/* Overview layout: four separate stat cards, two charts, and the list of
   confirmed visits that are ready to be billed and completed. Queries and
   routes that already existed are unchanged. */

const pesoShort = (n: number) => `₱${Math.round(Number(n)).toLocaleString("en-PH")}`;

/* Capitalizes the first letter of each word without touching the rest ("dos" -> "Dos"). */
const titleCase = (s?: string | null) => (s || "").replace(/(^|\s)\S/g, (c) => c.toUpperCase());

function serviceLines(service?: string | null) {
  const label = (service || "").replace(/\s+/g, " ").trim();
  const lineBreaks: Record<string, string[]> = {
    "confinement & emergency care": ["Confinement &", "Emergency Care"],
    "veterinary check-ups": ["Veterinary", "Check-ups"],
    "veterinary check-ups and consultations": ["Veterinary", "Check-ups"],
    "minor & major surgeries": ["Minor & Major", "Surgeries"],
    "vaccination & deworming": ["Vaccination &", "Deworming"],
  };
  return lineBreaks[label.toLowerCase()] ?? [label];
}

const WIDGET_PAGE_SIZE = 5;

/* Statuses that count as a real appointment. Cancelled and null statuses are left out. */
const COUNTS_TODAY: string[] = ["incoming", "confirmed", "completed"];

/* How often the dashboard re-reads the database, so a screen left open all
   day stays current and rolls over to the next day after midnight. */
const REFRESH_MS = 60_000;

const CHART_DAYS = 14;

const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--accent))] focus-visible:ring-offset-2 focus-visible:ring-offset-[hsl(var(--background))]";

const ROW_COLS = "lg:grid-cols-[minmax(108px,.8fr)_minmax(150px,1.1fr)_minmax(150px,1fr)_minmax(150px,1.1fr)_minmax(130px,1fr)_minmax(130px,.9fr)_minmax(130px,.8fr)]";

function toLocalISO(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function safeDate(iso: string | null | undefined, opts: Intl.DateTimeFormatOptions) {
  if (!iso) return "No date";
  const clean = iso.length > 10 ? iso.slice(0, 10) : iso;
  const d = new Date(clean + "T00:00:00");
  return Number.isNaN(d.getTime()) ? "No date" : d.toLocaleDateString("en-US", opts);
}

/* Times are stored as text, so "10:30 AM" sorts before "9:00 AM" on a
   plain string compare. Parse before sorting. */
function timeToMinutes(t?: string | null) {
  if (!t) return 9999;
  // 24-hour text such as "15:30" or "15:30:00" (older rows, other clients).
  const h24 = t.trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (h24) return parseInt(h24[1]) * 60 + parseInt(h24[2]);
  const m = t.match(/(\d+):(\d+)\s*(AM|PM)/i);
  if (!m) return 9999;
  let h = parseInt(m[1]);
  const min = parseInt(m[2]);
  if (m[3].toUpperCase() === "PM" && h !== 12) h += 12;
  if (m[3].toUpperCase() === "AM" && h === 12) h = 0;
  return h * 60 + min;
}

/* "03:30 PM", "3:30 pm" and "15:30" all show the same way. */
function fmtSlot(t?: string | null) {
  if (!t) return "";
  const mins = timeToMinutes(t);
  if (mins === 9999) return t;
  const h = Math.floor(mins / 60);
  const m = String(mins % 60).padStart(2, "0");
  return `${h % 12 === 0 ? 12 : h % 12}:${m} ${h >= 12 ? "PM" : "AM"}`;
}

function assignedStaffLabel(apt: Appointment, staffMap: Record<string, string>) {
  if (apt.assigned_staff_id) return staffMap[apt.assigned_staff_id] || "Unknown staff";
  if (apt.assigned_staff_name) return apt.assigned_staff_name;
  return null;
}

/* ── Status chips: soft filled, one colour per status ── */
const PILL: Record<string, string> = {
  Completed: "bg-[hsl(145_40%_90%)] text-[hsl(145_42%_24%)]",
  Confirmed: "bg-[hsl(168_35%_89%)] text-[hsl(168_38%_24%)]",
  Pending: "bg-[hsl(40_80%_90%)] text-[hsl(40_70%_26%)]",
  Cancelled: "bg-[hsl(12_70%_93%)] text-[hsl(12_58%_36%)]",
};

const PILL_ICON: Record<string, React.ElementType> = {
  Completed: Check, Confirmed: CalendarCheck, Pending: Clock3, Cancelled: X,
};

const STATUS_LABEL: Record<string, string> = {
  incoming: "Pending", confirmed: "Confirmed", completed: "Completed", cancelled: "Cancelled",
};

function Pill({ label }: { label: string }) {
  const Icon = PILL_ICON[label];
  return (
    <span
      className={`inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[13px] font-bold ${
        PILL[label] ?? "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]"
      }`}
    >
      {Icon && <Icon size={13} strokeWidth={3} aria-hidden="true" />}
      {label}
    </span>
  );
}

/* Status pill with "Confirmed by <staff>" or "Added by <staff>" under it. */
function StatusCell({
  status, attribution,
}: { status: string; attribution?: { label: string; name: string } | null }) {
  return (
    <>
      <Pill label={STATUS_LABEL[status] || status} />
      {attribution ? (
        <p className="mt-1 text-[12px] leading-snug text-[hsl(var(--muted-foreground))]" title={`${attribution.label} ${attribution.name}`}>
          <span className="block">{attribution.label}</span>
          <span className="block break-words font-semibold text-[hsl(var(--foreground))]">{attribution.name}</span>
        </p>
      ) : null}
    </>
  );
}

/* Round avatar in the navy ring: the pet's photo, or its initials when it has none. */
function PatientCell({
  name, species, age, gender, photo,
}: {
  name?: string | null; species?: string | null; age?: string | number | null;
  gender?: string | null; photo?: string | null;
}) {
  const details = [
    species,
    age !== null && age !== undefined && age !== "" ? typeof age === "number" ? `${age} yrs` : age : null,
    gender,
  ].filter(Boolean).join(" · ");
  return (
    <div className="flex items-center gap-3">
      <div className="h-10 w-10 shrink-0 overflow-hidden rounded-full border-2 border-[hsl(var(--primary))]">
        {photo ? (
          <img src={photo} alt="" className="h-full w-full object-cover" />
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-[hsl(43_85%_93%)] text-[14px] font-extrabold text-[hsl(var(--primary))]">
            {(name || "?").slice(0, 1).toUpperCase()}
          </div>
        )}
      </div>
      <div className="min-w-0">
        <p className="line-clamp-2 break-words text-[14px] font-bold leading-snug">{name}</p>
        <p className="break-words text-[12.5px] leading-snug text-[hsl(var(--muted-foreground))]">{details}</p>
      </div>
    </div>
  );
}

function DateTimeCell({ time, date }: { time?: string | null; date?: string | null }) {
  return (
    <div>
      <p className="text-[11px] font-semibold text-[hsl(var(--muted-foreground))]">{safeDate(date, { month: "short", day: "numeric" })}</p>
      <p className="text-[14px] font-extrabold tabular-nums">{time ? fmtSlot(time) : "—"}</p>
    </div>
  );
}

/* Navy and gold header row, the same gradient as the Appointments table. */
const TABLE_HEAD =
  "hidden gap-4 border-b-[3px] border-[#D9A62B] [background-image:radial-gradient(ellipse_at_100%_100%,rgba(229,184,59,.3),transparent_50%),linear-gradient(135deg,#1E3F7F_0%,#0F2A5C_55%,#0A2149_100%)] px-6 py-3 text-[11px] font-bold uppercase tracking-[.08em] text-white lg:grid";

const ROW_BASE =
  "grid gap-3 border-b border-[hsl(var(--border)/.7)] px-5 py-3.5 transition last:border-0 hover:bg-[hsl(var(--muted)/.45)] lg:items-center lg:gap-4 lg:px-6";

const PANEL = "overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-white";

function Pager({
  page, totalPages, onChange,
}: {
  page: number; totalPages: number; onChange: (p: number) => void;
}) {
  if (totalPages <= 1) return null;
  const btn = `h-10 rounded-full border-[1.5px] border-[hsl(var(--primary))] px-5 text-[14px] font-bold text-[hsl(var(--primary))] transition hover:bg-[hsl(var(--muted))] disabled:opacity-30 ${FOCUS_RING}`;
  return (
    <div className="flex items-center gap-2">
      <button disabled={page === 1} onClick={() => onChange(page - 1)} className={btn}>Previous</button>
      <span className="px-1 text-[14px] font-bold" aria-live="polite">{page} / {totalPages}</span>
      <button disabled={page === totalPages} onClick={() => onChange(page + 1)} className={btn}>Next</button>
    </div>
  );
}

/* ── Skeletons: grey placeholders in the same shapes as the real content ── */
function Bar({ className = "" }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`animate-pulse rounded-full bg-[hsl(var(--muted))] motion-reduce:animate-none ${className}`}
    />
  );
}

function TableSkeleton({ heads, rows = 3 }: { heads: string[]; rows?: number }) {
  const widths = ["w-3/4", "w-2/3", "w-4/5", "w-1/2", "w-3/5"];
  return (
    <div role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">Loading</span>
      <div aria-hidden="true" className={`${TABLE_HEAD} ${ROW_COLS}`}>
        {heads.map((h) => <span key={h}>{h}</span>)}
      </div>
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          aria-hidden="true"
          className={`grid gap-3 border-b border-[hsl(var(--border)/.7)] px-5 py-3.5 last:border-0 lg:items-center lg:gap-4 lg:px-6 ${ROW_COLS}`}
        >
          <div className="space-y-1.5"><Bar className="h-3 w-12" /><Bar className="h-4 w-16" /></div>
          <div className="flex items-center gap-3">
            <Bar className="h-10 w-10 shrink-0" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <Bar className={`h-4 ${widths[i % widths.length]}`} />
              <Bar className="h-3 w-1/3" />
            </div>
          </div>
          <Bar className={`h-4 ${widths[(i + 2) % widths.length]}`} />
          <Bar className={`h-4 ${widths[(i + 1) % widths.length]}`} />
          <Bar className={`h-4 ${widths[(i + 3) % widths.length]}`} />
          <div className="hidden space-y-1 lg:block"><Bar className="h-7 w-24" /><Bar className="h-3 w-32 max-w-full" /></div>
          <Bar className="hidden h-10 w-32 rounded-xl lg:block" />
        </div>
      ))}
    </div>
  );
}

function ChartSkeleton() {
  return (
    <div role="status" aria-busy="true" className="px-5 pb-5">
      <span className="sr-only">Loading chart</span>
      <Bar className="h-[170px] w-full rounded-xl" />
    </div>
  );
}

/* Panel shown in place of data that couldn't be read, so a failed query
   never looks like "nothing there". */
function LoadFailed({ what }: { what: string }) {
  return (
    <div className="p-14 text-center">
      <AlertTriangle className="mx-auto text-[hsl(12_58%_42%)]" aria-hidden="true" />
      <p className="mt-3 text-[15px] font-bold">Couldn&apos;t load {what}</p>
      <p className="mx-auto mt-1 max-w-sm text-[14px] text-[hsl(var(--muted-foreground))]">
        Use &quot;Try again&quot; at the top of the page.
      </p>
    </div>
  );
}

/* ── Charts (plain SVG, no chart library) ──
   Light sky and mint on purpose: no navy or gold in the graphs. */

const WAVE = { line: "#5BB4E5", fillTop: "#6DBDE8", dot: "#5BB4E5" };

/* Smooth curve through the points. Control points are held between the
   neighbouring values so the wave never dips below zero or overshoots a peak. */
function wavePath(p: { x: number; y: number }[]) {
  if (p.length === 0) return "";
  let d = `M${p[0].x.toFixed(1)},${p[0].y.toFixed(1)}`;
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[i - 1] ?? p[i];
    const b = p[i];
    const c = p[i + 1];
    const e = p[i + 2] ?? c;
    const lo = Math.min(b.y, c.y);
    const hi = Math.max(b.y, c.y);
    const clamp = (y: number) => Math.min(hi, Math.max(lo, y));
    const c1x = b.x + (c.x - a.x) / 6;
    const c1y = clamp(b.y + (c.y - a.y) / 6);
    const c2x = c.x - (e.x - b.x) / 6;
    const c2y = clamp(c.y - (e.y - b.y) / 6);
    d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${c.x.toFixed(1)},${c.y.toFixed(1)}`;
  }
  return d;
}

function AppointmentsChart({ days }: { days: { iso: string; count: number }[] }) {
  const max = Math.max(...days.map((d) => d.count), 0);
  const yMax = Math.max(4, Math.ceil(max / 4) * 4);
  const ticks = [0, 1, 2, 3, 4].map((i) => (yMax / 4) * i);
  const BASE = 160;
  const PLOT = 120;
  const X0 = 52;
  const X1 = 536;
  const step = days.length > 1 ? (X1 - X0) / (days.length - 1) : 0;
  const pts = days.map((d, i) => ({ x: X0 + i * step, y: BASE - (d.count / yMax) * PLOT }));
  const line = wavePath(pts);
  const area = pts.length ? `${line} L${pts[pts.length - 1].x.toFixed(1)},${BASE} L${pts[0].x.toFixed(1)},${BASE} Z` : "";
  const last = pts[pts.length - 1];
  const label = days
    .map((d) => `${safeDate(d.iso, { month: "short", day: "numeric" })}: ${d.count}`)
    .join(", ");
  return (
    <svg viewBox="0 0 560 190" width="100%" role="img" aria-label={`Appointments per day. ${label}`}>
      <defs>
        <linearGradient id="appts-wave" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={WAVE.fillTop} stopOpacity=".42" />
          <stop offset="1" stopColor={WAVE.fillTop} stopOpacity="0" />
        </linearGradient>
      </defs>
      {ticks.map((t) => {
        const y = BASE - (t / yMax) * PLOT;
        return (
          <g key={t}>
            <line x1="40" x2="550" y1={y} y2={y} strokeDasharray={t === 0 ? undefined : "3 5"} className={t === 0 ? "stroke-[hsl(var(--muted-foreground)/.5)]" : "stroke-[hsl(var(--border))]"} strokeWidth="1" />
            <text x="32" y={y + 4} textAnchor="end" fontSize="11" className="fill-[hsl(var(--muted-foreground))]">{t}</text>
          </g>
        );
      })}
      <path d={area} fill="url(#appts-wave)" />
      <path d={line} fill="none" stroke={WAVE.line} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      {days.map((d, i) => {
        const isToday = i === days.length - 1;
        /* Label every other day so 14 dates fit on a narrow card; today is always labelled. */
        const show = isToday || (days.length - 1 - i) % 2 === 0;
        return show ? (
          <text
            key={d.iso}
            x={pts[i].x} y="178" textAnchor="middle" fontSize="11"
            fontWeight={isToday ? 700 : 400}
            className={isToday ? "fill-[hsl(var(--foreground))]" : "fill-[hsl(var(--muted-foreground))]"}
          >
            {Number(d.iso.slice(8, 10))}
          </text>
        ) : null;
      })}
      {last && (
        <g>
          <circle cx={last.x} cy={last.y} r="6" fill="#fff" stroke={WAVE.dot} strokeWidth="3" />
          <text x={last.x} y={Math.max(12, last.y - 12)} textAnchor="middle" fontSize="12" fontWeight="700" className="fill-[hsl(var(--foreground))]">
            {days[days.length - 1].count}
          </text>
        </g>
      )}
    </svg>
  );
}

/* Light palette for the donut. The percentage next to each colour in the
   legend carries the meaning, so the slices don't rely on colour alone. */
const DONUT_COLORS = ["#5BB4E5", "#6CCFB0", "#93B4EC", "#EFB08C", "#B4C0CA"];
const DONUT_C = 2 * Math.PI * 52;

function RevenueDonut({ items }: { items: { service: string; amount: number }[] }) {
  /* Top four services by revenue, everything else grouped as "Other". */
  const slices = useMemo(() => {
    const top = items.slice(0, 4).map((i) => ({ label: titleCase(i.service) || "Unspecified", amount: i.amount }));
    const rest = items.slice(4).reduce((s, i) => s + i.amount, 0);
    return rest > 0 ? [...top, { label: "Other", amount: rest }] : top;
  }, [items]);
  const total = slices.reduce((s, i) => s + i.amount, 0);
  let cum = 0;
  return (
    <div className="flex flex-wrap items-center gap-5">
      <svg
        viewBox="0 0 140 140" width="150" height="150" role="img"
        aria-label={`Share of revenue by service: ${slices.map((s) => `${s.label} ${Math.round((s.amount / total) * 100)} percent`).join(", ")}`}
      >
        <g fill="none" strokeWidth="22" transform="rotate(-90 70 70)">
          {slices.map((s, i) => {
            const len = (s.amount / total) * DONUT_C;
            const offset = -cum;
            cum += len;
            return (
              <circle
                key={s.label} cx="70" cy="70" r="52"
                style={{ stroke: DONUT_COLORS[i % DONUT_COLORS.length] }}
                strokeDasharray={`${len} ${DONUT_C}`} strokeDashoffset={offset}
              />
            );
          })}
        </g>
      </svg>
      <ul className="m-0 flex min-w-[150px] flex-1 list-none flex-col gap-2 p-0">
        {slices.map((s, i) => (
          <li key={s.label} className="flex items-center gap-2 text-[13px]" title={pesoShort(s.amount)}>
            <span aria-hidden="true" className="h-3 w-3 shrink-0 rounded-[3px]" style={{ background: DONUT_COLORS[i % DONUT_COLORS.length] }} />
            <span className="min-w-0 break-words">{s.label}</span>
            <b className="ml-auto tabular-nums">{Math.round((s.amount / total) * 100)}%</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ── Data ── */

/* Sums every payment, reading 1,000 rows at a time because a single request
   returns at most that many. */
async function sumPayments() {
  let total = 0;
  for (let from = 0; ; from += 1000) {
    const { data, error } = await (supabase as any)
      .from("payments")
      .select("amount")
      .order("paid_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) throw error;
    (data || []).forEach((p: any) => { total += Number(p.amount || 0); });
    if (!data || data.length < 1000) break;
  }
  return total;
}

async function fetchDashboard() {
  const todayStr = toLocalISO(new Date());
  const monthStart = `${todayStr.slice(0, 7)}-01`;
  const dayList: string[] = Array.from({ length: CHART_DAYS }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - (CHART_DAYS - 1 - i));
    return toLocalISO(d);
  });

  const [readyRes, ownersRes, petsRes, dailyRes, monthRes, totalRevenue] = await Promise.all([
    /* Confirmed visits dated today or earlier that are not completed yet. */
    (supabase as any)
      .from("appointments")
      .select("id, pet_id, pet_name, pet_species, pet_age, pet_gender, client_name, service, assigned_staff_id, assigned_staff_name, assigned_staff_role, requested_date, scheduled_time, status, confirmed_by_staff_id, created_by_staff_id")
      .eq("status", "confirmed")
      .lte("requested_date", todayStr)
      .order("requested_date", { ascending: true })
      .limit(200),
    (supabase as any)
      .from("clients")
      .select("id", { count: "exact", head: true })
      .is("deleted_at", null),
    (supabase as any)
      .from("pets")
      .select("id", { count: "exact", head: true }),
    /* Appointments per day for the chart. Cancelled visits are left out. */
    (supabase as any)
      .from("appointments")
      .select("requested_date, status")
      .gte("requested_date", dayList[0])
      .lte("requested_date", todayStr)
      .in("status", COUNTS_TODAY),
    /* Completed visits this month, to split billed revenue by service. */
    (supabase as any)
      .from("appointments")
      .select("id, service")
      .eq("status", "completed")
      .gte("requested_date", monthStart)
      .lte("requested_date", todayStr)
      .limit(1000),
    sumPayments(),
  ]);

  /* Supabase returns { data: null, error } instead of throwing. Without this
     check a failed query would show as zero. */
  const failed = [readyRes, ownersRes, petsRes, dailyRes, monthRes].find((r: any) => r.error);
  if (failed) throw failed.error;

  const readyAppts: any[] = (readyRes.data || []).sort(
    (a: any, b: any) =>
      (a.requested_date ?? "").localeCompare(b.requested_date ?? "") ||
      timeToMinutes(a.scheduled_time) - timeToMinutes(b.scheduled_time)
  );

  const counts: Record<string, number> = {};
  (dailyRes.data || []).forEach((r: any) => {
    const day = String(r.requested_date || "").slice(0, 10);
    counts[day] = (counts[day] ?? 0) + 1;
  });
  const daily = dayList.map((iso) => ({ iso, count: counts[iso] ?? 0 }));

  /* Billed amount per service this month. Each invoice line counts under its
     own service name, so a visit with five services splits across them. */
  const monthAppts: any[] = monthRes.data || [];
  const monthIds = monthAppts.map((a) => a.id);
  const invoiceIds: string[] = [];
  for (let i = 0; i < monthIds.length; i += 100) {
    const { data: invs, error } = await (supabase as any)
      .from("invoices")
      .select("id")
      .in("appointment_id", monthIds.slice(i, i + 100));
    if (error) throw error;
    (invs || []).forEach((inv: any) => invoiceIds.push(inv.id));
  }
  const byService: Record<string, number> = {};
  for (let i = 0; i < invoiceIds.length; i += 100) {
    const batch = invoiceIds.slice(i, i + 100);
    /* The database returns at most 1,000 rows per request, so read every page. */
    for (let from = 0; ; from += 1000) {
      const { data: items, error } = await (supabase as any)
        .from("invoice_items")
        .select("id, service_name, subtotal")
        .in("invoice_id", batch)
        .order("id", { ascending: true })
        .range(from, from + 999);
      if (error) throw error;
      (items || []).forEach((it: any) => {
        const name = String(it.service_name || "").trim() || "Unspecified";
        byService[name] = (byService[name] ?? 0) + Number(it.subtotal || 0);
      });
      if (!items || items.length < 1000) break;
    }
  }
  const serviceRevenue = Object.entries(byService)
    .map(([service, amount]) => ({ service, amount }))
    .filter((s) => s.amount > 0)
    .sort((a, b) => b.amount - a.amount);

  /* Current pet photo, age and gender: appointment snapshots can be empty or stale. */
  const petPhotos: Record<string, string> = {};
  const petProfiles: Record<string, { age: number | null; gender: string | null }> = {};
  const petIds = Array.from(new Set(readyAppts.map((a: any) => a.pet_id).filter(Boolean))) as string[];
  for (let i = 0; i < petIds.length; i += 100) {
    const { data: pets, error } = await (supabase as any)
      .from("pets").select("id, photo_url, age, gender").in("id", petIds.slice(i, i + 100));
    if (error) throw error;
    (pets || []).forEach((p: any) => {
      if (p.photo_url) petPhotos[p.id] = p.photo_url;
      petProfiles[p.id] = { age: p.age ?? null, gender: p.gender ?? null };
    });
  }

  return {
    readyAppts,
    petPhotos,
    petProfiles,
    totalRevenue,
    ownersCount: ownersRes.count ?? 0,
    petsCount: petsRes.count ?? 0,
    daily,
    serviceRevenue,
    monthLabel: new Date().toLocaleDateString("en-US", { month: "long", year: "numeric" }),
  };
}

/* Completed visits with no invoice: care delivered that nobody has charged for. */
async function fetchUnbilled() {
  const { data: completed, error: apptErr } = await (supabase as any)
    .from("appointments")
    .select("id, pet_name")
    .eq("status", "completed")
    .order("requested_date", { ascending: false })
    .limit(50);
  if (apptErr) throw apptErr;
  const ids = (completed || []).map((a: any) => a.id);
  if (ids.length === 0) return [];
  const { data: invoices, error: invErr } = await (supabase as any)
    .from("invoices").select("appointment_id").in("appointment_id", ids);
  if (invErr) throw invErr;
  const billed = new Set((invoices || []).map((i: any) => i.appointment_id));
  return (completed || []).filter((a: any) => !billed.has(a.id));
}

/* Items that need reordering: Out plus Low, in Pet Essentials (products) and
   Supplies (inventory). Same rule as the Inventory screen: stock of 10 or
   fewer. Keep LOW_STOCK_THRESHOLD equal to the one in Inventory.tsx. */
const LOW_STOCK_THRESHOLD = 10;
async function fetchLowStockCount() {
  const [products, supplies] = await Promise.all([fetchProducts(), fetchInventory()]);
  return [...products, ...supplies].filter(
    (i: any) => Number(i.stock ?? 0) <= LOW_STOCK_THRESHOLD
  ).length;
}

/* A separate figure card: label with an icon, a big value and a caption.
   With `to` it links to the screen it summarises. `tone` marks something to
   act on: a small dot beside the label and the number's colour. */
function StatCard({
  label, value, caption, to, icon: Icon, tone, loading = false,
}: {
  label: string; value: string; caption: string; to?: string; icon: LucideIcon;
  tone?: "warn" | "danger"; loading?: boolean;
}) {
  const dot = tone === "danger" ? "bg-[hsl(12_58%_46%)]" : tone === "warn" ? "bg-[hsl(40_75%_48%)]" : "";
  const numberCls = tone === "danger"
    ? "text-[hsl(12_58%_36%)]"
    : tone === "warn"
      ? "text-[hsl(40_70%_30%)]"
      : "text-[hsl(var(--foreground))]";
  const base = "flex min-w-0 flex-col gap-2 rounded-xl border border-[hsl(var(--border))] bg-white p-5 sm:p-6";

  if (loading) {
    return (
      <div role="status" aria-busy="true" className={base}>
        <span className="sr-only">Loading {label}</span>
        <span aria-hidden="true" className="flex items-center justify-between gap-2 text-[13px] font-semibold text-[hsl(var(--muted-foreground))]">
          <span className="min-w-0 break-words leading-snug">{label}</span><Icon size={16} className="shrink-0" />
        </span>
        <Bar className="h-[32px] w-20 rounded-xl" />
        <Bar className="h-3.5 w-28" />
      </div>
    );
  }

  const body = (
    <>
      <span className="flex items-center justify-between gap-2 text-[13px] font-semibold text-[hsl(var(--muted-foreground))]">
        <span className="flex min-w-0 items-center gap-2">
          {dot && <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />}
          <span className="min-w-0 break-words leading-snug">{label}</span>
        </span>
        <Icon size={16} aria-hidden="true" className="shrink-0 text-[hsl(var(--muted-foreground)/.7)]" />
      </span>
      <span
        className={`block min-w-0 break-words font-bold leading-[1.1] tracking-[-.02em] tabular-nums ${
          value.length > 9 ? "text-[24px]" : value.length > 7 ? "text-[28px]" : "text-[32px]"
        } ${numberCls}`}
      >
        {value}
      </span>
      <span className="flex min-w-0 items-start gap-0.5 text-[12.5px] leading-snug text-[hsl(var(--muted-foreground))]">
        <span className="min-w-0 break-words">{caption}</span>
        {to && <ChevronRight size={13} strokeWidth={2.5} aria-hidden="true" className="mt-0.5 shrink-0" />}
      </span>
    </>
  );

  return to ? (
    <Link to={to} className={`${base} transition hover:bg-[hsl(var(--muted)/.45)] ${FOCUS_RING}`}>{body}</Link>
  ) : (
    <div className={base}>{body}</div>
  );
}

export default function Dashboard() {
  const {
    data, isLoading: dashLoading, isError, refetch,
  } = useQuery({
    queryKey: ["dashboard-data"], queryFn: fetchDashboard, refetchInterval: REFRESH_MS,
  });
  const { data: unbilled = [] } = useQuery({
    queryKey: ["unbilled"], queryFn: fetchUnbilled, refetchInterval: REFRESH_MS,
  });
  /* Kept separate from the main dashboard query: if the inventory table
     can't be read, only the Low stock card shows "—" and the rest of the
     page still loads. */
  const lowStockQuery = useQuery({
    queryKey: ["low-stock-count"], queryFn: fetchLowStockCount, refetchInterval: REFRESH_MS,
  });
  const lowStockCount = lowStockQuery.data ?? 0;

  /* Names and job titles for the Staff column. */
  const { data: staffDirectory = [], isLoading: staffLoading } = useQuery({
    queryKey: ["staff-directory"],
    queryFn: fetchStaffDirectory,
  });
  /* The table waits for the staff names too, so rows don't flash "Unknown staff". */
  const isLoading = dashLoading || staffLoading;

  const staffMap = useMemo(
    () => Object.fromEntries(staffDirectory.map((s) => [s.id, staffDisplayName(s)])),
    [staffDirectory]
  );
  const jobMap = useMemo(
    () => Object.fromEntries(
      staffDirectory.map((s) => [s.id, [s.job_title, s.secondary_title].filter(Boolean).join(" · ")])
    ),
    [staffDirectory]
  );

  const [readyPage, setReadyPage] = useState(1);

  const readyAll = data?.readyAppts ?? [];
  const readyTotalPages = Math.max(1, Math.ceil(readyAll.length / WIDGET_PAGE_SIZE));
  const readyCurrentPage = Math.min(readyPage, readyTotalPages);
  const readyRows = readyAll.slice(
    (readyCurrentPage - 1) * WIDGET_PAGE_SIZE, readyCurrentPage * WIDGET_PAGE_SIZE
  );

  const dailyTotal = (data?.daily ?? []).reduce((s, d) => s + d.count, 0);

  const attribution = (row: any) => {
    const id = row.confirmed_by_staff_id || row.created_by_staff_id;
    const name = id ? staffMap[id] : "";
    if (!name) return null;
    return { label: row.confirmed_by_staff_id ? "Confirmed by" : "Added by", name };
  };

  /* True when the first load failed and there is nothing to show yet. */
  const failedWithNoData = isError && !data;

  const todayLabel = new Date().toLocaleDateString("en-PH", {
    weekday: "long", month: "long", day: "numeric",
  });

  const sectionHead = "flex flex-wrap items-center gap-4 px-5 py-4";
  const sectionLink = `ml-auto inline-flex shrink-0 items-center gap-1 rounded-md px-1 py-2 text-[14px] font-bold text-[hsl(var(--primary))] hover:underline ${FOCUS_RING}`;
  const footer = "flex flex-wrap items-center justify-between gap-3 border-t border-[hsl(var(--border)/.7)] px-5 py-3.5";

  return (
    <AdminLayout
      title="Overview"
      subtitle={todayLabel}
    >
      <div className="mx-auto w-full max-w-[1440px] space-y-6 px-5 pb-8 sm:px-8 lg:px-10">
        {isError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-[hsl(12_58%_42%)] bg-[hsl(12_58%_96%)] px-4 py-3.5"
          >
            <p className="text-[14px] font-bold text-[hsl(12_58%_32%)]">
              The dashboard couldn&apos;t load. Figures may be missing or out of date.
            </p>
            <button
              type="button"
              onClick={() => refetch()}
              className={`h-10 rounded-[10px] border-[1.5px] border-[hsl(var(--primary))] px-5 text-[14px] font-bold text-[hsl(var(--primary))] transition hover:bg-[hsl(var(--muted))] ${FOCUS_RING}`}
            >
              Try again
            </button>
          </div>
        )}

        {unbilled.length > 0 && (
          <Link
            to="/appointments"
            className={`flex items-start gap-3 rounded-[10px] border border-[hsl(40_55%_75%)] bg-[hsl(40_70%_93%)] px-4 py-3 text-[hsl(40_70%_26%)] transition hover:bg-[hsl(40_70%_90%)] ${FOCUS_RING}`}
          >
            <AlertTriangle size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-[14px] font-bold">
                {unbilled.length} completed {unbilled.length === 1 ? "visit hasn't" : "visits haven't"} been billed
              </p>
              <p className="text-[13px]">
                {unbilled.slice(0, 3).map((a: any) => a.pet_name).join(", ")}
                {unbilled.length > 3 && ` and ${unbilled.length - 3} more`}
              </p>
            </div>
            <ChevronRight size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
          </Link>
        )}

        {/* ── Key figures: separate cards, not a joined strip ── */}
        <section aria-label="Key figures" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            label="Service payments"
            icon={CreditCard}
            loading={dashLoading}
            value={data ? pesoShort(data.totalRevenue) : "—"}
            caption="Received to date, services only"
            to="/billing"
          />
          <StatCard
            label="Low stock"
            icon={Package}
            loading={lowStockQuery.isLoading}
            value={lowStockQuery.isError ? "—" : String(lowStockCount)}
            caption={lowStockQuery.isError ? "Couldn't read inventory" : "Items below reorder level"}
            to="/inventory"
            tone={!lowStockQuery.isError && lowStockCount > 0 ? "danger" : undefined}
          />
          <StatCard
            label="Pet owners"
            icon={Users}
            loading={dashLoading}
            value={data ? String(data.ownersCount) : "—"}
            caption="Registered clients"
          />
          <StatCard
            label="Pets registered"
            icon={PawPrint}
            loading={dashLoading}
            value={data ? String(data.petsCount) : "—"}
            caption="Across all owners"
          />
        </section>

        {/* ── Charts ── */}
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <section className={PANEL} aria-labelledby="appts-chart-title">
            <div className={sectionHead}>
              <div>
                <h2 id="appts-chart-title" className="text-[17px] font-extrabold leading-6">Appointments, last {CHART_DAYS} days</h2>
                <p className="text-[13px] text-[hsl(var(--muted-foreground))]">
                  {data ? `${dailyTotal} in total · today highlighted` : "Cancelled visits not counted"}
                </p>
              </div>
            </div>
            {isLoading ? (
              <ChartSkeleton />
            ) : failedWithNoData ? (
              <LoadFailed what="the appointments chart" />
            ) : dailyTotal === 0 ? (
              <div className="px-5 pb-8 pt-4 text-center">
                <p className="text-[15px] font-bold">No appointments in this period</p>
                <p className="mt-1 text-[14px] text-[hsl(var(--muted-foreground))]">The chart fills in as visits are booked.</p>
              </div>
            ) : (
              <div className="px-5 pb-5"><AppointmentsChart days={data!.daily} /></div>
            )}
          </section>

          <section className={PANEL} aria-labelledby="revenue-chart-title">
            <div className={sectionHead}>
              <div>
                <h2 id="revenue-chart-title" className="text-[17px] font-extrabold leading-6">Revenue by service</h2>
                <p className="text-[13px] text-[hsl(var(--muted-foreground))]">{data ? `${data.monthLabel}, billed services` : "This month"}</p>
              </div>
            </div>
            {isLoading ? (
              <ChartSkeleton />
            ) : failedWithNoData ? (
              <LoadFailed what="revenue by service" />
            ) : data!.serviceRevenue.length === 0 ? (
              <div className="px-5 pb-8 pt-4 text-center">
                <p className="text-[15px] font-bold">No billed visits this month</p>
                <p className="mt-1 text-[14px] text-[hsl(var(--muted-foreground))]">Completed and billed visits appear here.</p>
              </div>
            ) : (
              <div className="px-5 pb-5"><RevenueDonut items={data!.serviceRevenue} /></div>
            )}
          </section>
        </div>

        {/* ── Ready to bill and complete ── */}
        <section className={PANEL} aria-labelledby="ready-title">
          <div className={sectionHead}>
            <div>
              <h2 id="ready-title" className="text-[17px] font-extrabold leading-6">Ready to bill and complete</h2>
              <p className="text-[13px] text-[hsl(var(--muted-foreground))]">Confirmed visits dated today or earlier that are not completed yet</p>
            </div>
            <Link to="/appointments" className={sectionLink}>
              View all <ChevronRight size={14} aria-hidden="true" />
            </Link>
          </div>
          {isLoading ? (
            <TableSkeleton heads={["Date & Time", "Patient", "Owner", "Service", "Staff", "Status", ""]} />
          ) : failedWithNoData ? (
            <LoadFailed what="visits to bill" />
          ) : readyAll.length === 0 ? (
            <div className="p-14 text-center">
              <Check className="mx-auto text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
              <p className="mt-3 text-[15px] font-bold">Nothing waiting to be billed</p>
              <p className="mx-auto mt-1 max-w-sm text-[14px] text-[hsl(var(--muted-foreground))]">
                Confirmed visits appear here once their date arrives.
              </p>
            </div>
          ) : (
            <>
              <div aria-hidden="true" className={`${TABLE_HEAD} ${ROW_COLS}`}>
                <span>Date &amp; Time</span>
                <span>Patient</span>
                <span>Owner</span>
                <span>Service</span>
                <span>Staff</span>
                <span>Status</span>
                <span />
              </div>
              {readyRows.map((row: any) => {
                const staff = assignedStaffLabel(row, staffMap);
                const job = row.assigned_staff_id ? jobMap[row.assigned_staff_id] : row.assigned_staff_role;
                const pet = row.pet_id ? data?.petProfiles?.[row.pet_id] : undefined;
                return (
                  <div key={row.id} className={`${ROW_BASE} ${ROW_COLS}`}>
                    <div className="flex min-w-0 items-center justify-between gap-2 lg:block">
                      <DateTimeCell time={row.scheduled_time} date={row.requested_date} />
                      <span className="min-w-0 lg:hidden"><StatusCell status={row.status} attribution={attribution(row)} /></span>
                    </div>
                    <PatientCell
                      name={row.pet_name}
                      species={row.pet_species}
                      age={row.pet_age ?? pet?.age}
                      gender={row.pet_gender ?? pet?.gender}
                      photo={row.pet_id ? data?.petPhotos?.[row.pet_id] : undefined}
                    />
                    <p className="min-w-0 break-words text-[14px] font-semibold leading-snug">{titleCase(row.client_name)}</p>
                    <p className="min-w-0 break-words text-[14px] font-bold leading-snug" title={row.service}>
                      {serviceLines(row.service).map((line) => <span key={line} className="block">{line}</span>)}
                    </p>
                    <div className="min-w-0">
                      <p
                        title={[staff, job].filter(Boolean).join(" · ") || "No staff assigned"}
                        className={`break-words text-[12.5px] leading-snug ${
                          staff ? "" : "font-bold text-[hsl(40_70%_30%)]"
                        }`}
                      >
                        {staff || "Unassigned"}
                      </p>
                      {job && <p className="break-words text-[12px] leading-snug text-[hsl(var(--muted-foreground))]">{job}</p>}
                    </div>
                    <div className="hidden min-w-0 lg:block">
                      <StatusCell status={row.status} attribution={attribution(row)} />
                    </div>
                    <div className="lg:justify-self-end">
                      <Link
                        to="/appointments"
                        aria-label={`Bill and complete ${row.pet_name || "this visit"}`}
                        className={`inline-flex h-11 items-center whitespace-nowrap rounded-xl border-[1.5px] border-[hsl(var(--primary))] bg-white px-4 text-[14px] font-bold text-[hsl(var(--primary))] transition hover:bg-[hsl(var(--primary))] hover:text-[hsl(var(--primary-foreground))] ${FOCUS_RING}`}
                      >
                        Bill / Complete
                      </Link>
                    </div>
                  </div>
                );
              })}
              <div className={footer}>
                <p className="text-[13px] text-[hsl(var(--muted-foreground))]">{readyAll.length} waiting</p>
                <Pager page={readyCurrentPage} totalPages={readyTotalPages} onChange={setReadyPage} />
              </div>
            </>
          )}
        </section>
      </div>
    </AdminLayout>
  );
}
