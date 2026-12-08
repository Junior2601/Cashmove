// wrapped/AgentWrappedPage.jsx — /agent/annee : « Mon année MoveCash » de l'agent connecté
import { useEffect, useState } from "react";
import { Sparkles, Play, AlertCircle } from "lucide-react";
import api from "../api/axios";
import WrappedStory from "./WrappedStory";
import { fmtInt } from "./format";

export default function AgentWrappedPage() {
  const [year, setYear] = useState(null); // null = année par défaut du serveur
  const [state, setState] = useState({ data: null, error: null, loadedFor: undefined });
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .get("/wrapped/me", { params: year ? { year } : {} })
      .then((res) => !cancelled && setState({ data: res.data?.data, error: null, loadedFor: year }))
      .catch((err) => !cancelled && setState({ data: null, error: err.response?.data?.message || "Récap indisponible.", loadedFor: year }));
    return () => {
      cancelled = true;
    };
  }, [year]);

  const loading = state.loadedFor !== year;
  const w = state.data;
  const sinceYear = w?.agent?.since ? Number(String(w.agent.since).slice(0, 4)) : null;
  const years = w && sinceYear ? Array.from({ length: Math.max(1, w.year - sinceYear + 1) }, (_, i) => w.year - i) : [];

  return (
    <div className="min-h-screen bg-gray-50 p-3 sm:p-4 lg:p-6">
      <div className="mx-auto max-w-xl">
        <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-indigo-700 via-blue-700 to-fuchsia-600 p-6 text-white shadow-xl sm:p-8">
          <div className="mc-wrap-float absolute -right-16 -top-16 h-56 w-56 rounded-full bg-white/20 blur-3xl" aria-hidden="true" />
          <div className="absolute -bottom-8 -right-2 select-none text-[8rem] font-black leading-none text-white/10" aria-hidden="true">
            {w?.year || ""}
          </div>

          <p className="relative flex items-center gap-2 text-sm font-semibold text-white/90">
            <Sparkles className="h-4 w-4" /> Mon année MoveCash
          </p>
          <h1 className="relative mt-3 text-4xl font-black leading-tight sm:text-5xl">
            {w ? `Votre année ${w.year} est prête` : "Votre récap annuel"}
          </h1>
          <p className="relative mt-3 text-white/85">
            {w && w.totals.transactions > 0
              ? `${fmtInt(w.totals.transactions)} transactions, ${fmtInt(w.totals.clients)} clients… et quelques surprises. Prenez une minute pour revivre votre année.`
              : "Vos chiffres, vos records et votre profil de l'année, en une minute."}
          </p>

          {state.error && !loading && (
            <p className="relative mt-4 flex items-center gap-2 rounded-xl bg-white/15 px-3 py-2 text-sm">
              <AlertCircle className="h-4 w-4 shrink-0" /> {state.error}
            </p>
          )}

          <div className="relative mt-6 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => setOpen(true)}
              disabled={!w || loading}
              className="inline-flex items-center gap-2 rounded-full bg-white px-5 py-3 text-base font-bold text-indigo-700 shadow-lg transition-transform hover:scale-[1.03] disabled:opacity-60"
            >
              <Play className="h-5 w-5" /> {loading ? "Préparation…" : "Découvrir"}
            </button>
            {years.length > 1 && (
              <label className="text-sm text-white/85">
                <span className="sr-only">Année</span>
                <select
                  value={w?.year || ""}
                  onChange={(e) => setYear(Number(e.target.value))}
                  className="rounded-full border-0 bg-white/20 px-3 py-2 text-sm font-semibold text-white focus:ring-2 focus:ring-white"
                >
                  {years.map((y) => <option key={y} value={y} className="text-slate-900">{y}</option>)}
                </select>
              </label>
            )}
          </div>
        </div>
      </div>

      {open && w && <WrappedStory data={w} onClose={() => setOpen(false)} />}
    </div>
  );
}
