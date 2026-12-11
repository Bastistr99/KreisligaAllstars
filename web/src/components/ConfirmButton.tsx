import { ReactNode, useEffect, useState } from "react";

/** Erster Klick fragt nach, zweiter fuehrt aus (window.confirm ist eingebettet gesperrt). */
export function ConfirmButton({ children, confirmLabel, onConfirm, className }: {
  children: ReactNode; confirmLabel: string; onConfirm: () => void | Promise<void>; className?: string;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = window.setTimeout(() => setArmed(false), 4000);
    return () => window.clearTimeout(t);
  }, [armed]);
  return (
    <button type="button" className={`${className ?? ""} ${armed ? "armed" : ""}`}
      onClick={() => { if (armed) { setArmed(false); void onConfirm(); } else setArmed(true); }}>
      {armed ? confirmLabel : children}
    </button>
  );
}
