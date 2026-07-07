// Small presentational controls for the withdraw form: a source checkbox row and a destination card.

export function SourceRow({ label, checked, onToggle }: { label: string; checked: boolean; onToggle: () => void }) {
  return (
    <label className="num flex cursor-pointer items-center gap-2 rounded-[10px] border border-line bg-bg px-3 py-2 text-[12px] text-tx2">
      <input type="checkbox" checked={checked} onChange={onToggle} className="accent-accent" />
      {label}
    </label>
  );
}

export function DestCard({ label, sub, active, onClick }: { label: string; sub: string; active: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={`flex min-w-[150px] flex-1 items-center gap-2.5 rounded-[12px] border px-3 py-2.5 text-left transition ${
        active ? "border-accent-line bg-accent-soft" : "border-line bg-bg hover:border-line2"
      }`}
    >
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px] font-semibold text-tx">{label}</div>
        <div className="num truncate text-[10.5px] text-tx3">{sub}</div>
      </div>
      <span className={`text-[12px] font-bold ${active ? "text-accent" : "text-transparent"}`}>✓</span>
    </button>
  );
}
