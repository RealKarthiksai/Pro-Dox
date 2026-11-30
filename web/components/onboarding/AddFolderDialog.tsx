"use client";

import { FolderPlus } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** Opens a Git repository that already lives on this computer. `onOpen` resolves to null on success or an error message. */
export function AddFolderDialog({ open, onOpenChange, busy, onOpen }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  busy: boolean;
  onOpen: (path: string) => Promise<string | null>;
}) {
  const [path, setPath] = useState("");
  const [error, setError] = useState<string | null>(null);

  const changeOpen = (next: boolean) => {
    if (!next) {
      setPath("");
      setError(null);
    }
    onOpenChange(next);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!path.trim()) return;
    setError(null);
    const failure = await onOpen(path.trim());
    if (failure) setError(failure);
    else changeOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent>
        <form className="grid gap-4" onSubmit={(e) => void submit(e)}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><FolderPlus aria-hidden="true" className="size-5 text-primary" />Add a folder</DialogTitle>
            <DialogDescription>Pick a folder that is already a Git repository. Its Markdown files become documents.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="folder-path">Folder on this computer (a Git repository)</Label>
            <Input id="folder-path" value={path} onChange={(e) => setPath(e.target.value)} placeholder="C:\Users\me\my-project" />
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => changeOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={busy || !path.trim()}>{busy ? "Opening" : "Open folder"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
