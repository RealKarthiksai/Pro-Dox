"use client";

import { CircleHelp, KeyRound, LogOut, Settings, UserRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, signOut } from "@/lib/api";
import { displayName, friendlyError } from "@/lib/labels";

function SetPasswordDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== repeat) return setError("The two passwords are different.");
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/password", { method: "POST", body: { password, current_password: current || undefined } });
      toast.success("Password saved. You were signed out on other devices; next time, sign in with your email and this password.");
      setCurrent("");
      setPassword("");
      setRepeat("");
      onOpenChange(false);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={save} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Set a password</DialogTitle>
            <DialogDescription>With a password, your name no longer appears on the sign-in screen.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="current-password">Current password (leave empty if you never set one)</Label>
            <Input id="current-password" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="new-password">New password (at least 8 characters)</Label>
            <Input id="new-password" type="password" autoComplete="new-password" minLength={8} required value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="repeat-password">Type it again</Label>
            <Input id="repeat-password" type="password" autoComplete="new-password" minLength={8} required value={repeat} onChange={(e) => setRepeat(e.target.value)} />
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? "Saving" : "Save password"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The signed-in person's menu: who they are, set a password, how it works, settings, sign out. */
export function AccountMenu({ actor, name: shownName, isPerson }: { actor: string; name?: string | null; isPerson: boolean }) {
  const router = useRouter();
  const [passwordOpen, setPasswordOpen] = useState(false);
  const name = displayName(shownName || actor);
  // GitHub sign-ins have no Pro-Dox password to set.
  const viaGitHub = actor.endsWith("@users.noreply.github.com");

  const leave = async () => {
    await signOut().catch(() => undefined);
    router.push("/");
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" aria-label={`Account: ${name}`} />}>
          <UserRound aria-hidden="true" />
          <span className="hidden sm:inline">{name}</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-56">
          <DropdownMenuGroup>
            <DropdownMenuLabel>
              <span className="block font-medium text-foreground">{name}</span>
              <span className="block text-xs text-muted-foreground">{actor}</span>
            </DropdownMenuLabel>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          {isPerson && !viaGitHub && (
            <DropdownMenuItem onClick={() => setPasswordOpen(true)}>
              <KeyRound aria-hidden="true" /> Set password
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={() => router.push("/how-it-works")}>
            <CircleHelp aria-hidden="true" /> How it works
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => router.push("/settings")}>
            <Settings aria-hidden="true" /> Settings
          </DropdownMenuItem>
          <DropdownMenuItem onClick={leave}>
            <LogOut aria-hidden="true" /> Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <SetPasswordDialog open={passwordOpen} onOpenChange={setPasswordOpen} />
    </>
  );
}
