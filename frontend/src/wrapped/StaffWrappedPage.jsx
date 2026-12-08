// wrapped/StaffWrappedPage.jsx — /admin/annee et /semi-admin/annee : récap annuel de chaque agent
import { useEffect, useState } from "react";
import { Sparkles, Search, ChevronRight, AlertCircle, Loader2 } from "lucide-react";
import api from "../api/axios";
import WrappedStory from "./WrappedStory";
import { fmtInt } from "./format";

export default function StaffWrappedPage() {
  const [year, setYear] = useState(null);
  const [list, setList] = useState({ data: null, error: null, loadedFor: undefined });
  const [search, setSearch] = useState("");
  const [opening, setOpening] = useState(null); // id de l'agent en cours de chargement
  const [story, setStory] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    api
      .get("/wrapped/agents", { params: year ? { year } : {} })
      .then((res) => !cancelled && setList({ data: res.data?.data, error: null, loadedFor: year }))
      .catch((err) => !cancelled && setList({ data: null, error: err.response?.data?.message || "Liste indisponible.", loadedFor: year }));
    return () => {
      cancelled = true;
    };
  }, [year]);

  const shownYear = list.data?.year;
  const agents = (list.data?.agents || []).filter((a) => a.name.toLowerCase().includes(search.trim().toLowerCase()));
  const top = Math.max(1, ...(list.data?.agents || []).map((a) => a.transactions));
  const currentYear = new Date().getFullYear();
  const years = Array.from({ length: Math.max(1, currentYear - 2026 + 1) }, (_, i) => currentYear - i);

  const openAgent = async (agent) => {
    setOpening(agent.id);
    setError(null);
    try {
      const res = await api.get(`/wrapped/agents/${agent.id}`, { params: { year: shownYear } });
      setStory(res.data?.data);
    } catch (err) {
      setError(err.response?.data?.message || "Récap indisponible.");
    } finally {
      setOpening(null);
    }
  };

  return (
    <div className="min-h-screen bg-gray-50 p-3 sm:p-4 lg:p-6">
      <div className="mx-auto max-w-4xl space-y-5">
        <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-indigo-700 via-blue-700 to-fuchsia-600 p-6 text-white shadow-lg">
          <div className="absolute -bottom-8 -right-2 select-none text-[7rem] font-black leading-none text-white/10" aria-hidden="true">{shownYear || ""}</div>
          <p className="relative flex items-center gap-2 text-sm font-semibold text-white/90"><Sparkles className="h-4 w-4" /> Récaps annuels</p>
          <h1 className="relative mt-2 text-3xl font-black">L'année {shownYear || ""} de chaque agent</h1>
          <p className="relative mt-2 text-white/85">Ouvrez le récap d'un agent pour le voir tel qu'il le découvre dans son espace.</p>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Rechercher un agent"
              aria-label="Rechercher un agent"
              className="w-full rounded-xl border border-slate-200 bg-white py-2.5 pl-9 pr-3 text-sm shadow-sm focus:border-transparent focus:ring-2 focus:ring-indigo-400"
            />
          </div>
          {years.length > 1 && (
            <select
              value={shownYear || ""}
              onChange={(e) => setYear(Number(e.target.value))}
              aria-label="Année"
              className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm shadow-sm"
            >
              {years.map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
          )}
        </div>

        {(list.error || error) && (
          <p className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            <AlertCircle className="h-4 w-4 shrink-0" /> {list.error || error}
          </p>
        )}

        {list.loadedFor !== year ? (
          <div className="space-y-2" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => <div key={i} className="h-16 animate-pulse rounded-2xl bg-white ring-1 ring-black/5" />)}
          </div>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2">
            {agents.map((a) => (
              <li key={a.id}>
                <button
                  type="button"
                  onClick={() => openAgent(a)}
                  disabled={opening !== null}
                  className="flex w-full items-center gap-3 rounded-2xl bg-white p-4 text-left shadow-sm ring-1 ring-black/5 transition hover:shadow-md disabled:opacity-60"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-slate-900">
                      {a.name}
                      {!a.is_active && <span className="ml-2 text-xs font-normal text-slate-400">(inactif)</span>}
                    </p>
                    <p className="text-xs text-slate-500">
                      {fmtInt(a.transactions)} {a.transactions > 1 ? "transactions" : "transaction"}{a.country ? ` · ${a.country}` : ""}
                    </p>
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100">
                      <div className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-fuchsia-500" style={{ width: `${(a.transactions / top) * 100}%` }} />
                    </div>
                  </div>
                  {opening === a.id ? <Loader2 className="h-5 w-5 animate-spin text-indigo-600" /> : <ChevronRight className="h-5 w-5 text-slate-400" />}
                </button>
              </li>
            ))}
            {agents.length === 0 && <li className="text-sm text-slate-500">Aucun agent.</li>}
          </ul>
        )}
      </div>

      {story && <WrappedStory data={story} onClose={() => setStory(null)} />}
    </div>
  );
}
