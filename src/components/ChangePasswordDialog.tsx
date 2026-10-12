import { useState, type InputHTMLAttributes, type ReactNode } from "react";
import { Check, Eye, EyeOff, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { useAdminStore } from "@/store/adminStore";
import { PASSWORD_MAX, PASSWORD_RULES, passwordProblem } from "@/lib/passwordPolicy";

/* ══════════════════ Change password ══════════════════
   Opened from the profile menu in AdminLayout. Lives in its own file so
   AdminLayout stays about the page frame.

   One show/hide state drives all three fields (there's no real reason to
   reveal one and not the others), but every field carries its own eye so
   the control is always right where you're looking. */

/* Floating-label field, same as FloatInput on the Appointments screen:
   the label sits inside the field and moves up once it has focus or a
   value. Pure CSS — `placeholder=" "` lets `placeholder-shown` tell an
   empty field from a filled one. */
function FloatField({
  id, label, error, right, ...input
}: InputHTMLAttributes<HTMLInputElement> & {
  id: string;
  label: string;
  error?: boolean;
  right?: ReactNode;
}) {
  return (
    <div className="relative">
      <input
        id={id}
        placeholder=" "
        aria-invalid={error || undefined}
        {...input}
        className={
          "peer h-[52px] w-full rounded-[16px] border-[1.5px] bg-[hsl(var(--card))] pb-0 pl-4 pt-[18px] text-[16px] font-medium " +
          "text-[hsl(var(--foreground))] outline-none transition focus:outline-none focus:!shadow-none " +
          "focus:border-[hsl(var(--primary))] disabled:opacity-50 " +
          (right ? "pr-12 " : "pr-4 ") +
          (error ? "border-[hsl(var(--destructive))]" : "border-[hsl(var(--input))]")
        }
      />
      <label
        htmlFor={id}
        className={
          "pointer-events-none absolute left-4 top-1.5 text-[12px] font-medium leading-4 text-[hsl(var(--muted-foreground))] transition-all " +
          "peer-placeholder-shown:top-[14px] peer-placeholder-shown:text-[16px] peer-placeholder-shown:font-normal peer-placeholder-shown:leading-6 " +
          "peer-focus:top-1.5 peer-focus:text-[12px] peer-focus:font-medium peer-focus:leading-4"
        }
      >
        {label}
      </label>
      {right}
    </div>
  );
}

function EyeButton({ shown, onClick }: { shown: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={shown ? "Hide passwords" : "Show passwords"}
      aria-pressed={shown}
      className="absolute right-1.5 top-1.5 flex h-10 w-10 items-center justify-center rounded-full text-[hsl(var(--muted-foreground))] transition hover:bg-[hsl(var(--muted))]"
    >
      {shown ? <EyeOff size={18} /> : <Eye size={18} />}
    </button>
  );
}

export default function ChangePasswordDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const email = useAdminStore((s) => s.email);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [saving, setSaving] = useState(false);

  const reset = () => { setCurrent(""); setNext(""); setConfirm(""); setShow(false); };
  const close = () => { reset(); onClose(); };

  const rulesOk = PASSWORD_RULES.every((r) => r.test(next));
  const mismatch = confirm.length > 0 && next !== confirm;
  const same = next.length > 0 && current.length > 0 && next === current;
  const ready = !!current && rulesOk && !!confirm && !mismatch && !same;
  const message = same
    ? "The new password can't be the same as the current one."
    : mismatch
      ? "Those passwords don't match."
      : null;

  const handleSave = async () => {
    if (!current || !next || !confirm) { toast.error("Fill in every field."); return; }
    if (next !== confirm) { toast.error("Those passwords don't match."); return; }
    const pwProblem = passwordProblem(next);
    if (pwProblem) { toast.error(pwProblem); return; }
    if (next === current) { toast.error("Choose a password different from your current one."); return; }

    setSaving(true);
    // Prove it's really you first. An unlocked screen is enough to open
    // this dialog, but not to know the password it's asking for.
    const { error: verifyError } = await supabase.auth.signInWithPassword({
      email: email ?? "",
      password: current,
    });
    if (verifyError) {
      setSaving(false);
      toast.error("Your current password is incorrect.");
      return;
    }

    const { error } = await supabase.auth.updateUser({ password: next });
    setSaving(false);

    if (error) { toast.error(error.message); return; }
    toast.success("Password updated.");
    close();
  };

  const toggle = () => setShow((v) => !v);

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !saving) close(); }}>
      <DialogContent className="!flex max-h-[94vh] max-w-[480px] flex-col gap-0 overflow-hidden rounded-[28px] border border-[hsl(var(--card-border))] bg-[hsl(var(--background))] p-0 [&>button]:hidden">
        <div className="flex shrink-0 items-start justify-between gap-3 px-6 pb-0 pt-6">
          <div className="min-w-0">
            <p className="mb-2 text-[13px] font-bold uppercase tracking-[.14em] text-[hsl(var(--muted-foreground))]">
              Security
            </p>
            <h2 className="text-[28px] font-bold leading-[34px] tracking-[-.02em]">Change password</h2>
            <p className="mt-1.5 text-[15px] leading-[22px] text-[hsl(var(--muted-foreground))]">
              Use something you don&apos;t use anywhere else.
            </p>
          </div>
          <button
            onClick={close}
            disabled={saving}
            className="rounded-full px-1 py-2 text-[15px] font-bold text-[hsl(var(--primary))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--accent))]"
          >
            Close
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-3 pt-5">
          <div className="space-y-3">
            <FloatField
              id="cp-current"
              label="Current password"
              type={show ? "text" : "password"}
              autoComplete="current-password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              right={<EyeButton shown={show} onClick={toggle} />}
            />
            <FloatField
              id="cp-new"
              label="New password"
              type={show ? "text" : "password"}
              autoComplete="new-password"
              maxLength={PASSWORD_MAX}
              value={next}
              onChange={(e) => setNext(e.target.value)}
              right={<EyeButton shown={show} onClick={toggle} />}
            />
          </div>

          {/* The rules, ticking off as they're met */}
          <ul className="mb-3 mt-3 px-2" aria-label="Password requirements" aria-live="polite">
            {PASSWORD_RULES.map((r) => {
              const ok = r.test(next);
              return (
                <li
                  key={r.id}
                  className={`flex items-center gap-2.5 py-[3px] text-[14px] leading-5 transition-colors ${
                    ok ? "text-[hsl(var(--foreground))]" : "text-[hsl(var(--muted-foreground))]"
                  }`}
                >
                  <span
                    className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border-2 transition ${
                      ok
                        ? "border-[hsl(145_42%_33%)] bg-[hsl(145_42%_33%)] text-white"
                        : "border-[hsl(var(--muted-foreground))]"
                    }`}
                    aria-hidden="true"
                  >
                    {ok && <Check size={11} strokeWidth={3.6} />}
                  </span>
                  {r.label}
                </li>
              );
            })}
          </ul>

          <FloatField
            id="cp-confirm"
            label="Confirm new password"
            type={show ? "text" : "password"}
            autoComplete="new-password"
            maxLength={PASSWORD_MAX}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            error={mismatch}
            right={<EyeButton shown={show} onClick={toggle} />}
          />

          {/* Fixed-height slot, so a message appearing doesn't shift the
              buttons under a cursor already moving to them. */}
          <div className="min-h-[40px] pt-2.5">
            {message && (
              <p
                role="alert"
                className="rounded-xl bg-[hsl(var(--destructive)/.12)] px-3 py-2 text-[13px] font-medium leading-snug text-[hsl(var(--destructive))]"
              >
                {message}
              </p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 justify-end gap-3 border-t border-[hsl(var(--card-border))] px-6 pb-5 pt-3">
          <button
            onClick={close}
            disabled={saving}
            className="flex h-12 items-center justify-center rounded-full border-[1.5px] border-[hsl(var(--primary))] bg-[hsl(var(--card))] px-6 text-[16px] font-bold text-[hsl(var(--primary))] transition hover:bg-[hsl(var(--muted))]"
          >
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={saving || !ready}
            className="flex h-12 items-center justify-center gap-2 rounded-full bg-[hsl(var(--primary))] px-6 text-[16px] font-bold text-[hsl(var(--primary-foreground))] shadow-[0_6px_16px_rgb(5_31_66/.26)] transition active:scale-[.98] disabled:bg-[#E6E3D6] disabled:text-[hsl(var(--muted-foreground))] disabled:shadow-none"
          >
            {saving
              ? <><Loader2 size={16} className="animate-spin" /> Updating…</>
              : "Update password"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
