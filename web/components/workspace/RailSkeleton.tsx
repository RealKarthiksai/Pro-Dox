import { cn } from "@/lib/utils";

const WIDTHS = ["w-32", "w-40", "w-28", "w-36", "w-24", "w-40", "w-32", "w-28"];

/** Rows in the place of channels that are still loading. */
export function RailRows({ className }: { className?: string }) {
  return (
    <div aria-hidden="true" className={cn("space-y-1", className)}>
      {WIDTHS.map((w, i) => (
        <div key={i} className="flex min-h-9 items-center px-2.5"><span className={cn("h-3 rounded-full bg-current opacity-15", w)} /></div>
      ))}
    </div>
  );
}

/** The rail before its project has loaded; a tile on the home page grows into it. */
export function RailSkeleton({ name }: { name: string | null }) {
  return (
    <div className="p-3">
      <div className="px-2.5 pt-3 pb-3">
        {name !== null ? <h2 className="text-h2 break-words">{name}</h2> : <div aria-hidden="true" className="h-8 w-36 rounded-full bg-current opacity-15" />}
      </div>
      <RailRows />
    </div>
  );
}
