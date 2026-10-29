import { useEffect, useMemo, useRef, useState } from "react";
import AdminLayout from "@/components/AdminLayout";
import { NotificationBell } from "@/components/NotificationBell";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { fetchStaffDirectory, staffDisplayName } from "@/api/appointments";
import jsPDF from "jspdf";
// jspdf-autotable v4+ no longer patches autoTable onto the jsPDF
// instance — it must be imported and called as a function.
import autoTable from "jspdf-autotable";
// xlsx-js-style is SheetJS with cell styles (fills, bold, borders) and frozen
// panes switched on. Same API as "xlsx". Install: npm i xlsx-js-style
import * as XLSX from "xlsx-js-style";
import { toast } from "sonner";
import { useAdminStore } from "@/store/adminStore";
import {
  Download, CreditCard, ChevronLeft, ChevronRight,
  Package, FileSpreadsheet, FileText, ChevronDown, Loader2, Wallet, TrendingUp, AlertTriangle,
  type LucideIcon,
} from "lucide-react";

/* ₱610, ₱387.78, ₱1,465 — two decimals only when there is a fractional part.
   Used for every amount on screen (cards and lists), same as Inventory.
   The exports keep their own fixed two-decimal format (phpMoney / MONEY). */
const peso = (n: number) => {
  const r = Math.round(Number(n) * 100) / 100;
  return "₱" + r.toLocaleString("en-PH", { minimumFractionDigits: r % 1 ? 2 : 0, maximumFractionDigits: 2 });
};

/* Local date parts — toISOString() converts to UTC, which shifts the
   range start a day earlier at UTC+8. */
function toISO(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/* "Today" is the clinic's today (Philippines), not whatever the browser's
   clock says, so the presets and the queries always agree on what day it is.
   clinicNow() is that day at local midnight, ready for date maths. */
const clinicToday = () =>
  new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });
const clinicNow = () => new Date(`${clinicToday()}T00:00:00`);

/* The clinic's day, re-checked every minute. A Reports page left open past
   midnight then moves on to the new day by itself instead of staying on
   yesterday's dates. */
function useClinicToday() {
  const [day, setDay] = useState(clinicToday);
  useEffect(() => {
    const t = setInterval(() => setDay(clinicToday()), 60_000);
    return () => clearInterval(t);
  }, []);
  return day;
}

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + n);
  return toISO(d);
};
const daysBetween = (a: string, b: string) =>
  Math.round((new Date(`${b}T00:00:00`).getTime() - new Date(`${a}T00:00:00`).getTime()) / 86400000);

/* The longest range the calendar allows (about 12 months). Keeps the page
   fast and the exports a sensible size. */
const MAX_RANGE_DAYS = 366;

/* A database timestamp as the clinic's day and time (Philippines), whatever
   timezone the computer doing the export is set to. */
const localDay = (iso: string) =>
  new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });
const localTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" });

function fmtDisplay(d: string) {
  return new Date(d + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

const CLINIC_TZ_OFFSET = "+08:00";

const rangeFrom = (d: string) => `${d}T00:00:00${CLINIC_TZ_OFFSET}`;
/* Exclusive end: midnight at the start of the day AFTER the last day, so a
   sale at 11:59:59.9 PM on the last day is still counted. */
const rangeBefore = (d: string) => {
  const n = new Date(`${d}T00:00:00`);
  n.setDate(n.getDate() + 1);
  return `${toISO(n)}T00:00:00${CLINIC_TZ_OFFSET}`;
};

/* Supabase returns at most 1,000 rows per request, so a long period used to
   drop everything after the first 1,000 sales or payments and the totals came
   out too low. This reads every page. */
async function fetchAllRows(build: () => any): Promise<any[]> {
  const PAGE = 1000;
  const rows: any[] = [];
  for (let start = 0; ; start += PAGE) {
    const { data, error } = await build().order("id", { ascending: true }).range(start, start + PAGE - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return rows;
}

async function fetchProductRows(ids: string[], columns: string): Promise<any[]> {
  const out: any[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await (supabase as any).from("products").select(columns).in("id", ids.slice(i, i + 100));
    if (error) throw error;
    out.push(...(data || []));
  }
  return out;
}

async function fetchHeadline(startDate: string, endDate: string) {
  const from = rangeFrom(startDate);
  const to = rangeBefore(endDate);
  const [payments, sales] = await Promise.all([
    fetchAllRows(() => (supabase as any).from("payments").select("id, amount").gte("paid_at", from).lt("paid_at", to)),
    fetchAllRows(() => (supabase as any).from("product_sales").select("id, total_amount, product_id, quantity").gte("sold_at", from).lt("sold_at", to)),
  ]);
  const serviceRevenue = payments.reduce((s: number, p: any) => s + Number(p.amount || 0), 0);
  const productSales = sales.reduce((s: number, r: any) => s + Number(r.total_amount || 0), 0);
  // Cost of the products actually sold in the period.
  const productIds = [...new Set(sales.map((r: any) => r.product_id).filter(Boolean))] as string[];
  const costMap: Record<string, number> = {};
  (await fetchProductRows(productIds, "id, cost_price")).forEach((p: any) => { costMap[p.id] = Number(p.cost_price || 0); });
  const productCost = sales.reduce(
    (s: number, r: any) => s + (costMap[r.product_id] || 0) * (r.quantity || 1), 0
  );
  // Sold products with no cost price count as zero cost, which overstates profit.
  const missingCost =
    productIds.filter((id) => !(costMap[id] > 0)).length + (sales.some((r: any) => !r.product_id) ? 1 : 0);
  return {
    serviceRevenue,
    productSales,
    productCost,
    grossProfit: productSales - productCost,
    margin: productSales > 0 ? Math.round(((productSales - productCost) / productSales) * 1000) / 10 : 0,
    salesCount: sales.length,
    hasCostData: productCost > 0,
    missingCost,
  };
}

/* Total revenue (payments received + Pet Essentials sales) for each block of
   days in a period, for the trend chart. Block 0 starts on the first day. */
async function fetchRevenueTrend(startDate: string, endDate: string, blockDays: number): Promise<number[]> {
  const from = rangeFrom(startDate);
  const to = rangeBefore(endDate);
  const [payments, sales] = await Promise.all([
    fetchAllRows(() => (supabase as any).from("payments").select("id, amount, paid_at").gte("paid_at", from).lt("paid_at", to)),
    fetchAllRows(() => (supabase as any).from("product_sales").select("id, total_amount, sold_at").gte("sold_at", from).lt("sold_at", to)),
  ]);
  const blocks = Math.ceil((daysBetween(startDate, endDate) + 1) / blockDays);
  const totals: number[] = Array.from({ length: blocks }, () => 0);
  const add = (iso: string, amount: number) => {
    const i = Math.floor(daysBetween(startDate, localDay(iso)) / blockDays);
    if (i >= 0 && i < blocks) totals[i] += amount;
  };
  payments.forEach((p: any) => add(p.paid_at, Number(p.amount || 0)));
  sales.forEach((s: any) => add(s.sold_at, Number(s.total_amount || 0)));
  return totals.map((v) => Math.round(v * 100) / 100);
}

async function fetchTopProducts(startDate: string, endDate: string) {
  const rows = await fetchAllRows(() =>
    (supabase as any)
      .from("product_sales")
      .select("id, product_id, product_name, quantity, total_amount")
      .gte("sold_at", rangeFrom(startDate))
      .lt("sold_at", rangeBefore(endDate))
  );
  const ids = [...new Set(rows.map((r: any) => r.product_id).filter(Boolean))] as string[];
  const catMap: Record<string, string> = {};
  (await fetchProductRows(ids, "id, category")).forEach((p: any) => { catMap[p.id] = p.category || ""; });
  const grouped: Record<string, { key: string; name: string; category: string; units: number; revenue: number; sales: number }> = {};
  rows.forEach((row: any) => {
    const key = row.product_id || row.product_name;
    const g = grouped[key] ||= { key, name: row.product_name, category: catMap[row.product_id] || "", units: 0, revenue: 0, sales: 0 };
    g.units += Number(row.quantity || 0);
    g.revenue += Number(row.total_amount || 0);
    g.sales += 1;
  });
  return Object.values(grouped).sort((a, b) => b.units - a.units || b.revenue - a.revenue);
}

/* Services performed, from invoices paid in the period. Same source as the
   Services table in the PDF and Excel, so the screen and the exports agree. */
async function fetchServiceRevenue(startDate: string, endDate: string) {
  const invoices = await fetchAllRows(() =>
    (supabase as any).from("invoices").select("id")
      .gte("paid_at", rangeFrom(startDate)).lt("paid_at", rangeBefore(endDate))
  );
  const ids = invoices.map((i: any) => i.id);
  const groups: Record<string, { name: string; count: number; revenue: number }> = {};
  for (let i = 0; i < ids.length; i += 150) {
    const items = await fetchAllRows(() =>
      (supabase as any).from("invoice_items").select("id, service_name, quantity, subtotal")
        .in("invoice_id", ids.slice(i, i + 150))
    );
    items.forEach((it: any) => {
      const g = groups[it.service_name] ||= { name: it.service_name, count: 0, revenue: 0 };
      g.count += Number(it.quantity || 0);
      g.revenue += Number(it.subtotal || 0);
    });
  }
  return Object.values(groups).sort((a, b) => b.revenue - a.revenue);
}

/* Sales by category is product sales only, grouped by each product's own
   category, so its total always equals the Product sales card. A sale whose
   product has since been deleted still counts, under "Uncategorised". */
async function fetchCategorySales(startDate: string, endDate: string): Promise<[string, number][]> {
  const rows = await fetchAllRows(() =>
    (supabase as any)
      .from("product_sales")
      .select("id, product_id, total_amount")
      .gte("sold_at", rangeFrom(startDate))
      .lt("sold_at", rangeBefore(endDate))
  );
  const ids = [...new Set(rows.map((r: any) => r.product_id).filter(Boolean))] as string[];
  const catMap: Record<string, string> = {};
  (await fetchProductRows(ids, "id, category")).forEach((p: any) => { catMap[p.id] = p.category || ""; });
  const totals: Record<string, number> = {};
  rows.forEach((r: any) => {
    const cat = (r.product_id && catMap[r.product_id]) || UNCATEGORISED;
    totals[cat] = (totals[cat] || 0) + Number(r.total_amount || 0);
  });
  return Object.entries(totals).sort(([an, a], [bn, b]) =>
    an === UNCATEGORISED ? 1 : bn === UNCATEGORISED ? -1 : b - a
  );
}

/* The period tabs. "This month" is the default: billing and closing the
   books are monthly. Every range ends today, so the comparison with the
   previous period of the same length is always like for like. */
const RANGES: Record<string, () => { from: string; to: string }> = {
  Today: () => {
    const t = clinicToday();
    return { from: t, to: t };
  },
  "Last 7 days": () => {
    const t = clinicToday();
    return { from: addDays(t, -6), to: t };
  },
  "This month": () => {
    const n = clinicNow();
    return { from: toISO(new Date(n.getFullYear(), n.getMonth(), 1)), to: toISO(n) };
  },
  "Last 30 days": () => {
    const t = clinicToday();
    return { from: addDays(t, -29), to: t };
  },
  // This month and the two before it, whole calendar months.
  "Last 3 months": () => {
    const n = clinicNow();
    return { from: toISO(new Date(n.getFullYear(), n.getMonth() - 2, 1)), to: toISO(n) };
  },
  "This year": () => {
    const n = clinicNow();
    return { from: toISO(new Date(n.getFullYear(), 0, 1)), to: toISO(n) };
  },
};

/* Each category keeps its own colour everywhere: its slice in the category
   donut and the bar of every product in Most purchased, so staff learn them
   once. None of these are the navy or gold of the page theme, so a slice is
   never mistaken for part of the interface. */
const UNCATEGORISED = "Uncategorised";
const CATEGORY_COLORS: Record<string, string> = {
  "Grooming & Hygiene": "#0F766E",
  "Vitamins & Supplements": "#7C5CC4",
  "Flea, Tick & Deworming": "#D1583B",
  "Pet Food": "#3F8FCB",
  "Dental Care": "#C2578F",
  "Treats & Enrichment": "#5B9A3C",
  "Accessories & Essentials": "#6B7A90",
  [UNCATEGORISED]: "#B9B7AA",
};
// Categories the clinic adds later get a steady colour of their own.
const EXTRA_COLORS = ["#2E8B57", "#B5476B", "#8C5A3C", "#4A7FA8"];
function categoryColor(name: string) {
  if (CATEGORY_COLORS[name]) return CATEGORY_COLORS[name];
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return EXTRA_COLORS[h % EXTRA_COLORS.length];
}
const hexToRgb = (hex: string): [number, number, number] =>
  [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];

/* Revenue by service: each service keeps the colour of its place in the
   revenue ranking (1st blue, 2nd teal, ...), so it stays the same when the
   list is re-sorted. Not the navy or gold of the page theme. */
const SERVICE_COLORS = ["#3D8FDB", "#1F8A7D", "#7E5BC4", "#C0578F", "#D9692A", "#5B9A3C", "#6B7A90", "#B5476B"];
const SERVICE_ACCENT = "#1F6FB8";

/* Whole-number shares that always add up to exactly 100 (largest remainder). */
function sharePercents(values: number[]): number[] {
  const total = values.reduce((s, v) => s + v, 0);
  if (total <= 0) return values.map(() => 0);
  const raw = values.map((v) => (v / total) * 100);
  const out = raw.map(Math.floor);
  let left = 100 - out.reduce((s, v) => s + v, 0);
  const order = raw.map((r, i) => [r - out[i], i] as const).sort((a, b) => b[0] - a[0]);
  for (let k = 0; k < left; k++) out[order[k % order.length][1]]++;
  return out;
}

/* How this period compares with the one before it. Returns null when there
   is nothing to compare against, so the card simply shows no change line. */
type Delta = { text: string; short: string; dir: "up" | "down" | "flat" };
function compare(current: number, previous: number | undefined): Delta | null {
  if (previous === undefined) return null;
  if (previous === 0 && current === 0) return { text: "Nothing in either period", short: "No change", dir: "flat" };
  if (previous === 0) return { text: "Nothing in the previous period, so there is nothing to compare with", short: "New", dir: "up" };
  // Divide by the size of the previous value so a negative previous
  // (a loss) still points the right way.
  const pct = Math.round(((current - previous) / Math.abs(previous)) * 100);
  if (pct === 0) return { text: "Same as the previous period", short: "0%", dir: "flat" };
  return { text: `${Math.abs(pct)}% ${pct > 0 ? "higher" : "lower"} than the previous period`, short: `${Math.abs(pct)}%`, dir: pct > 0 ? "up" : "down" };
}

/* The change in one service's revenue, in pesos, against the previous period. */
function serviceChange(current: number, previous: number | undefined): { text: string; cls: string; sr: string } {
  if (previous === undefined) return { text: "New", cls: "text-[hsl(var(--muted-foreground))]", sr: "Not billed in the previous period" };
  const diff = Math.round((current - previous) * 100) / 100;
  if (diff === 0) return { text: "No change", cls: "text-[hsl(var(--muted-foreground))]", sr: "Same as the previous period" };
  return diff > 0
    ? { text: `▲ ${peso(diff)}`, cls: "text-[hsl(152_55%_26%)]", sr: "Higher than the previous period" }
    : { text: `▼ ${peso(-diff)}`, cls: "text-[hsl(15_60%_36%)]", sr: "Lower than the previous period" };
}

const LEGEND_GRID = "grid grid-cols-[12px_minmax(0,1fr)_48px_100px] items-center gap-x-3";

const SERVICES_NOTE =
  "Services performed is based on invoices. Service revenue is based on payments received, so they can differ when an invoice is partly paid.";

async function fetchExportData(startDate: string, endDate: string, detail = false) {
  const from = `${startDate}T00:00:00${CLINIC_TZ_OFFSET}`;
  const to = rangeBefore(endDate);
  const [salesData, invoicesData, clinicRes] = await Promise.all([
    fetchAllRows(() =>
      (supabase as any)
        .from("product_sales")
        .select(detail
          ? "id, product_id, product_name, quantity, total_amount, unit_price, sold_at, sold_by_staff_id"
          : "id, product_id, product_name, quantity, total_amount")
        .gte("sold_at", from).lt("sold_at", to)
    ),
    fetchAllRows(() =>
      (supabase as any).from("invoices")
        .select(detail ? "id, appointment_id, total_amount, paid_at" : "id")
        .gte("paid_at", from).lt("paid_at", to)
    ),
    (supabase as any).from("clinic_settings").select("*").limit(1).maybeSingle(),
  ]);
  const salesRes = { data: salesData };
  const invoicesRes = { data: invoicesData };

  const groups: Record<string, { name: string; productId: string | null; units: number; sales: number; revenue: number }> = {};
  (salesRes.data || []).forEach((row: any) => {
    const key = row.product_id || row.product_name;
    const g = groups[key] ||= { name: row.product_name, productId: row.product_id || null, units: 0, sales: 0, revenue: 0 };
    g.units += Number(row.quantity || 0);
    g.sales += 1;
    g.revenue += Number(row.total_amount || 0);
  });
  const productIds = [...new Set(Object.values(groups).map((g) => g.productId).filter(Boolean))] as string[];
  const costMap: Record<string, number> = {};
  (await fetchProductRows(productIds, "id, cost_price")).forEach((p: any) => {
    costMap[p.id] = Number(p.cost_price || 0);
  });
  const products = Object.values(groups).map((g) => {
    const unitCost = g.productId ? costMap[g.productId] || 0 : 0;
    const cost = unitCost * g.units;
    const profit = g.revenue - cost;
    return {
      name: g.name, units: g.units, sales: g.sales, revenue: g.revenue, cost, profit,
      margin: g.revenue > 0 ? Math.round((profit / g.revenue) * 1000) / 10 : 0,
      hasCost: unitCost > 0,
    };
  });

  const invoiceIds = (invoicesRes.data || []).map((i: any) => i.id);
  const serviceGroups: Record<string, { name: string; count: number; revenue: number }> = {};
  for (let i = 0; i < invoiceIds.length; i += 150) {
    // Read every page: 150 invoices can have more than 1,000 line items.
    const items = await fetchAllRows(() =>
      (supabase as any)
        .from("invoice_items")
        .select("id, service_name, quantity, subtotal")
        .in("invoice_id", invoiceIds.slice(i, i + 150))
    );
    items.forEach((it: any) => {
      const g = serviceGroups[it.service_name] ||= { name: it.service_name, count: 0, revenue: 0 };
      g.count += Number(it.quantity || 0);
      g.revenue += Number(it.subtotal || 0);
    });
  }

  // Row-level detail, only for the Excel export (the PDF stays a summary).
  type InvoiceDetail = { id: string; paidAt: string; patient: string; owner: string; service: string; staff: string; total: number };
  type SaleDetail = { soldAt: string; product: string; qty: number; unitPrice: number; total: number; staff: string };
  let invoiceRows: InvoiceDetail[] = [];
  let saleRows: SaleDetail[] = [];
  if (detail) {
    const staff = await fetchStaffDirectory();
    const staffName = (id?: string | null) => {
      const m = staff.find((x) => x.id === id);
      return m ? staffDisplayName(m) : "";
    };
    const apptIds = [...new Set((invoicesRes.data || []).map((i: any) => i.appointment_id).filter(Boolean))] as string[];
    const apptMap: Record<string, any> = {};
    for (let i = 0; i < apptIds.length; i += 150) {
      const { data, error } = await (supabase as any)
        .from("appointments")
        .select("id, pet_name, client_name, service, assigned_staff_id, assigned_staff_name")
        .in("id", apptIds.slice(i, i + 150));
      if (error) throw error;
      (data || []).forEach((a: any) => { apptMap[a.id] = a; });
    }
    invoiceRows = (invoicesRes.data || [])
      .map((i: any): InvoiceDetail => {
        const a = apptMap[i.appointment_id];
        return {
          id: i.id,
          paidAt: i.paid_at,
          patient: a?.pet_name || "-",
          owner: a?.client_name || "-",
          service: a?.service || "-",
          staff: a
            ? (a.assigned_staff_id ? staffName(a.assigned_staff_id) || "Unknown staff" : a.assigned_staff_name || "")
            : "",
          total: Number(i.total_amount || 0),
        };
      })
      .sort((x: InvoiceDetail, y: InvoiceDetail) => x.paidAt.localeCompare(y.paidAt));
    saleRows = (salesRes.data || [])
      .map((r: any): SaleDetail => ({
        soldAt: r.sold_at,
        product: r.product_name,
        qty: Number(r.quantity || 0),
        unitPrice: Number(r.unit_price || 0),
        total: Number(r.total_amount || 0),
        staff: staffName(r.sold_by_staff_id),
      }))
      .sort((x: SaleDetail, y: SaleDetail) => x.soldAt.localeCompare(y.soldAt));
  }
  return { products, services: Object.values(serviceGroups), clinic: clinicRes.data ?? null, invoiceRows, saleRows };
}

const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--accent))] focus-visible:ring-offset-2 focus-visible:ring-offset-[hsl(var(--background))]";

/* Page look, same as Appointments, Billing and Services: a cream page, a
   serif title, and rounded white panels with a hairline border. */
const SERIF = {
  fontFamily: '"Source Serif 4","Source Serif Pro","Libre Baskerville",Georgia,"Times New Roman",serif',
} as const;
const PANEL = "min-w-0 rounded-2xl border border-[#D6E0DD] bg-white px-5 py-[18px] shadow-[0_1px_2px_rgb(5_31_58/.05),0_10px_28px_-22px_rgb(5_31_58/.35)]";
/* Period tabs: an underline under the chosen one, as on Appointments. */
const SEG_TRACK =
  "flex h-11 max-w-full items-end gap-1 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";
const segTab = (active: boolean) =>
  `-mb-px flex h-11 shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-3.5 text-[15px] transition ${FOCUS_RING} ${
    active
      ? "border-[#B8913A] font-bold text-[#12264F]"
      : "border-transparent font-medium text-[#6B7385] hover:text-[#12264F]"
  }`;
/* The small "By revenue / By times performed" switch on Revenue by service. */
const sortBtn = (active: boolean) =>
  `h-9 rounded-[9px] px-3 text-[13px] font-semibold transition ${FOCUS_RING} ${
    active ? "bg-[#1F6FB8] text-white" : "text-[#5F6B7D] hover:text-[#12264F]"
  }`;
/* Previous / Next, as on the Dashboard. */
const PAGER_BTN =
  `h-10 rounded-full border-[1.5px] border-[hsl(var(--primary))] px-5 text-[14px] font-bold text-[hsl(var(--primary))] transition hover:bg-[hsl(var(--muted))] disabled:opacity-30 ${FOCUS_RING}`;

/* The Export menu, the same as Appointments and Inventory: one button, with
   Excel and PDF inside. */
const MENU_PANEL = "absolute right-0 top-[calc(100%+6px)] z-30 min-w-[200px] rounded-xl border border-[hsl(var(--card-border))] bg-[hsl(var(--card))] p-1.5 shadow-[0_12px_32px_rgb(5_31_66/.18)]";
const MENU_ITEM = `flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[14px] font-semibold text-[hsl(var(--primary))] transition hover:bg-[hsl(var(--muted))] disabled:opacity-50 ${FOCUS_RING}`;

/* Closes a dropdown on an outside click or Escape. */
function useDismiss(open: boolean, close: () => void, ref: React.RefObject<HTMLElement | null >) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close, ref]);
}

function ExportMenu({
  onExcel, onPdf, disabled, busy,
}: {
  onExcel: () => void; onPdf: () => void; disabled: boolean; busy: null | "pdf" | "excel";
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), ref);
  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        title="Download this report"
        aria-haspopup="menu"
        aria-expanded={open}
        className={`inline-flex h-11 items-center justify-center gap-2 whitespace-nowrap rounded-md border border-[#14295A] bg-white px-4 text-[15px] font-bold text-[#14295A] transition hover:bg-[#F7F1E1] disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS_RING}`}
      >
        {busy ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Download size={16} aria-hidden="true" />}
        Export
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && (
        <div role="menu" className={MENU_PANEL}>
          <button role="menuitem" type="button" onClick={() => { setOpen(false); onExcel(); }} className={MENU_ITEM}>
            <FileSpreadsheet size={18} aria-hidden="true" />
            Excel spreadsheet
          </button>
          <button role="menuitem" type="button" onClick={() => { setOpen(false); onPdf(); }} className={MENU_ITEM}>
            <FileText size={18} aria-hidden="true" />
            PDF report
          </button>
        </div>
      )}
    </div>
  );
}

const toLocalISO = toISO;
function safeDate(iso: string | null | undefined, opts: Intl.DateTimeFormatOptions) {
  if (!iso) return "No date";
  const d = new Date(iso + "T00:00:00");
  return Number.isNaN(d.getTime()) ? "No date" : d.toLocaleDateString("en-US", opts);
}

/* One calendar for a date range: tap the first day, then the last day.
   Rules: the last day can't be before the first (tapping an earlier day
   simply restarts the range there), a range is at most about 12 months, and
   days after today are unavailable, since reports only look backwards.
   Quick picks sit on top for ranges the tabs don't already cover.
   It is a dialog: it names itself for screen readers, moves focus inside when
   it opens, keeps Tab inside it, closes on Escape, and returns focus to the
   button that opened it. */
function RangePicker({
  from, to, onChange, open, onOpenChange,
}: {
  from: string; to: string; onChange: (from: string, to: string) => void;
  open: boolean; onOpenChange: (o: boolean) => void;
}) {
  const [anchor, setAnchor] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);
  const todayIso = clinicToday();
  const start = new Date(`${from || todayIso}T00:00:00`);
  const [view, setView] = useState({ y: start.getFullYear(), m: start.getMonth() });
  const monthName = new Date(view.y, view.m, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const lead = (new Date(view.y, view.m, 1).getDay() + 6) % 7;
  const daysIn = new Date(view.y, view.m + 1, 0).getDate();
  const cells: (string | null)[] = [
    ...Array.from({ length: lead }, () => null),
    ...Array.from({ length: daysIn }, (_, i) => toLocalISO(new Date(view.y, view.m, i + 1))),
  ];
  const shift = (n: number) =>
    setView((v) => { const d = new Date(v.y, v.m + n, 1); return { y: d.getFullYear(), m: d.getMonth() }; });
  const close = () => { setAnchor(null); setHover(null); onOpenChange(false); };

  /* Focus goes into the dialog when it opens and back to the trigger when it closes. */
  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      panelRef.current?.querySelector<HTMLElement>("button")?.focus();
    } else if (wasOpen.current) {
      wasOpen.current = false;
      triggerRef.current?.focus();
    }
  }, [open]);

  /* Escape closes; Tab and Shift+Tab loop inside the dialog instead of
     reaching the page behind it. */
  const onDialogKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { e.stopPropagation(); close(); return; }
    if (e.key !== "Tab") return;
    const items = Array.from(panelRef.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? []);
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };

  /* A day can't be picked if it is in the future, or if it would make the
     range longer than the limit. */
  const unavailable = (iso: string) => {
    if (iso > todayIso) return true;
    if (anchor && iso > anchor && daysBetween(anchor, iso) + 1 > MAX_RANGE_DAYS) return true;
    return false;
  };
  const pick = (iso: string) => {
    if (unavailable(iso)) return;
    // First tap, or a tap before the first day: start the range here.
    if (!anchor || iso < anchor) { setAnchor(iso); setHover(null); return; }
    onChange(anchor, iso);
    close();
  };

  const now = clinicNow();
  // The tabs already cover Today, 7 and 30 days, 3 months and this year, so
  // the calendar offers the ranges they don't.
  const presets: { label: string; a: Date; b: Date }[] = [
    { label: "Last month", a: new Date(now.getFullYear(), now.getMonth() - 1, 1), b: new Date(now.getFullYear(), now.getMonth(), 0) },
    { label: "Last 90 days", a: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 89), b: now },
    { label: "Last year", a: new Date(now.getFullYear() - 1, 0, 1), b: new Date(now.getFullYear() - 1, 11, 31) },
  ];
  const a0 = anchor ?? from;
  const b0 = anchor ? (hover && hover >= anchor && !unavailable(hover) ? hover : anchor) : to;
  const lo = a0 < b0 ? a0 : b0;
  const hi = a0 < b0 ? b0 : a0;
  const label = `${safeDate(from, { month: "short", day: "numeric" })} – ${safeDate(to, { month: "short", day: "numeric", year: "numeric" })}`;

  return (
    <div className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => onOpenChange(!open)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Date range"
        className={`relative flex h-11 min-w-[225px] items-center rounded-lg border border-[#D9CBA0] bg-white pl-3.5 pr-9 text-left text-[15px] font-semibold text-[#12264F] transition hover:border-[#14295A] ${FOCUS_RING}`}
      >
        {label}
        <ChevronDown size={16} aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
      </button>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={close}
          onKeyDown={onDialogKeyDown}
        >
          <div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="range-picker-title"
            onClick={(ev) => ev.stopPropagation()}
            className="max-h-[94vh] w-[400px] max-w-full overflow-y-auto rounded-[28px] border border-[hsl(var(--card-border))] bg-[hsl(var(--background))] p-5 shadow-[0_24px_60px_-20px_rgb(5_31_66/.55)]"
          >
            <div className="mb-3 flex items-center justify-between">
              <h3 id="range-picker-title" className="text-[22px] font-bold leading-7 tracking-[-.02em]">Select dates</h3>
              <button type="button" onClick={close} className={`flex h-12 items-center rounded-full px-3 text-[15px] font-bold text-[hsl(var(--primary))] ${FOCUS_RING}`}>Close</button>
            </div>
            <div className="flex flex-wrap gap-2">
              {presets.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => { onChange(toLocalISO(p.a), toLocalISO(p.b)); close(); }}
                  className={`h-10 rounded-full border-[1.5px] border-[hsl(var(--primary))] px-4 text-[14px] font-bold text-[hsl(var(--primary))] transition hover:bg-[hsl(var(--muted))] ${FOCUS_RING}`}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <div className="mt-3 flex items-center justify-between rounded-[20px] border-2 border-[hsl(var(--card-border))] bg-[hsl(var(--card))] px-2 py-2">
              <button type="button" onClick={() => shift(-1)} aria-label="Previous month" className={`flex h-10 w-10 items-center justify-center rounded-[10px] text-[hsl(var(--primary))] hover:bg-[hsl(var(--muted))] ${FOCUS_RING}`}>
                <ChevronLeft size={22} />
              </button>
              <p className="text-[16px] font-bold">{monthName}</p>
              <button type="button" onClick={() => shift(1)} aria-label="Next month" className={`flex h-10 w-10 items-center justify-center rounded-[10px] text-[hsl(var(--primary))] hover:bg-[hsl(var(--muted))] ${FOCUS_RING}`}>
                <ChevronRight size={22} />
              </button>
            </div>
            <div className="mt-2 grid grid-cols-7 text-center text-[13px] font-bold text-[hsl(var(--muted-foreground))]">
              {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((d) => <span key={d} className="py-1.5">{d}</span>)}
            </div>
            <div className="grid grid-cols-7" onMouseLeave={() => setHover(null)}>
              {cells.map((iso, i) => {
                if (!iso) return <span key={`b${i}`} />;
                const edge = iso === lo || iso === hi;
                const inside = iso > lo && iso < hi;
                const blocked = unavailable(iso);
                return (
                  <div
                    key={iso}
                    className={`flex h-9 items-center justify-center ${inside ? "bg-[hsl(var(--muted))]" : ""} ${inside && i % 7 === 0 ? "rounded-l-full" : ""} ${inside && i % 7 === 6 ? "rounded-r-full" : ""} ${iso === lo && hi !== lo ? "rounded-l-full bg-[hsl(var(--muted))]" : ""} ${iso === hi && hi !== lo ? "rounded-r-full bg-[hsl(var(--muted))]" : ""}`}
                  >
                    <button
                      type="button"
                      disabled={blocked}
                      onClick={() => pick(iso)}
                      onMouseEnter={() => anchor && setHover(iso)}
                      aria-pressed={edge}
                      className={`flex h-9 w-9 items-center justify-center rounded-full text-[15px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-30 ${FOCUS_RING} ${
                        edge
                          ? "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                          : `hover:bg-[hsl(var(--muted))] ${iso === todayIso ? "ring-[1.5px] ring-inset ring-[hsl(var(--primary))]" : ""}`
                      }`}
                    >
                      {Number(iso.slice(8))}
                    </button>
                  </div>
                );
              })}
            </div>
            <p className="mt-3 text-[14px] text-[hsl(var(--muted-foreground))]">
              {anchor
                ? "Now pick the last day. It can't be before the first day."
                : "Pick the first day, then the last day. Up to 12 months, and not after today."}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

/* One figure card, the same as the Dashboard's: a label with an icon, a big
   value and a caption. `warn` turns the number and caption amber (cost prices
   missing, so the figure isn't a true profit yet). `delta` is the change line
   against the previous period. */
/* Headline figure, as on Billing: label with an icon top right, serif value, delta chip. */
function StatCard({
  label, value, caption, warn, delta, icon: Icon,
}: {
  label: string; value: string; caption: string; icon: LucideIcon; warn?: boolean; delta?: Delta | null;
}) {
  const chip =
    delta?.dir === "up" ? "bg-[#DFF0E6] text-[#1F5F3C]"
      : delta?.dir === "down" ? "bg-[#F8DCDC] text-[#8A2424]"
      : "bg-[#EEF5F2] text-[#4F6470]";
  const arrow = delta?.dir === "up" ? "▲" : delta?.dir === "down" ? "▼" : "";
  return (
    <div className="flex min-w-0 flex-col rounded-2xl border border-[#D6E0DD] bg-white px-5 py-5 shadow-[0_1px_2px_rgb(5_31_58/.05),0_10px_28px_-22px_rgb(5_31_58/.35)]">
      <span className="flex items-start justify-between gap-2 text-[13px] text-[#4F6470]">
        <span className="min-w-0 break-words leading-snug">{label}</span>
        <Icon size={16} aria-hidden="true" className="shrink-0 text-[#4F6470]/70" />
      </span>
      <span
        className={`mt-3 block min-w-0 break-words text-[28px] font-bold leading-[1.1] tracking-[-.02em] tabular-nums ${warn ? "text-[#6B4710]" : "text-[#061D3A]"}`}
      >
        {value}
      </span>
      {delta && (
        <span
          title={`${delta.text}. The dates are under the period tabs.`}
          className={`mt-2.5 inline-flex w-fit max-w-full items-center gap-1 rounded-full px-2.5 py-0.5 text-[12px] font-bold ${chip}`}
        >
          {arrow && <span aria-hidden="true">{arrow}</span>}
          <span className="min-w-0 break-words">{delta.short}</span>
          <span className="sr-only"> {delta.text}</span>
        </span>
      )}
      <span className={`mt-2 block break-words text-[12.5px] leading-snug ${warn ? "text-[#6B4710]" : "text-[#4F6470]"}`}>
        {caption || "\u00A0"}
      </span>
    </div>
  );
}

function CardHeader({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="mb-4">
      <h2 className="text-[12px] font-bold uppercase tracking-[.08em] text-[#0D4F56]">{title}</h2>
      <p className="mt-0.5 text-[13px] text-[#4F6470]">{subtitle}</p>
    </div>
  );
}

/* Shown inside a card while its data loads, or when loading failed. A failed
   load must never look like an empty period. */
function CardLoading() {
  return (
    <div className="flex justify-center py-14" role="status" aria-live="polite">
      <Loader2 className="h-6 w-6 animate-spin text-[hsl(var(--primary))]" aria-hidden="true" />
      <span className="sr-only">Loading</span>
    </div>
  );
}
function CardError({ what }: { what: string }) {
  return (
    <p role="alert" className="py-14 text-center text-sm text-[hsl(var(--destructive))]">
      Couldn&apos;t load {what}. This is a loading problem, not an empty period. Try again in a moment.
    </p>
  );
}

/* ── Revenue trend: a smooth wave of revenue over the period, with the
   previous period as a dashed line. Plain SVG, no chart library. ── */
const TREND_BLUE = "#3D8FDB";
const TREND_FILL = "#7CB9F0";

/* Rounds up to 1, 2, 5 or 10 times a power of ten, for tidy gridlines. */
function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}
const moneyTick = (v: number) => (v >= 1000 ? `₱${+(v / 1000).toFixed(1)}k` : `₱${v}`);

function TrendChart({
  labels, current, previous, unit,
}: { labels: string[]; current: number[]; previous?: number[]; unit: string }) {
  const n = current.length;
  const all = [...current, ...(previous ?? [])];
  const step = niceMax(Math.max(...all, 0) / 4);
  const yMax = Math.max(step, Math.ceil(Math.max(...all, 0) / step) * step);
  const ticks: number[] = [];
  for (let v = 0; v <= yMax + 0.001; v += step) ticks.push(v);

  const L = 60, R = 780, TOP = 40, BASE = 180;
  const x = (i: number) => 70 + (i * 700) / (n - 1);
  const y = (v: number) => BASE - (v / yMax) * (BASE - TOP);
  const r1 = (v: number) => Math.round(v * 10) / 10;
  const clampY = (v: number) => Math.min(BASE, Math.max(TOP, v));
  /* A smooth curve through the points (Catmull-Rom turned into Béziers). */
  const curve = (vals: number[]) => {
    const p = vals.map((v, i) => [x(i), y(v)] as const);
    let d = `M${r1(p[0][0])},${r1(p[0][1])}`;
    for (let i = 0; i < p.length - 1; i++) {
      const p0 = p[Math.max(i - 1, 0)], p1 = p[i], p2 = p[i + 1], p3 = p[Math.min(i + 2, p.length - 1)];
      d += ` C${r1(p1[0] + (p2[0] - p0[0]) / 6)},${r1(clampY(p1[1] + (p2[1] - p0[1]) / 6))}`
        + ` ${r1(p2[0] - (p3[0] - p1[0]) / 6)},${r1(clampY(p2[1] - (p3[1] - p1[1]) / 6))}`
        + ` ${r1(p2[0])},${r1(p2[1])}`;
    }
    return d;
  };

  const peak = current.indexOf(Math.max(...current));
  const px = x(peak), py = y(current[peak]);
  const tipW = 140;
  const tipX = Math.min(Math.max(px - tipW / 2, 8), 792 - tipW);
  const skip = Math.ceil(n / 8);

  return (
    <svg
      viewBox="0 0 800 214"
      width="100%"
      role="img"
      aria-label={`Revenue by ${unit}. Highest: ${labels[peak]}, ${peso(current[peak])}.`}
    >
      {ticks.map((t) => (
        <g key={t}>
          <line x1={L} x2={R} y1={y(t)} y2={y(t)} stroke={t === 0 ? "#CFC6AE" : "#EFE7D2"} />
          <text x={L - 10} y={y(t) + 4} textAnchor="end" fontSize="12" fill="#5F6B7D">{moneyTick(t)}</text>
        </g>
      ))}
      <path d={`${curve(current)} L${x(n - 1)},${BASE} L${x(0)},${BASE} Z`} fill={TREND_FILL} fillOpacity=".3" />
      {previous && previous.length === n && (
        <path d={curve(previous)} fill="none" stroke="#9AA3B2" strokeWidth="2" strokeDasharray="5 5" />
      )}
      <path d={curve(current)} fill="none" stroke={TREND_BLUE} strokeWidth="3" strokeLinecap="round" />
      {current[peak] > 0 && (
        <g>
          <line x1={px} x2={px} y1={py} y2={BASE} stroke="#B8913A" strokeWidth="1.5" strokeDasharray="3 3" />
          <circle cx={px} cy={py} r="6" fill="#B8913A" stroke="#fff" strokeWidth="2" />
          <rect x={tipX} y={py - 40} width={tipW} height="28" rx="8" fill="#12264F" />
          <text x={tipX + tipW / 2} y={py - 21} textAnchor="middle" fontSize="12" fontWeight="700" fill="#fff">
            {labels[peak]} · {peso(current[peak])}
          </text>
        </g>
      )}
      {labels.map((l, i) =>
        i % skip === 0 ? (
          <text key={i} x={x(i)} y="204" textAnchor="middle" fontSize="12" fill="#5F6B7D">{l}</text>
        ) : null
      )}
    </svg>
  );
}

/* Share of Pet Essentials sales by category, as a donut. A donut suits this
   because the categories are parts of one whole (the Product sales total). */
const DONUT_C = 2 * Math.PI * 52;
function CategoryDonut({ entries, total }: { entries: [string, number][]; total: number }) {
  const shares = sharePercents(entries.map(([, v]) => v));
  let cum = 0;
  return (
    <svg
      viewBox="0 0 140 140"
      width="150"
      height="150"
      className="shrink-0"
      role="img"
      aria-label={`Share of Pet Essentials sales by category: ${entries.map(([c], i) => `${c} ${shares[i]} percent`).join(", ")}`}
    >
      <g fill="none" strokeWidth="22" transform="rotate(-90 70 70)">
        {entries.map(([cat, amt]) => {
          const len = (amt / total) * DONUT_C;
          const offset = -cum;
          cum += len;
          return (
            <circle
              key={cat}
              cx="70" cy="70" r="52"
              style={{ stroke: categoryColor(cat) }}
              strokeDasharray={`${len} ${DONUT_C}`}
              strokeDashoffset={offset}
            />
          );
        })}
      </g>
    </svg>
  );
}

const TOP_PRODUCTS_PAGE_SIZE = 5;
const SERVICES_PAGE_SIZE = 5;

export default function Reports() {
  const today = clinicNow();
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
  const [range, setRange] = useState("This month");
  const [rangeOpen, setRangeOpen] = useState(false);
  const [customFrom, setCustomFrom] = useState(toISO(monthStart));
  const [customTo, setCustomTo] = useState(toISO(today));
  const [productPage, setProductPage] = useState(1);
  const [servicePage, setServicePage] = useState(1);
  const [serviceSort, setServiceSort] = useState<"revenue" | "count">("revenue");
  const [showNote, setShowNote] = useState(false);
  const [exporting, setExporting] = useState<null | "pdf" | "excel">(null);
  const fullName = useAdminStore((s) => [s.title, s.fullName].filter(Boolean).join(" "));
  // Changes at midnight, which makes the tabs below work out their dates again.
  const clinicDay = useClinicToday();

  const { startDate, endDate } = useMemo(() => {
    if (range === "Custom") return { startDate: customFrom, endDate: customTo };
    const r = RANGES[range]();
    return { startDate: r.from, endDate: r.to };
    // clinicDay is not read here, but a new day must re-run the tab's dates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, customFrom, customTo, clinicDay]);

  /* The period just before this one, the same number of days long, for the
     "vs previous period" line on each card. */
  const dayCount = daysBetween(startDate, endDate) + 1;
  const prevEnd = addDays(startDate, -1);
  const prevStart = addDays(prevEnd, -(dayCount - 1));
  // Still open: the range includes today, so the numbers aren't final yet.
  const stillOpen = endDate >= clinicToday();
  /* Change chips and the previous-period line only for periods long enough to
     compare. On a single day or one week a slow morning reads as a crash. */
  const canCompare = dayCount >= 14;

  /* The trend chart plots one point per day for short periods, per week for
     up to about four months, and per 30 days beyond that. */
  const blockDays = dayCount <= 14 ? 1 : dayCount <= 120 ? 7 : 30;

  const { data: headline, isLoading, isError: headlineError, refetch: refetchHeadline } = useQuery({
    queryKey: ["report-headline", startDate, endDate],
    queryFn: () => fetchHeadline(startDate, endDate),
  });
  const { data: previous } = useQuery({
    queryKey: ["report-headline", prevStart, prevEnd],
    queryFn: () => fetchHeadline(prevStart, prevEnd),
    enabled: canCompare,
  });
  const { data: trend = [], isLoading: trendLoading, isError: trendError, refetch: refetchTrend } = useQuery({
    queryKey: ["report-trend", startDate, endDate, blockDays],
    queryFn: () => fetchRevenueTrend(startDate, endDate, blockDays),
  });
  const { data: topProducts = [], isLoading: topLoading, isError: topError, refetch: refetchTop } = useQuery({
    queryKey: ["report-top-products", startDate, endDate],
    queryFn: () => fetchTopProducts(startDate, endDate),
  });

  const { data: serviceRows = [], isLoading: serviceLoading, isError: serviceError, refetch: refetchServices } = useQuery({
    queryKey: ["report-services", startDate, endDate],
    queryFn: () => fetchServiceRevenue(startDate, endDate),
  });
  const { data: prevServiceRows, isSuccess: prevServicesReady } = useQuery({
    queryKey: ["report-services", prevStart, prevEnd],
    queryFn: () => fetchServiceRevenue(prevStart, prevEnd),
    enabled: canCompare,
  });
  const serviceTotal = serviceRows.reduce((s, r) => s + r.revenue, 0);
  const serviceShares = sharePercents(serviceRows.map((r) => r.revenue));

  /* Each service's share of revenue, colour and previous-period revenue, by
     name, so they stay right when the list is re-sorted. serviceRows is
     already in revenue order, so a service's place there sets its colour. */
  const serviceInfo = useMemo(() => {
    const prev = new Map((prevServiceRows ?? []).map((r) => [r.name, r.revenue]));
    return new Map(serviceRows.map((r, i) => [r.name, {
      share: serviceShares[i],
      color: SERVICE_COLORS[i % SERVICE_COLORS.length],
      previous: prev.get(r.name),
    }]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serviceRows, prevServiceRows]);

  const serviceSorted = useMemo(
    () => serviceSort === "revenue"
      ? serviceRows
      : [...serviceRows].sort((a, b) => b.count - a.count || b.revenue - a.revenue),
    [serviceRows, serviceSort]
  );
  const serviceMetric = (r: { revenue: number; count: number }) => (serviceSort === "revenue" ? r.revenue : r.count);
  const serviceMax = Math.max(...serviceRows.map(serviceMetric), 0) || 1;

  /* Revenue by service is paged like Most purchased. The shares and the
     Total are worked out from every service, so they stay correct on every page. */
  const serviceTotalPages = Math.max(1, Math.ceil(serviceSorted.length / SERVICES_PAGE_SIZE));
  const serviceCurrentPage = Math.min(servicePage, serviceTotalPages);
  const serviceRowsPage = serviceSorted.slice(
    (serviceCurrentPage - 1) * SERVICES_PAGE_SIZE,
    serviceCurrentPage * SERVICES_PAGE_SIZE
  );

  const productTotalPages = Math.max(1, Math.ceil(topProducts.length / TOP_PRODUCTS_PAGE_SIZE));
  const productCurrentPage = Math.min(productPage, productTotalPages);
  const topProductsPage = topProducts.slice(
    (productCurrentPage - 1) * TOP_PRODUCTS_PAGE_SIZE,
    productCurrentPage * TOP_PRODUCTS_PAGE_SIZE
  );


  const trendLabels = useMemo(
    () => trend.map((_, i) =>
      new Date(`${addDays(startDate, i * blockDays)}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" })
    ),
    [trend, startDate, blockDays]
  );
  const trendHasRevenue = trend.some((v) => v > 0);

  /* Any of the five loads failing shows one notice with one Try again button
     that reloads only the ones that failed. */
  const anyError = headlineError || topError || serviceError || trendError;
  const retryFailed = () => {
    if (headlineError) refetchHeadline();
    if (topError) refetchTop();
    if (serviceError) refetchServices();
    if (trendError) refetchTrend();
  };

  const dataReady = !isLoading && !headlineError && !!headline && canCompare;
  const totalRevenueNow = (headline?.serviceRevenue ?? 0) + (headline?.productSales ?? 0);
  const totalDelta =
    dataReady && previous
      ? compare(totalRevenueNow, previous.serviceRevenue + previous.productSales)
      : null;
  const revenueDelta = dataReady && previous ? compare(headline!.serviceRevenue, previous.serviceRevenue) : null;
  const salesDelta = dataReady && previous ? compare(headline!.productSales, previous.productSales) : null;
  // Profit is only comparable when both periods have cost prices entered.
  const profitDelta =
    dataReady && previous && headline!.hasCostData && previous.hasCostData
      ? compare(headline!.grossProfit, previous.grossProfit)
      : null;

  /* Shared helpers for the two exports. */
  const phpMoney = (n: number) =>
    `PHP ${Number(n).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const noCostNote = (headline?.productSales ?? 0) > 0 && !headline?.hasCostData;

  const exportBlocked =
    isLoading || headlineError || !headline ||
    exporting !== null;
  const generatedOn = new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

  const exportPDF = async () => {
    if (!headline || exporting) return;
    setExporting("pdf");
    try {
      const { products, services, clinic } = await fetchExportData(startDate, endDate);
      const clinicName = clinic?.clinic_name?.trim() || "Pet Royale Clinic and Veterinary Services";
      const contact = [clinic?.address, clinic?.phone_number, clinic?.email].filter(Boolean).join("  |  ");

      type RGB = [number, number, number];
      const TEAL: RGB = [14, 79, 69];
      const INK: RGB = [26, 26, 26];
      const GREY: RGB = [107, 107, 107];
      const RULE: RGB = [220, 220, 214];
      const doc = new jsPDF({ orientation: "portrait", format: "a4" });
      const W = doc.internal.pageSize.getWidth();
      const H = doc.internal.pageSize.getHeight();
      const M = 15;
      const CW = W - M * 2;

      // Letterhead
      doc.setFont("times", "bold"); doc.setFontSize(16); doc.setTextColor(...INK);
      doc.text(clinicName, W / 2, 20, { align: "center" });
      if (contact) {
        doc.setFont("helvetica", "normal"); doc.setFontSize(8.5); doc.setTextColor(...GREY);
        doc.text(contact, W / 2, 26, { align: "center", maxWidth: CW });
      }
      doc.setDrawColor(...RULE); doc.setLineWidth(0.3); doc.line(M, 31, W - M, 31);

      // Title and report details
      doc.setFont("helvetica", "bold"); doc.setFontSize(7.5); doc.setTextColor(...GREY);
      doc.text("REPORT", M, 41);
      doc.setFont("times", "bold"); doc.setFontSize(22); doc.setTextColor(...TEAL);
      doc.text("Clinic report", M, 50);
      const kv = (label: string, value: string, y: number) => {
        doc.setFont("helvetica", "bold"); doc.setFontSize(9); doc.setTextColor(...INK);
        doc.text(value, W - M, y, { align: "right" });
        const vw = doc.getTextWidth(value);
        doc.setFont("helvetica", "normal"); doc.setTextColor(...GREY);
        doc.text(label, W - M - vw - 3, y, { align: "right" });
      };
      kv("Period", `${fmtDisplay(startDate)} to ${fmtDisplay(endDate)}`, 41);
      kv("Generated", generatedOn, 46.5);
      if (fullName) kv("Prepared by", fullName, 52);

      // Four headline figures
      const y0 = 58;
      const totalRevenue = headline.serviceRevenue + headline.productSales;
      const stats: [string, string, string][] = [
        ["SERVICE REVENUE", phpMoney(headline.serviceRevenue), "Payments received"],
        ["PRODUCT SALES", phpMoney(headline.productSales), `Pet Essentials - ${headline.salesCount} sale${headline.salesCount === 1 ? "" : "s"}`],
        [
          "GROSS PROFIT",
          headline.hasCostData ? phpMoney(headline.grossProfit) : "Not entered",
          headline.hasCostData ? `${headline.margin}% margin on retail` : "Cost prices missing",
        ],
        ["TOTAL REVENUE", phpMoney(totalRevenue), "Services + products"],
      ];
      doc.setDrawColor(...TEAL); doc.setLineWidth(0.8); doc.line(M, y0, W - M, y0);
      const colW = CW / 4;
      stats.forEach(([label, value, caption], i) => {
        const x = M + i * colW + (i > 0 ? 4 : 0);
        doc.setFont("helvetica", "bold"); doc.setFontSize(7); doc.setTextColor(...GREY);
        doc.text(label, x, y0 + 6);
        doc.setFontSize(12.5); doc.setTextColor(...(i === 3 ? TEAL : INK));
        doc.text(value, x, y0 + 14);
        doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(...GREY);
        doc.text(caption, x, y0 + 19);
        if (i > 0) { doc.setDrawColor(...RULE); doc.setLineWidth(0.2); doc.line(M + i * colW, y0 + 3, M + i * colW, y0 + 21); }
      });
      doc.setDrawColor(...RULE); doc.setLineWidth(0.2); doc.line(M, y0 + 24, W - M, y0 + 24);

      let y = y0 + 34;
      if (noCostNote) {
        doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(122, 84, 16);
        doc.text("Cost prices haven't been entered for these products, so gross profit can't be worked out yet.", M, y0 + 29);
        y += 3;
      }

      const base = {
        theme: "plain" as const,
        styles: {
          font: "helvetica", fontSize: 9.5, textColor: INK, lineColor: RULE,
          lineWidth: { bottom: 0.2 }, cellPadding: { top: 2.4, bottom: 2.4, left: 1.5, right: 1.5 },
        },
        headStyles: { textColor: GREY, fontStyle: "bold" as const, fontSize: 7.5, lineColor: RULE },
        margin: { left: M, right: M },
      };
      const totalRow = (hasTotal: boolean) => (data: any) => {
        if (!hasTotal || data.section !== "body") return;
        if (data.row.index === data.table.body.length - 1) {
          data.cell.styles.fontStyle = "bold";
          data.cell.styles.lineColor = INK;
          data.cell.styles.lineWidth = { top: 0.6, bottom: 0 };
        }
      };
      const label = (text: string) => {
        if (y > H - 70) { doc.addPage(); y = 20; }
        doc.setFont("helvetica", "bold"); doc.setFontSize(8); doc.setTextColor(...GREY);
        doc.text(text.toUpperCase(), M, y);
        y += 2.5;
      };
      // A short grey note under a section heading.
      const note = (text: string) => {
        doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.setTextColor(...GREY);
        const lines = doc.splitTextToSize(text, CW) as string[];
        doc.text(lines, M, y + 2);
        y += lines.length * 3.4 + 2;
      };
      const after = () => { y = (doc as any).lastAutoTable.finalY + 9; };

      // Services performed
      const serviceRows = [...services].sort((a, b) => b.revenue - a.revenue);
      const serviceTotal = serviceRows.reduce((t, r) => ({ count: t.count + r.count, revenue: t.revenue + r.revenue }), { count: 0, revenue: 0 });
      label("Services performed");
      note(SERVICES_NOTE);
      autoTable(doc, {
        ...base,
        startY: y,
        head: [["SERVICE", "TIMES", "REVENUE"]],
        body: serviceRows.length > 0
          ? [...serviceRows.map((r) => [r.name, String(r.count), phpMoney(r.revenue)]),
             ["Total", String(serviceTotal.count), phpMoney(serviceTotal.revenue)]]
          : [["No services billed in this period", "", ""]],
        columnStyles: { 1: { cellWidth: 30, halign: "right" }, 2: { cellWidth: 50, halign: "right" } },
        didParseCell: (d: any) => {
          if (d.section === "head" && d.column.index > 0) d.cell.styles.halign = "right";
          totalRow(serviceRows.length > 0)(d);
        },
      });
      after();

      // Most purchased products, by units sold
      const productRows = [...products].sort((a, b) => b.units - a.units || b.revenue - a.revenue);
      const productTotal = productRows.reduce(
        (t, p) => ({ units: t.units + p.units, sales: t.sales + p.sales, revenue: t.revenue + p.revenue }),
        { units: 0, sales: 0, revenue: 0 }
      );
      label("Most purchased - Pet Essentials, by units sold");
      autoTable(doc, {
        ...base,
        startY: y,
        head: [["PRODUCT", "UNITS", "SALES", "REVENUE"]],
        body: productRows.length > 0
          ? [...productRows.map((p) => [p.name, String(p.units), String(p.sales), phpMoney(p.revenue)]),
             ["Total", String(productTotal.units), String(productTotal.sales), phpMoney(productTotal.revenue)]]
          : [["No product sales in this period", "", "", ""]],
        columnStyles: {
          1: { cellWidth: 24, halign: "right" }, 2: { cellWidth: 24, halign: "right" }, 3: { cellWidth: 45, halign: "right" },
        },
        didParseCell: (d: any) => {
          if (d.section === "head" && d.column.index > 0) d.cell.styles.halign = "right";
          totalRow(productRows.length > 0)(d);
        },
      });
      const endY = (doc as any).lastAutoTable.finalY;

      // Signature lines on the last page, then page footers on every page
      const sigY = H - 28;
      if (endY > sigY - 10) doc.addPage();
      doc.setPage(doc.getNumberOfPages());
      doc.setDrawColor(...INK); doc.setLineWidth(0.3);
      doc.line(M, sigY, M + 55, sigY); doc.line(M + 70, sigY, M + 125, sigY);
      doc.setFont("helvetica", "normal"); doc.setFontSize(8.5); doc.setTextColor(...GREY);
      doc.text("Prepared by", M, sigY + 5); doc.text("Checked by", M + 70, sigY + 5);

      const pages = doc.getNumberOfPages();
      for (let i = 1; i <= pages; i++) {
        doc.setPage(i);
        doc.setDrawColor(...RULE); doc.setLineWidth(0.2); doc.line(M, H - 14, W - M, H - 14);
        doc.setFontSize(8); doc.setTextColor(...GREY); doc.setFont("helvetica", "normal");
        doc.text(clinicName, M, H - 9);
        doc.text(`Page ${i} of ${pages}`, W - M, H - 9, { align: "right" });
      }
      doc.save(`pet-royale-report_${startDate}_to_${endDate}.pdf`);
    } catch (err: any) {
      toast.error(err?.message || "Couldn't build the PDF. Please try again.");
    } finally {
      setExporting(null);
    }
  };

  const exportExcel = async () => {
    if (!headline || exporting) return;
    setExporting("excel");
    try {
      const { products, services, clinic, invoiceRows, saleRows } = await fetchExportData(startDate, endDate, true);
      const clinicName = clinic?.clinic_name?.trim() || "Pet Royale Clinic and Veterinary Services";
      const MONEY = '"₱"#,##0.00';
      const PCT = '0.0"%"';
      const book = XLSX.utils.book_new();
      const setFmt = (sheet: any, r: number, c: number, z: string) => {
        const ref = XLSX.utils.encode_cell({ r, c });
        if (sheet[ref] && typeof sheet[ref].v === "number") sheet[ref].z = z;
      };

      const TEAL = "0E4F45", INK = "1A1A1A", GRID = "D9D9D9";
      // Creates the cell if missing, so empty cells still get fill and borders.
      const paint = (sheet: any, r: number, c: number, st: Record<string, unknown>) => {
        const ref = XLSX.utils.encode_cell({ r, c });
        if (!sheet[ref]) sheet[ref] = { t: "s", v: "" };
        sheet[ref].s = st;
      };
      const styleTable = (sheet: any, headRow: number, lastRow: number, cols: number, numCols: number[], hasTotal: boolean) => {
        for (let c = 0; c < cols; c++) {
          paint(sheet, headRow, c, {
            font: { bold: true, color: { rgb: "FFFFFF" } },
            fill: { patternType: "solid", fgColor: { rgb: TEAL } },
            alignment: { vertical: "center", horizontal: numCols.includes(c) ? "right" : "left" },
            border: { bottom: { style: "medium", color: { rgb: INK } } },
          });
        }
        for (let r = headRow + 1; r <= lastRow; r++) {
          const isTotal = hasTotal && r === lastRow;
          for (let c = 0; c < cols; c++) {
            paint(sheet, r, c, {
              font: { bold: isTotal },
              alignment: { vertical: "center", horizontal: numCols.includes(c) ? "right" : "left" },
              border: isTotal
                ? { top: { style: "medium", color: { rgb: INK } } }
                : { bottom: { style: "thin", color: { rgb: GRID } } },
            });
          }
        }
        const rows: any[] = sheet["!rows"] || [];
        rows[headRow] = { hpt: 22 };
        sheet["!rows"] = rows;
      };
      const freezeTop = (sheet: any) => {
        sheet["!freeze"] = { xSplit: "0", ySplit: "1", topLeftCell: "A2", activePane: "bottomLeft", state: "frozen" };
      };

      // ── Summary ──
      // Row order after the "Figure" header: 0 service revenue, 1 product sales,
      // 2 total revenue, 3 number of sales, 4 cost of goods, 5 gross profit, 6 margin.
      const summaryRows: (string | number)[][] = [
        [clinicName],
        ["Clinic report"],
        ["Period", `${fmtDisplay(startDate)} to ${fmtDisplay(endDate)}`],
        ["Generated", generatedOn],
        ...(fullName ? [["Prepared by", fullName]] : []),
        [],
        ["Figure", "Amount"],
        ["Service revenue (payments received)", Number(headline.serviceRevenue.toFixed(2))],
        ["Product sales (Pet Essentials)", Number(headline.productSales.toFixed(2))],
        ["Total revenue (services + products)", Number((headline.serviceRevenue + headline.productSales).toFixed(2))],
        ["Number of product sales", headline.salesCount],
        ["Cost of goods sold", headline.hasCostData ? Number(headline.productCost.toFixed(2)) : "Not entered"],
        ["Gross profit on retail", headline.hasCostData ? Number(headline.grossProfit.toFixed(2)) : "Not available"],
        ["Gross margin on retail (%)", headline.hasCostData ? headline.margin : "Not available"],
        ...(noCostNote ? [[], ["Note", "Cost prices haven't been entered for these products, so gross profit can't be worked out yet."]] : []),
      ];
      const summarySheet = XLSX.utils.aoa_to_sheet(summaryRows);
      summarySheet["!cols"] = [{ wch: 44 }, { wch: 26 }];
      const figureStart = summaryRows.findIndex((r) => r[0] === "Figure") + 1;
      [0, 1, 2, 4, 5].forEach((o) => setFmt(summarySheet, figureStart + o, 1, MONEY));
      setFmt(summarySheet, figureStart + 6, 1, PCT);
      styleTable(summarySheet, figureStart - 1, figureStart + 6, 2, [1], false);
      paint(summarySheet, 0, 0, { font: { bold: true, sz: 14 } });
      paint(summarySheet, 1, 0, { font: { bold: true, sz: 12, color: { rgb: TEAL } } });
      XLSX.utils.book_append_sheet(book, summarySheet, "Summary");

      // ── Pet Essentials: itemised, with a totals row ──
      const productList = [...products].sort((a, b) => b.revenue - a.revenue);
      const productTotals = productList.reduce(
        (a, p) => ({ units: a.units + p.units, sales: a.sales + p.sales, revenue: a.revenue + p.revenue, cost: a.cost + p.cost, profit: a.profit + p.profit }),
        { units: 0, sales: 0, revenue: 0, cost: 0, profit: 0 }
      );
      const anyProductCost = productList.some((p) => p.hasCost);
      const productRows: (string | number)[][] = [
        ["Product", "Units sold", "Sales", "Revenue", "Cost of goods sold", "Gross profit", "Gross margin (%)"],
        ...(productList.length > 0
          ? productList.map((p) => [
              p.name, p.units, p.sales, Number(p.revenue.toFixed(2)),
              p.hasCost ? Number(p.cost.toFixed(2)) : "No cost entered",
              p.hasCost ? Number(p.profit.toFixed(2)) : "—",
              p.hasCost ? p.margin : "—",
            ])
          : [["No product sales in this period", "", "", "", "", "", ""]]),
        ...(productList.length > 0 ? [[
          "TOTAL", productTotals.units, productTotals.sales, Number(productTotals.revenue.toFixed(2)),
          anyProductCost ? Number(productTotals.cost.toFixed(2)) : "—",
          anyProductCost ? Number(productTotals.profit.toFixed(2)) : "—",
          anyProductCost && productTotals.revenue > 0 ? Math.round((productTotals.profit / productTotals.revenue) * 1000) / 10 : "—",
        ]] : []),
      ];
      const productSheet = XLSX.utils.aoa_to_sheet(productRows);
      productSheet["!cols"] = [{ wch: 32 }, { wch: 11 }, { wch: 8 }, { wch: 14 }, { wch: 18 }, { wch: 14 }, { wch: 16 }];
      for (let r = 1; r < productRows.length; r++) {
        [3, 4, 5].forEach((c) => setFmt(productSheet, r, c, MONEY));
        setFmt(productSheet, r, 6, PCT);
      }
      styleTable(productSheet, 0, productRows.length - 1, 7, [1, 2, 3, 4, 5, 6], productList.length > 0);
      freezeTop(productSheet);
      XLSX.utils.book_append_sheet(book, productSheet, "Pet Essentials");

      // ── Services: revenue only, no invented margin ──
      const serviceList = [...services].sort((a, b) => b.revenue - a.revenue);
      const serviceTotals = serviceList.reduce((a, s) => ({ count: a.count + s.count, revenue: a.revenue + s.revenue }), { count: 0, revenue: 0 });
      const serviceRows: (string | number)[][] = [
        ["Service", "Times performed", "Revenue"],
        ...(serviceList.length > 0
          ? [
              ...serviceList.map((s) => [s.name, s.count, Number(s.revenue.toFixed(2))]),
              ["TOTAL", serviceTotals.count, Number(serviceTotals.revenue.toFixed(2))],
            ]
          : [["No services billed in this period", "", ""]]),
      ];
      const serviceSheet = XLSX.utils.aoa_to_sheet(serviceRows);
      serviceSheet["!cols"] = [{ wch: 32 }, { wch: 16 }, { wch: 14 }];
      for (let r = 1; r < serviceRows.length; r++) setFmt(serviceSheet, r, 2, MONEY);
      styleTable(serviceSheet, 0, serviceRows.length - 1, 3, [1, 2], serviceList.length > 0);
      // Explain why this total can differ from Service revenue on the Summary.
      XLSX.utils.sheet_add_aoa(serviceSheet, [[SERVICES_NOTE]], { origin: { r: serviceRows.length + 1, c: 0 } });
      freezeTop(serviceSheet);
      XLSX.utils.book_append_sheet(book, serviceSheet, "Services");

      // ── Invoices: one row per invoice paid in the period ──
      const hasInvoices = invoiceRows.length > 0;
      const invoiceTotal = invoiceRows.reduce((t, r) => t + r.total, 0);
      const invoiceSheetRows: (string | number)[][] = [
        ["Invoice", "Date paid", "Time paid", "Pet", "Owner", "Service", "Attending staff", "Total paid"],
        ...(hasInvoices
          ? [
              ...invoiceRows.map((r) => [
                `INV-${r.id.slice(0, 6).toUpperCase()}`, localDay(r.paidAt), localTime(r.paidAt),
                r.patient, r.owner, r.service, r.staff, Number(r.total.toFixed(2)),
              ]),
              ["TOTAL", "", "", "", "", "", "", Number(invoiceTotal.toFixed(2))],
            ]
          : [["No invoices paid in this period", "", "", "", "", "", "", ""]]),
      ];
      const invoiceSheet = XLSX.utils.aoa_to_sheet(invoiceSheetRows);
      invoiceSheet["!cols"] = [{ wch: 13 }, { wch: 12 }, { wch: 10 }, { wch: 18 }, { wch: 24 }, { wch: 24 }, { wch: 24 }, { wch: 14 }];
      for (let r = 1; r < invoiceSheetRows.length; r++) setFmt(invoiceSheet, r, 7, MONEY);
      styleTable(invoiceSheet, 0, invoiceSheetRows.length - 1, 8, [7], hasInvoices);
      freezeTop(invoiceSheet);
      XLSX.utils.book_append_sheet(book, invoiceSheet, "Invoices");

      // ── Product sales: one row per sale ──
      const hasSales = saleRows.length > 0;
      const saleQty = saleRows.reduce((t, r) => t + r.qty, 0);
      const saleTotal = saleRows.reduce((t, r) => t + r.total, 0);
      const saleSheetRows: (string | number)[][] = [
        ["Date", "Time", "Product", "Qty", "Unit price", "Total", "Sold by"],
        ...(hasSales
          ? [
              ...saleRows.map((r) => [
                localDay(r.soldAt), localTime(r.soldAt), r.product, r.qty,
                Number(r.unitPrice.toFixed(2)), Number(r.total.toFixed(2)), r.staff,
              ]),
              ["TOTAL", "", "", saleQty, "", Number(saleTotal.toFixed(2)), ""],
            ]
          : [["No product sales in this period", "", "", "", "", "", ""]]),
      ];
      const saleSheet = XLSX.utils.aoa_to_sheet(saleSheetRows);
      saleSheet["!cols"] = [{ wch: 12 }, { wch: 10 }, { wch: 32 }, { wch: 8 }, { wch: 14 }, { wch: 14 }, { wch: 24 }];
      for (let r = 1; r < saleSheetRows.length; r++) { setFmt(saleSheet, r, 4, MONEY); setFmt(saleSheet, r, 5, MONEY); }
      styleTable(saleSheet, 0, saleSheetRows.length - 1, 7, [3, 4, 5], hasSales);
      freezeTop(saleSheet);
      XLSX.utils.book_append_sheet(book, saleSheet, "Product sales");

      XLSX.writeFile(book, `pet-royale-report_${startDate}_to_${endDate}.xlsx`);
    } catch (err: any) {
      toast.error(err?.message || "Couldn't build the spreadsheet. Please try again.");
    } finally {
      setExporting(null);
    }
  };

  const cardsLoading = isLoading || headlineError;
  /* Product sales were sold but no cost price is entered anywhere, so there is
     no true profit to show. The card says so instead of repeating the sales
     figure as if it were profit. */
  const profitNotEntered = !cardsLoading && (headline?.productSales ?? 0) > 0 && !headline?.hasCostData;
  const subtitle = `${fmtDisplay(startDate)}${startDate !== endDate ? ` – ${fmtDisplay(endDate)}` : ""}`;

  /* Day chart: the tallest day sets the scale, and the best day is gold. */
  const dayMax = Math.max(...trend, 0) || 1;
  const dayBest = trend.length > 0 ? trend.indexOf(Math.max(...trend)) : -1;
  const dayAxis = [1, 0.75, 0.5, 0.25, 0].map((f) => peso(Math.round(dayMax * f)));
  const bestUnit = blockDays === 1 ? "day" : blockDays === 7 ? "week" : "30-day period";
  const dayUnit = blockDays === 1 ? "each day" : blockDays === 7 ? "each week" : "each 30 days";

  const SEG = "inline-flex max-w-full flex-wrap rounded-xl bg-[#EEF3F1] p-1";
  const segBtn = (on: boolean) =>
    `h-10 whitespace-nowrap rounded-lg px-4 text-[14px] font-semibold transition ${on ? "bg-[#061D3A] text-white" : "text-[#4F6470] hover:text-[#061D3A]"} ${FOCUS_RING}`;
  const sortChip = (on: boolean) =>
    `h-8 whitespace-nowrap rounded-lg px-3 text-[12.5px] font-semibold transition ${on ? "bg-[#061D3A] text-white" : "text-[#4F6470] hover:text-[#061D3A]"} ${FOCUS_RING}`;
  const pagerBtn = `h-8 rounded-lg border border-[#D6E0DD] bg-white px-3 text-[13px] font-semibold text-[#061D3A] transition hover:bg-[#EEF5F2] disabled:opacity-40 ${FOCUS_RING}`;

  return (
    <AdminLayout bare>
      <div className="min-h-[calc(100dvh-52px)] bg-[linear-gradient(135deg,#fff_0%,#d3ece8_48%,#f6e7c1_100%)] text-[#142231] lg:min-h-dvh">
        <div className="w-full px-5 pb-10 pt-8 sm:px-8 lg:px-10">

          {/* ── Header: title, with the bell at the top right as on Billing ── */}
          <header className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h1 style={SERIF} className="text-[34px] font-bold leading-tight tracking-[-.01em] text-[#061D3A]">Reports</h1>
              <p className="mt-1 text-[15px] text-[#4F6470]">Revenue, services and Pet Essentials</p>
            </div>
            {/* Desktop only. Phones have the bell in the slim top bar. */}
            <div className="hidden shrink-0 lg:block">
              <NotificationBell />
            </div>
          </header>

          {/* ── Headline figures ── */}
          <section aria-label="Key figures" className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard
              icon={Wallet}
              label="Total revenue"
              value={cardsLoading ? "—" : peso(totalRevenueNow)}
              caption="Services + Pet Essentials"
              delta={totalDelta}
            />
            <StatCard
              icon={CreditCard}
              label="Service revenue"
              value={cardsLoading ? "—" : peso(headline?.serviceRevenue ?? 0)}
              caption="Payments received for services"
              delta={revenueDelta}
            />
            <StatCard
              icon={Package}
              label="Product sales"
              value={cardsLoading ? "—" : peso(headline?.productSales ?? 0)}
              caption={cardsLoading ? "" : `Pet Essentials · ${headline?.salesCount ?? 0} sale${headline?.salesCount === 1 ? "" : "s"}`}
              delta={salesDelta}
            />
            <StatCard
              icon={TrendingUp}
              label="Gross profit"
              value={cardsLoading ? "—" : profitNotEntered ? "Not entered" : peso(headline?.grossProfit ?? 0)}
              caption={
                cardsLoading ? ""
                  : !headline?.productSales ? "No product sales in range"
                  : profitNotEntered ? "Cost prices haven't been entered yet"
                  : headline?.hasCostData && !headline.missingCost ? `${headline.margin}% margin on retail`
                  : `${headline?.missingCost ?? 0} sold product${headline?.missingCost === 1 ? "" : "s"} missing a cost price`
              }
              warn={!cardsLoading && (headline?.productSales ?? 0) > 0 && (!headline?.hasCostData || (headline?.missingCost ?? 0) > 0)}
              delta={profitDelta}
            />
          </section>

          {/* ── Period tabs, with Export on the right ── */}
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <div role="group" aria-label="Report period" className={SEG}>
              {[...Object.keys(RANGES), "Custom"].map((r) => (
                <button
                  key={r}
                  type="button"
                  aria-pressed={range === r}
                  className={segBtn(range === r)}
                  onClick={() => {
                    setRange(r);
                    setProductPage(1);
                    setServicePage(1);
                    if (r === "Custom") setRangeOpen(true);
                  }}
                >
                  {r}
                </button>
              ))}
            </div>
            <div className="ml-auto">
              <ExportMenu onExcel={exportExcel} onPdf={exportPDF} disabled={exportBlocked} busy={exporting} />
            </div>
          </div>

          {range === "Custom" && (
            <div className="mt-3">
              <RangePicker
                from={customFrom}
                to={customTo}
                open={rangeOpen}
                onOpenChange={setRangeOpen}
                onChange={(a, b) => { setCustomFrom(a); setCustomTo(b); setProductPage(1); setServicePage(1); }}
              />
            </div>
          )}

          {/* The dates behind the chosen period, how long it is, and what it is compared with. */}
          <p className="mt-3 text-[13px] leading-relaxed text-[#4F6470]" aria-live="polite">
            <strong className="font-bold text-[#061D3A]">{subtitle}</strong>
            {" · "}{dayCount} day{dayCount === 1 ? "" : "s"}
            {stillOpen && " · includes today, so it isn't final yet"}
            {canCompare && <>{" · compared with "}{fmtDisplay(prevStart)} – {fmtDisplay(prevEnd)}</>}
          </p>

          {anyError && (
            <div
              role="alert"
              className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[hsl(15_72%_75%)] bg-[hsl(15_72%_95%)] px-5 py-3.5"
            >
              <div className="flex min-w-0 items-start gap-3">
                <AlertTriangle size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-[hsl(15_60%_38%)]" />
                <p className="text-[14px] leading-relaxed text-[hsl(15_60%_30%)]">
                  Some figures couldn&apos;t be loaded. A dash or an error in a card means the data didn&apos;t load, not that nothing came in.
                  {headlineError && " Export is off until they load."}
                </p>
              </div>
              <button
                type="button"
                onClick={retryFailed}
                className={`h-10 shrink-0 rounded-[10px] border-[1.5px] border-[#061D3A] bg-white px-5 text-[14px] font-bold text-[#061D3A] transition hover:bg-[#EEF5F2] ${FOCUS_RING}`}
              >
                Try again
              </button>
            </div>
          )}

          {/* ── Row 2: Sales by day (wide) and Top services ── */}
          <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
            <section className={PANEL} aria-labelledby="sales-day-title">
              <div className="mb-4">
                <h2 id="sales-day-title" className="text-[12px] font-bold uppercase tracking-[.08em] text-[#0D4F56]">Sales by day</h2>
                <p className="mt-0.5 text-[13px] text-[#4F6470]">
                  Services and Pet Essentials, {dayUnit}. Best {bestUnit} in gold.
                </p>
              </div>
              {trendError ? (
                <CardError what="sales by day" />
              ) : trendLoading ? (
                <CardLoading />
              ) : trend.length < 2 ? (
                <p className="py-14 text-center text-sm text-[#4F6470]">Choose a period of at least two days to see sales by day.</p>
              ) : !trendHasRevenue ? (
                <p className="py-14 text-center text-sm text-[#4F6470]">No sales recorded in this period.</p>
              ) : (
                <>
                  <div
                    role="img"
                    aria-label="Bar chart of sales by day"
                    className="relative flex h-[220px] gap-2 border-b border-[#D6E0DD] pl-[52px] sm:gap-2.5"
                    style={{ backgroundImage: "repeating-linear-gradient(to top, #D6E0DD 0 1px, transparent 1px 25%)" }}
                  >
                    <div className="absolute inset-y-0 left-0 flex w-[44px] flex-col items-end justify-between text-[11px] tabular-nums text-[#4F6470]">
                      {dayAxis.map((a, i) => <span key={i}>{a}</span>)}
                    </div>
                    {trend.map((v, i) => (
                      <div key={i} className="flex h-full min-w-0 flex-1 flex-col items-center" title={`${trendLabels[i]}: ${peso(v)}`}>
                        <span className="h-4 text-center text-[11px] font-bold tabular-nums text-[#061D3A]">
                          {trend.length <= 10 && v > 0 ? peso(v) : ""}
                        </span>
                        <div className="flex min-h-0 w-full flex-1 items-end justify-center">
                          <div
                            className="w-full max-w-[54px] rounded-t-lg rounded-b-[3px]"
                            style={{
                              height: `${v > 0 ? Math.max((v / dayMax) * 100, 3) : 0}%`,
                              backgroundColor: i === dayBest && v > 0 ? "#DCAE45" : "#0D4F56",
                            }}
                          />
                        </div>
                        <span className="h-5 truncate pt-1 text-[12px] text-[#4F6470]">{trendLabels[i]}</span>
                      </div>
                    ))}
                  </div>
                  <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-[#4F6470]">
                    <span className="flex items-center gap-2"><span aria-hidden="true" className="h-2.5 w-2.5 rounded-[3px] bg-[#0D4F56]" />Sales</span>
                    <span className="flex items-center gap-2"><span aria-hidden="true" className="h-2.5 w-2.5 rounded-[3px] bg-[#DCAE45]" />Best {bestUnit}</span>
                  </div>
                </>
              )}
            </section>

            <section className={`flex flex-col ${PANEL}`} aria-labelledby="services-title">
              <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 id="services-title" className="text-[12px] font-bold uppercase tracking-[.08em] text-[#0D4F56]">Top services</h2>
                  <p className="mt-0.5 text-[13px] text-[#4F6470]">Which services bring in the most</p>
                </div>
              </div>
              {serviceError ? (
                <CardError what="top services" />
              ) : serviceLoading ? (
                <CardLoading />
              ) : serviceRows.length === 0 ? (
                <p className="py-14 text-center text-sm text-[#4F6470]">No services billed in this period.</p>
              ) : (
                <div className="flex flex-1 flex-col">
                  <ul className="grid gap-3.5">
                    {serviceRowsPage.map((r) => {
                      const info = serviceInfo.get(r.name);
                      const change = canCompare && prevServicesReady ? serviceChange(r.revenue, info?.previous) : null;
                      return (
                        <li key={r.name}>
                          <div className="flex items-baseline justify-between gap-3 text-[14px] font-semibold">
                            <span className="min-w-0 line-clamp-2 break-words" title={r.name}>{r.name}</span>
                            <b className="shrink-0 tabular-nums">
                              {peso(r.revenue)}
                              {change && (
                                <span className={`ml-2 text-[12px] font-bold ${change.cls}`}>
                                  {change.text}
                                  <span className="sr-only"> {change.sr}</span>
                                </span>
                              )}
                            </b>
                          </div>
                          <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-[#EEF5F2]">
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${Math.max(2, (serviceMetric(r) / serviceMax) * 100)}%`,
                                backgroundColor: info?.color ?? SERVICE_COLORS[0],
                              }}
                            />
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                  {serviceTotalPages > 1 && (
                    <div className="mt-4 flex items-center justify-between border-t border-[#D6E0DD] pt-3">
                      <p className="text-xs text-[#4F6470]">{serviceCurrentPage} / {serviceTotalPages}</p>
                      <div className="flex items-center gap-2">
                        <button disabled={serviceCurrentPage === 1} onClick={() => setServicePage(serviceCurrentPage - 1)} className={pagerBtn}>Previous</button>
                        <button disabled={serviceCurrentPage === serviceTotalPages} onClick={() => setServicePage(serviceCurrentPage + 1)} className={pagerBtn}>Next</button>
                      </div>
                    </div>
                  )}
                  <div className="mt-auto flex items-center justify-between border-t-2 pt-3.5 text-[14px] font-bold" style={{ borderColor: "#DCAE45" }}>
                    <span className="flex items-center gap-2">
                      Total
                      <button
                        type="button"
                        onClick={() => setShowNote((o) => !o)}
                        aria-expanded={showNote}
                        aria-label="How this is calculated"
                        className={`flex h-6 w-6 items-center justify-center rounded-full border border-[#D6E0DD] text-[12px] font-bold text-[#4F6470] transition hover:bg-[#EEF5F2] ${FOCUS_RING}`}
                      >
                        i
                      </button>
                    </span>
                    <span className="tabular-nums">{peso(serviceTotal)}</span>
                  </div>
                  {showNote && <p className="mt-3 text-[12px] leading-relaxed text-[#4F6470]">{SERVICES_NOTE}</p>}
                </div>
              )}
            </section>
          </div>

          {/* ── Most purchased ── */}
          <div className="mt-4 grid gap-4">
            <section className={PANEL} aria-labelledby="purchased-title">
              <CardHeader title="Most purchased" subtitle="What to keep on the shelf, by units sold" />
              {topError ? (
                <CardError what="the most purchased products" />
              ) : topLoading ? (
                <CardLoading />
              ) : topProducts.length === 0 ? (
                <div className="py-14 text-center">
                  <Package className="mx-auto text-[#4F6470]" />
                  <p className="mt-3 text-sm font-bold">No product sales in this range</p>
                  <p className="mx-auto mt-1 max-w-xs text-xs text-[#4F6470]">Sales recorded in Pet Essentials appear here.</p>
                </div>
              ) : (
                <>
                  <ol className="grid gap-3.5">
                    {topProductsPage.map((p: any, i: number) => {
                      const max = topProducts[0].units || 1;
                      const rank = (productCurrentPage - 1) * TOP_PRODUCTS_PAGE_SIZE + i + 1;
                      const color = categoryColor(p.category || UNCATEGORISED);
                      return (
                        <li key={p.key} className="flex items-start gap-3.5">
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[11px] bg-[#EEF5F2] text-[15px] font-bold text-[#061D3A]">
                            {rank}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-baseline justify-between gap-3">
                              <p className="line-clamp-2 break-words text-[14px] font-semibold" title={p.name}>{p.name}</p>
                              <span className="shrink-0 text-sm font-bold tabular-nums">
                                {p.units}
                                <span className="ml-1 text-xs font-normal text-[#4F6470]">{p.units === 1 ? "unit" : "units"}</span>
                              </span>
                            </div>
                            <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-[#EEF5F2]">
                              <div className="h-full rounded-full" style={{ width: `${(p.units / max) * 100}%`, backgroundColor: color }} />
                            </div>
                            <p className="mt-1 flex flex-wrap items-center gap-2 break-words text-[12px] tabular-nums text-[#4F6470]">
                              <span className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ backgroundColor: color }} aria-hidden="true" />
                              {p.category ? `${p.category} · ` : ""}{p.sales} sale{p.sales === 1 ? "" : "s"} · {peso(p.revenue)}
                            </p>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                  {productTotalPages > 1 && (
                    <div className="mt-4 flex items-center justify-between border-t border-[#D6E0DD] pt-3">
                      <p className="text-xs text-[#4F6470]">{productCurrentPage} / {productTotalPages}</p>
                      <div className="flex items-center gap-2">
                        <button disabled={productCurrentPage === 1} onClick={() => setProductPage(productCurrentPage - 1)} className={pagerBtn}>Previous</button>
                        <button disabled={productCurrentPage === productTotalPages} onClick={() => setProductPage(productCurrentPage + 1)} className={pagerBtn}>Next</button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </section>
          </div>
        </div>
      </div>
    </AdminLayout>
  );
}
