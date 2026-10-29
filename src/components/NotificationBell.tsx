import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { fetchNotifications, isAwaitingAppointmentAlert } from "@/api/notifications";
import { fetchProducts } from "@/api/products";
import { fetchInventory } from "@/api/inventory";

const LOW_STOCK_THRESHOLD = 10;
const needsRestock = (stock: number | null | undefined) => (stock ?? 0) <= LOW_STOCK_THRESHOLD;

export function NotificationBell() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const { data: notifications = [] } = useQuery({
    queryKey: ["bell-notifications"],
    queryFn: fetchNotifications,
    staleTime: 15_000,
  });
  const { data: products = [] } = useQuery({
    queryKey: ["products"],
    queryFn: fetchProducts,
    staleTime: 15_000,
  });
  const { data: inventory = [] } = useQuery({
    queryKey: ["inventory"],
    queryFn: fetchInventory,
    staleTime: 15_000,
  });

  useEffect(() => {
    const channelName = `notifications-bell-${Math.random().toString(36).slice(2)}`;
    const channel = (supabase as any)
      .channel(channelName)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "notifications" },
        () => void queryClient.invalidateQueries({ queryKey: ["bell-notifications"] })
      )
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [queryClient]);

  const awaitingUnread = notifications.filter(
    (n) => isAwaitingAppointmentAlert(n) && !n.is_read
  ).length;
  const stockAlerts =
    products.filter((p) => needsRestock(p.stock)).length +
    inventory.filter((i) => needsRestock(i.stock)).length;
  const total = awaitingUnread + stockAlerts;

  /* Below lg the bell sits on the navy top bar: round, light icon.
     From lg up it matches the Appointments header: a 44px rounded square
     with a navy outline and a navy icon, with the count badge overlapping
     its top-right corner. */
  return (
    <button
      onClick={() => navigate("/notifications")}
      aria-label={total > 0 ? `Notifications, ${total} need attention` : "Notifications"}
      title="Notifications"
      className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[hsl(var(--primary-foreground))] transition hover:bg-[hsl(var(--primary-foreground)/.1)] lg:rounded-xl lg:border-[1.5px] lg:border-[hsl(var(--primary))] lg:bg-white/60 lg:text-[hsl(var(--primary))] lg:hover:bg-white"
    >
      <Bell size={23} strokeWidth={1.8} />
      {total > 0 && (
        <span className="absolute right-0 top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-[hsl(var(--destructive))] px-1 text-[11px] font-bold leading-none text-[hsl(var(--destructive-foreground))] ring-2 ring-[hsl(var(--primary))] lg:-right-2 lg:-top-2 lg:ring-0">
          {total > 99 ? "99+" : total}
        </span>
      )}
    </button>
  );
}
