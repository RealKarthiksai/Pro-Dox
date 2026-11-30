"use client";

import { FolderPlus } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** Opens a Git repository that already lives on this computer. */
export function AddFolderDialog({ open, onOpenChange, busy, onOpen }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  busy: boolean;
  onOpen: (path: string) => void;
}) {
  const [path, setPath] = useState("");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!path.trim()) return;
            onOpen(path.trim());
            onOpenChange(false);
          }}
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><FolderPlus aria-hidden="true" className="size-5 text-primary" />Add a folder</DialogTitle>
            <DialogDescription>Pick a folder that is already a Git repository. Its Markdown files become documents.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="folder-path">Folder on this computer (a Git repository)</Label>
            <Input id="folder-path" value={path} onChange={(e) => setPath(e.target.value)} placeholder="C:\Users\me\my-project" />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={busy || !path.trim()}>Open folder</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
