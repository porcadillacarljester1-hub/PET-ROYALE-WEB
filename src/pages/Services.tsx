import { useState } from "react";
import AdminLayout from "@/components/AdminLayout";
import { NotificationBell } from "@/components/NotificationBell";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  fetchServices, addService, updateService, deleteService,
  type Service, type ServiceTier,
} from "@/api/services";
import { supabase } from "@/integrations/supabase/client";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ChevronDown, Loader2, Plus, Scale, Search, Settings2, Stethoscope } from "lucide-react";
import { toast } from "sonner";

/* The page layout, toolbar fields, tabs, table, pills and buttons below are
   the same ones the Patients, Appointments and Billing screens use, so all of
   them look identical. If one changes, move them into a shared file. */

const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--accent))] focus-visible:ring-offset-2 focus-visible:ring-offset-[hsl(var(--background))]";

/* Column layout shared by the header row and every service row. */
const ROW_GRID = "lg:grid-cols-[minmax(0,1fr)_160px_190px_96px]";

const PRICING_LABEL: Record<string, string> = {
  flat: "Fixed price",
  weight_tiered: "By pet weight",
  variable: "Set at billing",
};

/* Soft filled pills, one colour per pricing type, like the status pills on
   the other screens. */
const PRICING_PILL: Record<string, string> = {
  flat: "bg-[hsl(145_40%_90%)] text-[hsl(145_42%_24%)]",
  weight_tiered: "bg-[hsl(220_70%_93%)] text-[hsl(220_55%_32%)]",
  variable: "bg-[hsl(40_80%_90%)] text-[hsl(40_70%_26%)]",
};

type PricingFilter = "all" | "flat" | "weight_tiered" | "variable";
type TierInput = Omit<ServiceTier, "id" | "service_id">;

/* Peso amounts always show two decimals, like the Reports screen. */
const money = (n: number) =>
  `₱${Number(n).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/* Checks the weight ranges. Each tier must run upward (From below To) and
   start exactly where the previous one ended, so there are no overlaps and
   no gaps where a pet would have no price. Returns a message, or null. */
function tierRangeProblem(tiers: TierInput[]): string | null {
  for (let i = 0; i < tiers.length; i++) {
    const t = tiers[i];
    if (t.min_weight >= t.max_weight) {
      return `Tier ${i + 1}: "To" must be higher than "From".`;
    }
    if (i > 0) {
      const prev = tiers[i - 1];
      if (t.min_weight < prev.max_weight) {
        return `Tier ${i + 1} overlaps tier ${i}. "From" should be ${prev.max_weight}, where tier ${i} ends.`;
      }
      if (t.min_weight > prev.max_weight) {
        return `There's a gap between tier ${i} and tier ${i + 1}. "From" should be ${prev.max_weight}, so every weight has a price.`;
      }
    }
  }
  return null;
}

/* ── Page layout: same theme as AdminLayout. Shared workspace cards, Fraunces
   headings, a solid navy table header with a gold underline, pale group bands.
   The page background comes from AdminLayout. ── */
const SERIF = {
  fontFamily: "'Fraunces', Georgia, serif",
  letterSpacing: "-.03em",
} as const;
/* PANEL clips its rows to the rounded corners. */
const PANEL = "workspace-card mt-3 overflow-hidden rounded-2xl";
const TABLE_HEAD =
  "hidden items-center gap-x-4 border-b-[3px] border-[hsl(var(--accent))] bg-[hsl(var(--primary))] px-4 py-3.5 text-[12px] font-bold uppercase tracking-[.06em] text-[hsl(var(--primary-foreground))] lg:grid";
/* Header band of the dialogs: same navy and gold underline as the table header. */
const DIALOG_HEAD =
  "flex shrink-0 items-start justify-between gap-4 border-b-[3px] border-[hsl(var(--accent))] bg-[hsl(var(--primary))] px-6 py-5 text-[hsl(var(--primary-foreground))]";
const DIALOG_CLOSE =
  `min-h-[44px] shrink-0 rounded-xl border-[1.5px] border-[hsl(var(--primary-foreground)/.55)] px-3.5 text-[14px] font-bold text-[hsl(var(--primary-foreground))] transition hover:bg-[hsl(var(--primary-foreground)/.1)] ${FOCUS_RING}`;
/* Opaque on purpose: dialogs must not show the page through them. */
const DIALOG_BOX =
  "!flex flex-col gap-0 overflow-hidden rounded-[28px] border border-[hsl(var(--card-border))] bg-[hsl(var(--card))] p-0 [&>button]:hidden";
/* Underline tabs: a navy line under the chosen one, as on Patients. */
const SEG_TRACK =
  "mt-7 flex items-end gap-1 overflow-x-auto overflow-y-hidden border-b border-[hsl(var(--card-border))]";
const segTab = (active: boolean) =>
  `-mb-px flex h-11 shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-4 text-[16px] transition ${FOCUS_RING} ${
    active
      ? "border-[hsl(var(--primary))] font-bold text-[hsl(var(--primary))]"
      : "border-transparent font-medium text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--primary))]"
  }`;
const ADD_BTN =
  `inline-flex h-11 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-[hsl(var(--primary))] px-5 text-[15px] font-bold text-[hsl(var(--primary-foreground))] shadow-[0_6px_14px_hsl(var(--primary)/.25)] transition hover:brightness-125 ${FOCUS_RING}`;
const MANAGE_BTN =
  `inline-flex h-11 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-[hsl(var(--primary))] bg-[hsl(var(--card))] px-5 text-[15px] font-bold text-[hsl(var(--primary))] transition hover:bg-[hsl(var(--muted))] ${FOCUS_RING}`;
const OUTLINE_BTN =
  `inline-flex h-10 items-center justify-center rounded-[10px] border-[1.5px] border-[hsl(var(--primary))] bg-[hsl(var(--card))] px-5 text-[14px] font-bold text-[hsl(var(--primary))] transition hover:bg-[hsl(var(--muted))] ${FOCUS_RING}`;

/* Search box with a magnifier. */
function SearchField({
  label, value, onChange, className = "",
}: { label: string; value: string; onChange: (v: string) => void; className?: string }) {
  return (
    <label className={`flex h-11 items-center gap-2.5 rounded-xl border border-[hsl(var(--input))] bg-[hsl(var(--card))] px-3.5 focus-within:border-[hsl(var(--primary))] focus-within:ring-2 focus-within:ring-[hsl(var(--accent)/.4)] ${className}`}>
      <Search size={16} className="shrink-0 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={label}
        aria-label={label}
        className="min-w-0 flex-1 bg-transparent text-[15px] text-[hsl(var(--primary))] !outline-none !ring-0 !shadow-none placeholder:text-[hsl(var(--muted-foreground))]"
      />
    </label>
  );
}

/* Compact select for the toolbar. */
function SelectField({
  label, value, onChange, children, className = "",
}: {
  label: string; value: string; onChange: React.ChangeEventHandler<HTMLSelectElement>;
  children: React.ReactNode; className?: string;
}) {
  return (
    <div className={`relative ${className}`}>
      <select
        value={value}
        onChange={onChange}
        aria-label={label}
        className={`h-11 w-full appearance-none rounded-xl border border-[hsl(var(--input))] bg-[hsl(var(--card))] pl-3.5 pr-9 text-[15px] font-semibold text-[hsl(var(--primary))] transition focus:border-[hsl(var(--primary))] ${FOCUS_RING}`}
      >
        {children}
      </select>
      <ChevronDown size={16} aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
    </div>
  );
}

/* Add / Edit service form: labels above the fields, as on Appointments. */
const FORM_LABEL = "mb-1.5 block text-[14px] font-bold text-[hsl(var(--primary))]";
const FORM_BOX =
  "h-11 w-full min-w-0 rounded-xl border border-[hsl(var(--input))] bg-[hsl(var(--card))] px-3.5 text-[15px] text-[hsl(var(--foreground))] placeholder:text-[hsl(var(--muted-foreground))] transition focus:border-[hsl(var(--primary))] focus:outline-none focus:ring-2 focus:ring-[hsl(var(--accent)/.3)]";
const FORM_READONLY = "!bg-[hsl(var(--muted))] !text-[hsl(var(--muted-foreground))]";
const FORM_CANCEL =
  `min-h-[44px] rounded-xl border border-[hsl(var(--primary))] bg-[hsl(var(--card))] px-6 text-[15px] font-bold text-[hsl(var(--primary))] transition hover:bg-[hsl(var(--muted))] disabled:opacity-40 ${FOCUS_RING}`;
const FORM_SAVE =
  `inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[hsl(var(--primary))] px-6 text-[15px] font-bold text-[hsl(var(--primary-foreground))] shadow-[0_6px_14px_hsl(var(--primary)/.25)] transition hover:brightness-125 disabled:opacity-45 disabled:shadow-none ${FOCUS_RING}`;
const PRICING_CHOICES: { key: "flat" | "weight_tiered" | "variable"; title: string; hint: string }[] = [
  { key: "flat", title: "Fixed price", hint: "Same price for every pet" },
  { key: "weight_tiered", title: "By pet weight", hint: "A price for each weight range" },
  { key: "variable", title: "Set at billing", hint: "Price is entered at the visit" },
];

interface ServiceCategory { id: string; name: string; sort_order: number; }

async function fetchServiceCategories(): Promise<ServiceCategory[]> {
  const { data, error } = await (supabase as any)
    .from("categories").select("id, name, sort_order").eq("type", "service")
    .order("sort_order").order("name");
  if (error) throw error;
  return data || [];
}

async function addServiceCategory(name: string) {
  const { error } = await (supabase as any)
    .from("categories").insert([{ name: name.trim(), type: "service" }]);
  if (error) throw error;
}

async function renameServiceCategory(id: string, name: string) {
  const { error } = await (supabase as any)
    .rpc("rename_service_category", { p_id: id, p_new_name: name.trim() });
  if (error) throw error;
}

async function deleteServiceCategory(id: string, moveTo: string | null) {
  const { error } = await (supabase as any)
    .rpc("delete_service_category", { p_id: id, p_move_to: moveTo });
  if (error) throw error;
}

function ManageServiceCategoriesDialog({
  open, onClose, categories, services, onAdded, onRenamed, onDeleted,
}: {
  open: boolean;
  onClose: () => void;
  categories: ServiceCategory[];
  services: Service[];
  onAdded?: (name: string) => void;
  onRenamed?: (oldName: string, newName: string) => void;
  onDeleted?: (name: string, movedTo: string | null) => void;
}) {
  const queryClient = useQueryClient();
  const [newName, setNewName] = useState("");
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ServiceCategory | null>(null);
  const [moveTo, setMoveTo] = useState("");
  const [deleting, setDeleting] = useState(false);

  const countFor = (name: string) => services.filter((s) => s.category === name).length;
  const isDuplicate = (name: string, exceptId?: string) =>
    categories.some((c) => c.id !== exceptId && c.name.toLowerCase() === name.toLowerCase());

  // Both queries: a rename or a move changes service rows too.
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["categories", "service"] });
    queryClient.invalidateQueries({ queryKey: ["services"] });
  };

  const close = () => {
    setNewName(""); setEditingId(null); setEditingName("");
    setDeleteTarget(null); setMoveTo("");
    onClose();
  };

  const handleAdd = async () => {
    const name = newName.trim();
    if (!name) return;
    if (isDuplicate(name)) { toast.error(`"${name}" already exists.`); return; }
    setAdding(true);
    try {
      await addServiceCategory(name);
      toast.success(`"${name}" added.`);
      setNewName("");
      onAdded?.(name);
      refresh();
    } catch (err: any) {
      toast.error(err?.message || "Couldn't add that category.");
    } finally { setAdding(false); }
  };

  const startEdit = (c: ServiceCategory) => { setEditingId(c.id); setEditingName(c.name); };

  const saveEdit = async () => {
    if (!editingId) return;
    const current = categories.find((c) => c.id === editingId);
    const name = editingName.trim();
    if (!name) { toast.error("Category name can't be empty."); return; }
    if (current && name === current.name) { setEditingId(null); return; }
    if (isDuplicate(name, editingId)) { toast.error(`"${name}" already exists.`); return; }
    setSaving(true);
    try {
      await renameServiceCategory(editingId, name);
      const n = current ? countFor(current.name) : 0;
      toast.success(n > 0 ? `Renamed. ${n} service${n === 1 ? "" : "s"} updated.` : "Renamed.");
      setEditingId(null);
      if (current) onRenamed?.(current.name, name);
      refresh();
    } catch (err: any) {
      toast.error(err?.message || "Couldn't rename that category.");
    } finally { setSaving(false); }
  };

  const deleteCount = deleteTarget ? countFor(deleteTarget.name) : 0;
  const moveOptions = deleteTarget ? categories.filter((c) => c.id !== deleteTarget.id) : [];
  const canConfirmDelete = deleteCount === 0 || !!moveTo;

  const handleDelete = async () => {
    if (!deleteTarget || !canConfirmDelete) return;
    setDeleting(true);
    try {
      await deleteServiceCategory(deleteTarget.id, deleteCount > 0 ? moveTo : null);
      toast.success(
        deleteCount > 0
          ? `"${deleteTarget.name}" removed. ${deleteCount} service${deleteCount === 1 ? "" : "s"} moved to "${moveTo}".`
          : `"${deleteTarget.name}" removed.`
      );
      onDeleted?.(deleteTarget.name, deleteCount > 0 ? moveTo : null);
      setDeleteTarget(null); setMoveTo("");
      refresh();
    } catch (err: any) {
      toast.error(err?.message || "Couldn't delete that category.");
    } finally { setDeleting(false); }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={(o) => { if (!o) close(); }}>
        <DialogContent className={`${DIALOG_BOX} max-h-[80vh] max-w-[560px]`}>
          <div className={DIALOG_HEAD}>
            <div className="min-w-0">
              <DialogTitle asChild>
                <h2 style={SERIF} className="text-[26px] font-bold leading-tight">Manage categories</h2>
              </DialogTitle>
              <DialogDescription className="mt-1 text-[13.5px] text-[hsl(var(--primary-foreground)/.8)]">How services are grouped</DialogDescription>
            </div>
            <button onClick={close} className={DIALOG_CLOSE}>
              Close
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
            <label htmlFor="svc-new-category" className={FORM_LABEL}>New category</label>
            <div className="flex items-start gap-3">
              <input
                id="svc-new-category"
                className={`${FORM_BOX} flex-1`}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") handleAdd(); }}
                placeholder="Category name"
                autoComplete="off"
              />
              <button onClick={handleAdd} disabled={adding || !newName.trim()} className={FORM_SAVE}>
                {adding ? <Loader2 className="h-4 w-4 animate-spin" aria-label="Adding" /> : "Add"}
              </button>
            </div>

            <div className="mt-5 overflow-hidden rounded-2xl border border-[hsl(var(--card-border))] bg-[hsl(var(--card))]">
              <div className="border-b border-[hsl(var(--card-border))] bg-[hsl(var(--muted))] px-4 py-2.5 text-[13px]">
                <span className="font-bold text-[hsl(var(--primary))]">Categories</span>
                <span className="ml-2 text-[hsl(var(--muted-foreground))]">{categories.length}</span>
              </div>
              {categories.length === 0 ? (
                <p className="px-4 py-8 text-center text-[14.5px] text-[hsl(var(--muted-foreground))]">
                  No categories yet. Add the first one above.
                </p>
              ) : (
                categories.map((c) => {
                  const n = countFor(c.name);
                  return (
                    <div key={c.id} className="flex items-center gap-3 border-b border-[hsl(var(--card-border))] px-4 py-2 last:border-b-0">
                      {editingId === c.id ? (
                        <>
                          <input
                            aria-label={`New name for ${c.name}`}
                            className={`${FORM_BOX} flex-1`}
                            value={editingName}
                            onChange={(e) => setEditingName(e.target.value)}
                            onKeyDown={(e) => { if (e.key === "Enter") saveEdit(); if (e.key === "Escape") setEditingId(null); }}
                            autoFocus
                          />
                          <button onClick={saveEdit} disabled={saving} className={FORM_SAVE}>
                            {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-label="Saving" /> : "Save"}
                          </button>
                          <button onClick={() => setEditingId(null)} className={`min-h-[44px] shrink-0 rounded px-2 text-[14px] font-bold text-[hsl(var(--muted-foreground))] hover:underline ${FOCUS_RING}`}>
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <span className="min-w-0 flex-1 break-words text-[15px] font-bold leading-snug text-[hsl(var(--primary))]">{c.name}</span>
                          <span className="shrink-0 text-[13px] text-[hsl(var(--muted-foreground))]">{n} service{n === 1 ? "" : "s"}</span>
                          <button
                            onClick={() => startEdit(c)}
                            aria-label={`Rename ${c.name}`}
                            className={`min-h-[44px] shrink-0 rounded px-2 text-[14px] font-bold text-[hsl(var(--primary))] underline ${FOCUS_RING}`}
                          >
                            Rename
                          </button>
                          <button
                            onClick={() => { setDeleteTarget(c); setMoveTo(""); }}
                            aria-label={`Delete ${c.name}`}
                            className={`min-h-[44px] shrink-0 rounded border-l border-[hsl(var(--card-border))] pl-3 pr-1 text-[14px] font-semibold text-[hsl(var(--destructive))] underline ${FOCUS_RING}`}
                          >
                            Delete
                          </button>
                        </>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
          <div className="shrink-0 border-t border-[hsl(var(--card-border))] bg-[hsl(var(--card))] px-6 py-4">
            <button onClick={close} className={`${FORM_SAVE} w-full`}>Done</button>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={!!deleteTarget}
        onOpenChange={(o) => { if (!o && !deleting) { setDeleteTarget(null); setMoveTo(""); } }}
      >
        <AlertDialogContent className="rounded-[28px] border border-[hsl(var(--card-border))] bg-[hsl(var(--card))]">
          <AlertDialogHeader>
            <AlertDialogTitle style={SERIF} className="text-[22px] font-bold leading-tight text-[hsl(var(--primary))]">Delete this category?</AlertDialogTitle>
            <AlertDialogDescription className="leading-relaxed text-[hsl(var(--muted-foreground))]">
              {deleteCount === 0 ? (
                <>
                  <span className="font-semibold text-[hsl(var(--foreground))]">{deleteTarget?.name}</span> has no
                  services in it, so nothing else changes.
                </>
              ) : (
                <>
                  <span className="font-semibold text-[hsl(var(--foreground))]">{deleteTarget?.name}</span> has{" "}
                  {deleteCount} service{deleteCount === 1 ? "" : "s"}. They move to the category you pick below as
                  part of the delete, so none of them are left without one.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>

          {deleteCount > 0 && (
            moveOptions.length === 0 ? (
              <p className="text-[14px] leading-relaxed text-[hsl(var(--muted-foreground))]">
                This is the only category. Add another one first, so these services have somewhere to go.
              </p>
            ) : (
              <div>
                <label htmlFor="svc-move-to" className={FORM_LABEL}>Move services to</label>
                <div className="relative">
                  <select
                    id="svc-move-to"
                    value={moveTo}
                    onChange={(e) => setMoveTo(e.target.value)}
                    className={`${FORM_BOX} appearance-none pr-10`}
                  >
                    <option value="">Select a category</option>
                    {moveOptions.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
                  </select>
                  <ChevronDown size={16} aria-hidden="true" className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
                </div>
              </div>
            )
          )}

          <AlertDialogFooter>
            <AlertDialogCancel className={`${FORM_CANCEL} mt-0`} disabled={deleting}>Keep category</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); handleDelete(); }}
              disabled={deleting || !canConfirmDelete || (deleteCount > 0 && moveOptions.length === 0)}
              className="min-h-[44px] rounded-xl bg-[hsl(var(--destructive))] px-6 text-[15px] font-bold text-[hsl(var(--destructive-foreground))] hover:opacity-90 disabled:opacity-45"
            >
              {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : "Delete category"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export default function Services() {
  const queryClient = useQueryClient();
  const { data: services = [], isLoading } = useQuery({ queryKey: ["services"], queryFn: fetchServices });
  const { data: categories = [], isLoading: categoriesLoading } = useQuery({
    queryKey: ["categories", "service"],
    queryFn: fetchServiceCategories,
  });

  const [search, setSearch] = useState("");
  const [pricingFilter, setPricingFilter] = useState<PricingFilter>("all");
  const [categoryFilter, setCategoryFilter] = useState("");
  /* Categories the person has folded shut. While searching, every match stays
     open so nothing is hidden. */
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [showDialog, setShowDialog] = useState(false);
  const [showManageCategories, setShowManageCategories] = useState(false);
  const [editTarget, setEditTarget] = useState<Service | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Service | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const [name, setName] = useState("");
  const [category, setCategory] = useState<string>("");
  const [pricingType, setPricingType] = useState<"flat" | "weight_tiered" | "variable">("flat");
  const [price, setPrice] = useState("");
  const [tiers, setTiers] = useState<TierInput[]>([
    { min_weight: 0, max_weight: 5, price: 0 },
  ]);

  /* A remembered category that was renamed or deleted would filter everything
     out of a list the dropdown can't show, so it falls back to all. */
  const activeCategory = categories.some((c) => c.name === categoryFilter) ? categoryFilter : "";

  const filtered = services.filter((s) => {
    const q = search.trim().toLowerCase();
    const matchesSearch = !q || s.name.toLowerCase().includes(q) || (s.category ?? "").toLowerCase().includes(q);
    const matchesPricing = pricingFilter === "all" || s.pricing_type === pricingFilter;
    const matchesCategory = !activeCategory || s.category === activeCategory;
    return matchesSearch && matchesPricing && matchesCategory;
  });

  const searching = search.trim() !== "";
  const hasFilters = searching || pricingFilter !== "all" || !!activeCategory;
  const clearFilters = () => { setSearch(""); setPricingFilter("all"); setCategoryFilter(""); };

  const counts = {
    total: services.length,
    flat: services.filter((s) => s.pricing_type === "flat").length,
    weight: services.filter((s) => s.pricing_type === "weight_tiered").length,
    variable: services.filter((s) => s.pricing_type === "variable").length,
  };

  const knownCategories = new Set(categories.map((c) => c.name));
  const grouped = [
    ...categories.map((c) => ({
      category: c.name,
      uncategorized: false,
      items: filtered.filter((s) => s.category === c.name),
    })),
    {
      category: "Uncategorized",
      uncategorized: true,
      items: filtered.filter((s) => !knownCategories.has(s.category)),
    },
  ].filter((g) => g.items.length > 0);

  const isClosed = (cat: string) => !searching && !!collapsed[cat];
  const toggleGroup = (cat: string) => setCollapsed((c) => ({ ...c, [cat]: !c[cat] }));
  const expandAll = () => setCollapsed({});
  const collapseAll = () => setCollapsed(Object.fromEntries(grouped.map((g) => [g.category, true])));

  const resetForm = () => {
    setName(""); setCategory(""); setPricingType("flat");
    setPrice(""); setTiers([{ min_weight: 0, max_weight: 5, price: 0 }]);
  };

  const openAdd = () => {
    resetForm();
    setCategory(categories[0]?.name ?? "");
    setEditTarget(null);
    setShowDialog(true);
  };

  const openEdit = (s: Service) => {
    setEditTarget(s);
    setName(s.name);

    setCategory(knownCategories.has(s.category) ? s.category : "");
    setPricingType(s.pricing_type);
    setPrice(s.price != null ? String(s.price) : "");
    setTiers(
      s.tiers.length > 0
        ? s.tiers.map((t) => ({ min_weight: t.min_weight, max_weight: t.max_weight, price: t.price }))
        : [{ min_weight: 0, max_weight: 5, price: 0 }]
    );
    setShowDialog(true);
  };

  const closeDialog = () => { setShowDialog(false); setEditTarget(null); resetForm(); };

  const priceOk = pricingType !== "flat" || (Number.isInteger(Number(price)) && Number(price) > 0);
  // Range problems (overlaps, gaps, backwards ranges) are shown under the
  // tiers; a missing price just keeps Save switched off.
  const rangeProblem = pricingType === "weight_tiered" ? tierRangeProblem(tiers) : null;
  const tiersOk = pricingType !== "weight_tiered" || (!rangeProblem && tiers.every((t) => t.price > 0));
  const canSave = !!name.trim() && !!category && priceOk && tiersOk;

  const handleSave = async () => {
    if (!name.trim()) { toast.error("Service name is required."); return; }
    if (!category) { toast.error("Choose a category for this service."); return; }
    if (!priceOk) { toast.error("Set a whole-peso price above ₱0 for this service."); return; }
    if (rangeProblem) { toast.error(rangeProblem); return; }
    if (!tiersOk) { toast.error("Every weight tier needs a price."); return; }

    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        category,
        pricing_type: pricingType,
        price: pricingType === "flat" ? parseInt(price, 10) : null,
        // Notes are no longer edited here. An existing service keeps what
        // it already has, so saving never wipes it.
        notes: editTarget?.notes ?? null,
        tiers: pricingType === "weight_tiered" ? tiers : [],
      };
      if (editTarget) {
        await updateService(editTarget.id, payload);
        toast.success("Service updated.");
      } else {
        await addService(payload);
        toast.success("Service added.");
        // Make sure the new service isn't hidden inside a folded category.
        setCollapsed((c) => ({ ...c, [category]: false }));
      }
      queryClient.invalidateQueries({ queryKey: ["services"] });
      closeDialog();
    } catch { toast.error("Failed to save service."); } finally { setSaving(false); }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteService(deleteTarget.id);
      toast.success("Service deleted.");
      queryClient.invalidateQueries({ queryKey: ["services"] });
      setDeleteTarget(null);
      if (showDialog) closeDialog();
    } catch { toast.error("Failed to delete service."); } finally { setDeleting(false); }
  };

  const addTier = () => {
    const last = tiers[tiers.length - 1];
    setTiers([...tiers, { min_weight: last?.max_weight ?? 0, max_weight: (last?.max_weight ?? 0) + 5, price: 0 }]);
  };
  /* Changing a tier's "To" also moves the next tier's "From", so the tiers
     always join up with no gap or overlap. */
  const updateTier = (i: number, field: keyof TierInput, value: number) => {
    setTiers(tiers.map((t, idx) => {
      if (idx === i) return { ...t, [field]: value };
      if (field === "max_weight" && idx === i + 1) return { ...t, min_weight: value };
      return t;
    }));
  };
  const removeTier = (i: number) => {
    if (tiers.length === 1) return;
    const left = tiers.filter((_, idx) => idx !== i);
    setTiers(left.map((t, idx) => {
      if (idx === 0) return i === 0 ? { ...t, min_weight: tiers[0].min_weight } : t;
      return { ...t, min_weight: left[idx - 1].max_weight };
    }));
  };

  const renderPrice = (s: Service) => {
    if (s.pricing_type === "flat") {
      return (
        <span className="text-[14px] font-bold tabular-nums">{money(s.price ?? 0)}</span>
      );
    }
    if (s.pricing_type === "weight_tiered") {
      if (s.tiers.length === 0) {
        return <p className="text-[14px] text-[hsl(var(--destructive))]">No tiers set</p>;
      }
      const prices = s.tiers.map((t) => t.price);
      const min = Math.min(...prices), max = Math.max(...prices);
      return (
        <div className="min-w-0">
          <p className="truncate text-[14px] font-bold tabular-nums">
            {money(min)}{min !== max && ` – ${money(max)}`}
          </p>
          <p className="mt-0.5 text-[12.5px] text-[hsl(var(--muted-foreground))]">
            {s.tiers.length} weight tier{s.tiers.length === 1 ? "" : "s"}
          </p>
        </div>
      );
    }
    return <p className="text-[14px] text-[hsl(var(--muted-foreground))]">Set at billing</p>;
  };

  const loading = isLoading || categoriesLoading;

  const TABS: { key: PricingFilter; label: string; n: number }[] = [
    { key: "all", label: "All services", n: counts.total },
    { key: "flat", label: "Fixed price", n: counts.flat },
    { key: "weight_tiered", label: "By pet weight", n: counts.weight },
    { key: "variable", label: "Set at billing", n: counts.variable },
  ];

  return (
    <AdminLayout bare>
      <div className="text-[hsl(var(--foreground))]">
        <div className="mx-auto w-full max-w-[1440px] px-5 pb-12 pt-8 sm:px-8 lg:px-10">

        {/* ── Header ── */}
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="display-face text-[36px] font-extrabold leading-[1.15] text-[hsl(var(--primary))]">Services</h1>
            <p className="mt-1.5 text-[15px] text-[hsl(var(--muted-foreground))]">Treatments and prices</p>
          </div>
          {/* Desktop: the bell sits in the title lane. Phones have it in the slim top bar. */}
          <div className="hidden shrink-0 lg:block">
            <NotificationBell />
          </div>
        </header>

        {/* ── Pricing tabs, then search, category and actions ── */}
        <div className="flex flex-col">
          <div role="group" aria-label="Pricing type" className={SEG_TRACK}>
            {TABS.map((t) => {
              const active = pricingFilter === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setPricingFilter(t.key)}
                  aria-pressed={active}
                  className={segTab(active)}
                >
                  {t.label}
                  <span
                    className={`inline-flex h-5 min-w-[22px] items-center justify-center rounded-full px-1.5 text-[12px] font-bold tabular-nums ${
                      active
                        ? "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                        : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]"
                    } ${t.n === 0 && !active ? "opacity-50" : ""}`}
                  >
                    {loading ? "—" : t.n}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-3">
            <SearchField
              label="Search services"
              value={search}
              onChange={setSearch}
              className="min-w-[200px] max-w-[460px] flex-1 basis-[240px]"
            />
            <SelectField
              label="Category"
              value={activeCategory}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="min-w-[180px] shrink-0"
            >
              <option value="">All categories</option>
              {categories.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
            </SelectField>
            <div className="flex-1" />
            <button
              onClick={() => setShowManageCategories(true)}
              className={MANAGE_BTN}
            >
              <Settings2 size={16} aria-hidden="true" />
              Manage categories
            </button>
            <button onClick={openAdd} className={ADD_BTN}>
              <Plus size={16} strokeWidth={2.5} aria-hidden="true" />
              Add service
            </button>
          </div>
        </div>

        {/* ── Table ── */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 px-1">
            <p className="text-[13px] text-[hsl(var(--muted-foreground))]">
              {hasFilters
                ? `${filtered.length} of ${services.length} shown`
                : `${services.length} service${services.length === 1 ? "" : "s"} · ${categories.length} categor${categories.length === 1 ? "y" : "ies"}`}
            </p>
            <div className="flex items-center gap-2 text-[14px]">
              {hasFilters && (
                <>
                  <button
                    type="button"
                    onClick={clearFilters}
                    className={`font-bold text-[hsl(var(--primary))] underline ${FOCUS_RING}`}
                  >
                    Clear filters
                  </button>
                  <span aria-hidden="true" className="text-[hsl(var(--muted-foreground))]">·</span>
                </>
              )}
              <button type="button" onClick={expandAll} className={`font-bold text-[hsl(var(--primary))] underline ${FOCUS_RING}`}>
                Expand all
              </button>
              <span aria-hidden="true" className="text-[hsl(var(--muted-foreground))]">·</span>
              <button type="button" onClick={collapseAll} className={`font-bold text-[hsl(var(--primary))] underline ${FOCUS_RING}`}>
                Collapse all
              </button>
            </div>
          </div>
        <div className={PANEL}>
          <div className={`${TABLE_HEAD} ${ROW_GRID}`}>
            <span>Service</span>
            <span>Pricing</span>
            <span>Price</span>
            <span className="text-right">Action</span>
          </div>

          {loading ? (
            <div className="flex justify-center py-16" role="status" aria-live="polite">
              <Loader2 className="h-6 w-6 animate-spin text-[hsl(var(--primary))]" aria-hidden="true" />
              <span className="sr-only">Loading</span>
            </div>
          ) : grouped.length === 0 ? (
            <div className="p-14 text-center">
              <Stethoscope className="mx-auto text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
              <p className="mt-3 text-[14px] font-bold">
                {hasFilters ? "No services match your filters" : "No services yet"}
              </p>
              <p className="mx-auto mt-1 max-w-sm text-[12.5px] text-[hsl(var(--muted-foreground))]">
                {hasFilters
                  ? "Try a different term, or clear the filters to see everything."
                  : "Add the treatments your clinic offers so they can be booked and billed."}
              </p>
              {hasFilters ? (
                <button onClick={clearFilters} className={`${OUTLINE_BTN} mx-auto mt-4`}>
                  Clear filters
                </button>
              ) : (
                <button onClick={openAdd} className={`${ADD_BTN} mx-auto mt-4`}>
                  Add your first service
                </button>
              )}
            </div>
          ) : (
            grouped.map((group) => {
              const closed = isClosed(group.category);
              const panelId = `svc-group-${group.category.replace(/\W+/g, "-")}`;
              return (
                <section key={group.category}>
                  <button
                    type="button"
                    onClick={() => toggleGroup(group.category)}
                    aria-expanded={!closed}
                    aria-controls={panelId}
                    disabled={searching}
                    className={`flex w-full items-center gap-2.5 border-t border-[hsl(var(--card-border))] bg-[hsl(var(--muted))] px-4 py-2.5 text-left text-[14px] transition hover:bg-[hsl(var(--secondary)/.5)] disabled:cursor-default ${FOCUS_RING}`}
                  >
                    <ChevronDown
                      size={16}
                      aria-hidden="true"
                      className={`shrink-0 text-[hsl(var(--muted-foreground))] transition-transform ${closed ? "-rotate-90" : ""}`}
                    />
                    <span className="font-bold text-[hsl(var(--primary))]">{group.category}</span>
                    <span className="font-medium text-[hsl(var(--muted-foreground))]">
                      {group.items.length} service{group.items.length === 1 ? "" : "s"}
                    </span>
                    {group.uncategorized && (
                      <span className="font-medium text-[hsl(var(--muted-foreground))]">
                        · edit a service to give it a category
                      </span>
                    )}
                  </button>

                  {!closed && (
                    <div id={panelId}>
                      {group.items.map((s) => (
                        <div
                          key={s.id}
                          className={`grid gap-3 gap-x-4 border-t border-[hsl(var(--card-border))] px-4 py-3.5 transition hover:bg-[hsl(var(--muted)/.5)] lg:items-center ${ROW_GRID}`}
                        >
                          <p className="min-w-0 text-[14px] font-bold">{s.name}</p>

                          <div>
                            <span className={`inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[13px] font-bold ${
                              PRICING_PILL[s.pricing_type] ?? PRICING_PILL.variable
                            }`}>
                              {s.pricing_type === "weight_tiered" && <Scale size={13} aria-hidden="true" />}
                              {PRICING_LABEL[s.pricing_type]}
                            </span>
                          </div>

                          <div className="min-w-0">{renderPrice(s)}</div>

                          <div className="flex items-center justify-start gap-1 lg:justify-end">
                            <button
                              onClick={() => openEdit(s)}
                              aria-label={`Edit ${s.name}`}
                              className={`flex h-9 items-center justify-center rounded-[10px] border-[1.5px] border-[hsl(var(--primary))] bg-[hsl(var(--card))] px-4 text-[14px] font-bold text-[hsl(var(--primary))] transition hover:bg-[hsl(var(--muted))] ${FOCUS_RING}`}
                            >
                              Edit
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              );
            })
          )}

          {!loading && grouped.length > 0 && (
            <div className="border-t border-[hsl(var(--card-border))] px-4 py-3.5">
              <p className="text-[14px] text-[hsl(var(--muted-foreground))]">
                Showing <strong className="text-[hsl(var(--foreground))]">{filtered.length}</strong> of {services.length} service{services.length === 1 ? "" : "s"}
              </p>
            </div>
          )}
        </div>
        </div>
      </div>

      {/* Add / Edit dialog */}
      <Dialog open={showDialog} onOpenChange={(open) => { if (!open && !saving) closeDialog(); }}>
        <DialogContent className={`${DIALOG_BOX} max-h-[94vh] max-w-[560px]`}>
          <div className={DIALOG_HEAD}>
            <div className="min-w-0">
              <DialogTitle asChild>
                <h2 style={SERIF} className="text-[26px] font-bold leading-tight">
                  {editTarget ? "Edit service" : "Add service"}
                </h2>
              </DialogTitle>
              <DialogDescription className="mt-1 text-[13.5px] text-[hsl(var(--primary-foreground)/.8)]">
                {editTarget
                  ? "Change this service's name, category and price."
                  : "Add a treatment your clinic offers so it can be booked and billed."}
              </DialogDescription>
            </div>
            <button onClick={closeDialog} disabled={saving} className={DIALOG_CLOSE}>
              Close
            </button>
          </div>

          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-6">
            <div>
              <label htmlFor="svc-name" className={FORM_LABEL}>Service name</label>
              <input
                id="svc-name"
                className={FORM_BOX}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Service name"
                autoComplete="off"
              />
            </div>

            <div>
              <div className="flex items-baseline justify-between gap-3">
                <label htmlFor="svc-category" className={FORM_LABEL}>Category</label>
                <button
                  type="button"
                  onClick={() => setShowManageCategories(true)}
                  className={`mb-1.5 rounded text-[13.5px] font-bold text-[hsl(var(--primary))] underline ${FOCUS_RING}`}
                >
                  Manage categories
                </button>
              </div>
              <div className="relative">
                <select
                  id="svc-category"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className={`${FORM_BOX} appearance-none pr-10`}
                >
                  <option value="">Select a category</option>
                  {categories.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
                </select>
                <ChevronDown size={16} aria-hidden="true" className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
              </div>
              {categories.length === 0 && (
                <p className="mt-1.5 text-[13px] text-[hsl(var(--muted-foreground))]">No categories yet. Use Manage categories to add the first one.</p>
              )}
            </div>

            <fieldset>
              <legend className={FORM_LABEL}>How it&apos;s priced</legend>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                {PRICING_CHOICES.map((o) => {
                  const on = pricingType === o.key;
                  return (
                    <label
                      key={o.key}
                      className={`block min-h-[84px] cursor-pointer rounded-xl border-[1.5px] p-3 transition focus-within:ring-2 focus-within:ring-[hsl(var(--accent)/.4)] ${
                        on
                          ? "border-[hsl(var(--primary))] bg-[hsl(var(--secondary)/.5)]"
                          : "border-[hsl(var(--input))] bg-[hsl(var(--card))] hover:bg-[hsl(var(--muted)/.5)]"
                      }`}
                    >
                      <input
                        type="radio"
                        name="pricing-type"
                        value={o.key}
                        checked={on}
                        onChange={() => setPricingType(o.key)}
                        className="mr-1.5 align-[-2px] accent-[hsl(var(--primary))]"
                      />
                      <b className="text-[14px] text-[hsl(var(--primary))]">{o.title}</b>
                      <span className="mt-1 block text-[12.5px] leading-snug text-[hsl(var(--muted-foreground))]">{o.hint}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            {pricingType === "flat" && (
              <div>
                <label htmlFor="svc-price" className={FORM_LABEL}>Price (₱)</label>
                <div className="relative">
                  <span aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 font-bold text-[hsl(var(--muted-foreground))]">₱</span>
                  <input
                    id="svc-price"
                    type="number" min="1" step="1" inputMode="numeric"
                    className={`${FORM_BOX} pl-8`}
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                    placeholder="0"
                  />
                </div>
                {price !== "" && !priceOk ? (
                  <p role="alert" className="mt-1.5 text-[14px] text-[hsl(var(--destructive))]">Needs a whole amount above ₱0, like 150.</p>
                ) : (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {[50, 100, 500].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setPrice(String((parseInt(price, 10) || 0) + n))}
                        className={`h-10 rounded-full border-[1.5px] border-[hsl(var(--primary))] bg-[hsl(var(--card))] px-4 text-[14px] font-bold text-[hsl(var(--primary))] transition hover:bg-[hsl(var(--muted))] ${FOCUS_RING}`}
                      >
                        +{n}
                      </button>
                    ))}
                    <span className="text-[13px] text-[hsl(var(--muted-foreground))]">Whole pesos only, like 150.</span>
                  </div>
                )}
              </div>
            )}

            {pricingType === "variable" && (
              <div className="rounded-xl border border-[hsl(var(--teal)/.25)] bg-[hsl(var(--secondary)/.45)] px-4 py-3 text-[14.5px] leading-snug text-[hsl(var(--foreground))]">
                The price is entered by staff when the visit is billed. This service shows <b>Set at billing</b> in the list.
              </div>
            )}

            {pricingType === "weight_tiered" && (
              <div>
                <span className={FORM_LABEL}>Weight tiers</span>
                <div className="hidden grid-cols-[90px_90px_minmax(0,1fr)_76px] gap-x-2.5 pb-1.5 text-[12px] font-bold uppercase tracking-[.06em] text-[hsl(var(--muted-foreground))] sm:grid">
                  <span>From (kg)</span><span>To (kg)</span><span>Price (₱)</span><span />
                </div>
                <div className="space-y-3 sm:space-y-2">
                  {tiers.map((t, i) => (
                    <div key={i} className="grid grid-cols-2 items-end gap-2 sm:grid-cols-[90px_90px_minmax(0,1fr)_76px] sm:items-center sm:gap-x-2.5">
                      <div>
                        <span className="mb-1 block text-[12px] font-bold uppercase tracking-[.06em] text-[hsl(var(--muted-foreground))] sm:hidden">From (kg)</span>
                        <input
                          aria-label={`Tier ${i + 1} from, kg`}
                          type="number" min="0" step="1" inputMode="numeric"
                          className={`${FORM_BOX} ${i > 0 ? FORM_READONLY : ""}`}
                          readOnly={i > 0}
                          value={String(t.min_weight)}
                          onChange={(e) => updateTier(i, "min_weight", parseInt(e.target.value, 10) || 0)}
                        />
                      </div>
                      <div>
                        <span className="mb-1 block text-[12px] font-bold uppercase tracking-[.06em] text-[hsl(var(--muted-foreground))] sm:hidden">To (kg)</span>
                        <input
                          aria-label={`Tier ${i + 1} to, kg`}
                          type="number" min="0" step="1" inputMode="numeric"
                          className={FORM_BOX}
                          value={String(t.max_weight)}
                          onChange={(e) => updateTier(i, "max_weight", parseInt(e.target.value, 10) || 0)}
                        />
                      </div>
                      <div className="col-span-2 sm:col-span-1">
                        <span className="mb-1 block text-[12px] font-bold uppercase tracking-[.06em] text-[hsl(var(--muted-foreground))] sm:hidden">Price (₱)</span>
                        <div className="relative">
                          <span aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 font-bold text-[hsl(var(--muted-foreground))]">₱</span>
                          <input
                            aria-label={`Tier ${i + 1} price`}
                            type="number" min="0" step="1" inputMode="numeric"
                            className={`${FORM_BOX} pl-8`}
                            value={String(t.price)}
                            onChange={(e) => updateTier(i, "price", parseInt(e.target.value, 10) || 0)}
                          />
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeTier(i)}
                        disabled={tiers.length === 1}
                        aria-label={`Remove tier ${i + 1}`}
                        className={`col-span-2 min-h-[44px] justify-self-start rounded px-1 text-[14px] font-bold text-[hsl(var(--destructive))] underline disabled:no-underline disabled:opacity-35 sm:col-span-1 ${FOCUS_RING}`}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={addTier}
                  className={`mt-3 min-h-[44px] rounded-xl border-[1.5px] border-[hsl(var(--primary))] bg-[hsl(var(--card))] px-4 text-[14px] font-bold text-[hsl(var(--primary))] transition hover:bg-[hsl(var(--muted))] ${FOCUS_RING}`}
                >
                  + Add tier
                </button>
                {rangeProblem ? (
                  <p role="alert" className="mt-2 text-[14px] text-[hsl(var(--destructive))]">{rangeProblem}</p>
                ) : (
                  <p className="mt-2 text-[13px] text-[hsl(var(--muted-foreground))]">
                    Each tier starts where the one before it ends, so every weight has a price. Every tier needs a price.
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center justify-end gap-3 border-t border-[hsl(var(--card-border))] bg-[hsl(var(--card))] px-6 py-4">
            {editTarget && (
              <button
                type="button"
                onClick={() => setDeleteTarget(editTarget)}
                disabled={saving}
                className={`mr-auto min-h-[44px] rounded px-2 text-[15px] font-bold text-[hsl(var(--destructive))] hover:underline ${FOCUS_RING}`}
              >
                Delete service
              </button>
            )}
            <button onClick={closeDialog} disabled={saving} className={FORM_CANCEL}>Cancel</button>
            <button onClick={handleSave} disabled={saving || !canSave} className={FORM_SAVE}>
              {saving
                ? <><Loader2 size={15} className="animate-spin" /> Saving…</>
                : editTarget ? "Save changes" : "Add service"}
            </button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Delete confirmation */}
      <AlertDialog
        open={!!deleteTarget}
        onOpenChange={(open) => { if (!open && !deleting) setDeleteTarget(null); }}
      >
        <AlertDialogContent className="rounded-[28px] border border-[hsl(var(--card-border))] bg-[hsl(var(--card))]">
          <AlertDialogHeader>
            <AlertDialogTitle style={SERIF} className="text-[22px] font-bold leading-tight text-[hsl(var(--primary))]">{deleteTarget ? `Delete ${deleteTarget.name}?` : "Delete service?"}</AlertDialogTitle>
            <AlertDialogDescription className="leading-relaxed text-[hsl(var(--muted-foreground))]">
              It will be removed from the service list and can no longer be added to invoices.
              This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className={`${FORM_CANCEL} mt-0`} disabled={deleting}>Keep service</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); handleDelete(); }}
              disabled={deleting}
              className="min-h-[44px] rounded-xl bg-[hsl(var(--destructive))] px-6 text-[15px] font-bold text-[hsl(var(--destructive-foreground))] hover:opacity-90 disabled:opacity-45"
            >
              {deleting ? "Deleting…" : "Delete service"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ManageServiceCategoriesDialog
        open={showManageCategories}
        onClose={() => setShowManageCategories(false)}
        categories={categories}
        services={services}
        onAdded={(n) => { if (showDialog) setCategory(n); }}
        onRenamed={(o, n) => {
          setCategory((cur) => (cur === o ? n : cur));
          setCategoryFilter((cur) => (cur === o ? n : cur));
        }}
        onDeleted={(n, to) => {
          setCategory((cur) => (cur === n ? (to ?? "") : cur));
          setCategoryFilter((cur) => (cur === n ? "" : cur));
        }}
      />
    </AdminLayout>
  );
}
