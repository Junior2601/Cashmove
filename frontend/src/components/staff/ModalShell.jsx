import { useEffect } from "react";
import { createPortal } from "react-dom";

// Enveloppe des modales du back-office.
// Rendue via un portail sur document.body : un ancêtre portant une transform
// (sidebar mobile en translate-x…) deviendrait sinon le référentiel de
// position:fixed. Verrouille le scroll de la page et ferme sur Échap.
export default function ModalShell({ open, onClose, children, width = "max-w-md" }) {
  useEffect(() => {
    if (!open) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onKeyDown = (e) => {
      if (e.key === "Escape") onClose?.();
    };
    document.addEventListener("keydown", onKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4 overflow-y-auto overscroll-contain"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div className={`w-full ${width} my-auto`} onMouseDown={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>,
    document.body
  );
}
