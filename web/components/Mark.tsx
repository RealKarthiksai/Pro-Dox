/** The Pro-Dox mark: four printed dots that grow, the last one lit. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 32 32" className={className} fill="currentColor">
      <circle cx="9" cy="9" r="2.5" />
      <circle cx="23" cy="9" r="4" />
      <circle cx="9" cy="23" r="5" />
      <circle cx="23" cy="23" r="6.25" fill="var(--lit)" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}
