// pages/staff/BalanceMovements.jsx — historique des mouvements de soldes
//
// Une seule page pour les trois espaces (/admin/soldes, /semi-admin/soldes, /agent/soldes) :
//   agent              → uniquement ses propres soldes (imposé par l'API)
//   admin / semi-admin → tous les agents, filtre par agent
// Chaque ligne = une modification d'un solde : encaissement client, versement au
// bénéficiaire (ou part redirigée), opération de l'admin… avec le solde avant / après.
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Wallet, ArrowDownLeft, ArrowUpRight, RefreshCw, Search, X, Loader2, AlertCircle,
  SlidersHorizontal, Trash2, Plus, Minus, CalendarRange, User, ArrowDownUp,
} from "lucide-react";
import api from "../../api/axios";
import useStaffLive from "../../realtime/useStaffLive";
import { fmtMoney, toNumber } from "../../components/staff/split";

const PAGE_SIZE = 30;

const currentRole = () => {
  try {
    return JSON.parse(localStorage.getItem("user") || "null")?.role || "agent";
  } catch {
    return "agent";
  }
};

// ─── Types de mouvement ──────────────────────────────────────────────────────
const KINDS = {
  tx_in:   { label: "Encaissement client",       Icon: ArrowDownLeft,     tone: "in" },
  tx_out:  { label: "Versement au bénéficiaire", Icon: ArrowUpRight,      tone: "out" },
  credit:  { label: "Crédit de l'admin",         Icon: Plus,              tone: "in" },
  debit:   { label: "Débit de l'admin",          Icon: Minus,             tone: "out" },
  adjust:  { label: "Ajustement du solde",       Icon: SlidersHorizontal, tone: "neutral" },
  initial: { label: "Solde initial",             Icon: Wallet,            tone: "in" },
  removed: { label: "Solde supprimé",            Icon: Trash2,            tone: "neutral" },
  other:   { label: "Modification du solde",     Icon: ArrowDownUp,       tone: "neutral" },
};

const TONES = {
  in:      { icon: "bg-emerald-50 text-emerald-600 ring-emerald-100", amount: "text-emerald-700" },
  out:     { icon: "bg-rose-50 text-rose-600 ring-rose-100",          amount: "text-rose-700" },
  neutral: { icon: "bg-slate-100 text-slate-600 ring-slate-200",      amount: "text-slate-800" },
};

const TYPES = [
  { value: "",      label: "Tout" },
  { value: "in",    label: "Entrées" },
  { value: "out",   label: "Sorties" },
  { value: "admin", label: "Opérations admin" },
];

// ─── Dates : jour de la base (fuseau Africa/Nairobi) ─────────────────────────
const todayKey = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi" }).format(new Date());
const shiftDay = (key, days) => {
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

const PERIODS = [
  { value: "today", label: "Aujourd'hui", range: (t) => ({ from: t, to: t }) },
  { value: "7d",    label: "7 jours",     range: (t) => ({ from: shiftDay(t, -6), to: t }) },
  { value: "30d",   label: "30 jours",    range: (t) => ({ from: shiftDay(t, -29), to: t }) },
  { value: "all",   label: "Tout",        range: () => ({ from: "", to: "" }) },
];

// created_at arrive tel que stocké : « 2026-12-01 09:40:17.123 » (heure de la base)
const dayOf = (ts) => String(ts || "").slice(0, 10);
const timeOf = (ts) => String(ts || "").slice(11, 16);
const dayLabel = (key) => {
  const t = todayKey();
  if (key === t) return "Aujourd'hui";
  if (key === shiftDay(t, -1)) return "Hier";
  const label = new Date(`${key}T12:00:00Z`).toLocaleDateString("fr-FR", {
    weekday: "long", day: "numeric", month: "long", timeZone: "UTC",
    ...(key.slice(0, 4) !== t.slice(0, 4) ? { year: "numeric" } : {}),
  });
  return label.charAt(0).toUpperCase() + label.slice(1);
};

const signed = (amount) => `${toNumber(amount) > 0 ? "+" : toNumber(amount) < 0 ? "−" : ""}${fmtMoney(Math.abs(toNumber(amount)))}`;

const groupByDay = (rows) => {
  const groups = [];
  for (const row of rows) {
    const key = dayOf(row.created_at);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.rows.push(row);
    else groups.push({ key, rows: [row] });
  }
  return groups;
};

// ─── Carte de solde (une par devise) — sert aussi de filtre devise ──────────
function BalanceCard({ balance, summary, active, onClick, scopeAll }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`snap-start shrink-0 w-56 sm:w-auto text-left rounded-2xl bg-white p-4 shadow-sm ring-1 transition-all
        ${active ? "ring-2 ring-indigo-500 shadow-md" : "ring-black/5 hover:shadow-md"}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">{balance.currency_code}</span>
        {scopeAll && (
          <span className="text-[10px] text-slate-400">{balance.balances_count} agent{balance.balances_count > 1 ? "s" : ""}</span>
        )}
      </div>
      <p className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">
        {fmtMoney(balance.amount)} <span className="text-sm font-medium text-slate-500">{balance.currency_symbol}</span>
      </p>
      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-0.5 text-xs tabular-nums">
        <span className="text-emerald-700">+{fmtMoney(summary?.total_in || 0)}</span>
        <span className="text-rose-700">−{fmtMoney(summary?.total_out || 0)}</span>
        <span className="text-slate-400">{summary?.count || 0} mvt</span>
      </div>
    </button>
  );
}

// ─── Ligne de mouvement ──────────────────────────────────────────────────────
function MovementRow({ m, showAgent }) {
  const kind = KINDS[m.kind] || KINDS.other;
  const tone = TONES[toNumber(m.amount) > 0 && kind.tone === "neutral" ? "in" : toNumber(m.amount) < 0 && kind.tone === "neutral" ? "out" : kind.tone];
  const { Icon } = kind;
  const title = m.kind === "tx_out" && m.redirection_id ? "Part redirigée versée" : kind.label;
  // Libellé utile seulement s'il apporte une information (frais, motif de l'admin…)
  const detail = m.description && m.description !== kind.label && m.description !== "Encaissement client"
    ? m.description.replace(/^(Versement au bénéficiaire|Part redirigée versée au bénéficiaire) ?/, "")
    : "";

  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <span className={`mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-full ring-1 ${tone.icon}`}>
        <Icon size={16} />
      </span>

      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-slate-900">{title}</p>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
          <span className="tabular-nums">{timeOf(m.created_at)}</span>
          {m.tracking_code && <span className="font-mono text-slate-600">{m.tracking_code}</span>}
          {showAgent && (
            <span className="inline-flex items-center gap-1 text-slate-600">
              <User size={11} /> {m.agent_name}
            </span>
          )}
          {detail && <span className="text-slate-500">{detail}</span>}
        </div>
      </div>

      <div className="shrink-0 text-right">
        <p className={`text-sm font-semibold tabular-nums ${tone.amount}`}>
          {signed(m.amount)} <span className="text-xs font-medium">{m.currency_code}</span>
        </p>
        {m.balance_after !== null && m.balance_after !== undefined ? (
          <p className="mt-0.5 text-[11px] text-slate-500 tabular-nums" title={`Solde avant : ${fmtMoney(m.balance_before)} ${m.currency_code}`}>
            Solde {fmtMoney(m.balance_after)}
          </p>
        ) : (
          <p
            className="mt-0.5 text-[11px] text-slate-400"
            title="Mouvement antérieur à la mise en place de l'historique : le montant est exact, le solde de l'époque n'est pas connu."
          >
            Solde non suivi
          </p>
        )}
      </div>
    </li>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────
export default function BalanceMovements() {
  const role = currentRole();
  const isStaff = role === "admin" || role === "semi-admin";
  const [searchParams] = useSearchParams();

  const [filters, setFilters] = useState(() => ({
    agent_id: isStaff ? searchParams.get("agent_id") || "" : "",
    currency_id: searchParams.get("currency_id") || "",
    type: "",
    period: "30d",
    from: "",
    to: "",
    search: "",
  }));
  const [searchInput, setSearchInput] = useState("");
  const [showDates, setShowDates] = useState(false);
  const [page, setPage] = useState(1);
  const [reloadTick, setReloadTick] = useState(0);
  const [agents, setAgents] = useState([]);
  const [result, setResult] = useState({ key: null, paramsKey: null, page: 0, rows: [], summary: [], balances: [], pagination: null, error: null });

  const update = (patch) => {
    setFilters((f) => ({ ...f, ...patch }));
    setPage(1);
  };

  // Recherche par référence : appliquée après une courte pause de frappe
  useEffect(() => {
    const t = setTimeout(() => {
      setFilters((f) => (f.search === searchInput.trim() ? f : { ...f, search: searchInput.trim() }));
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [searchInput]);

  // Agents (filtre du personnel)
  useEffect(() => {
    if (!isStaff) return;
    let cancelled = false;
    api
      .get("/agents/staff/active")
      .then((res) => !cancelled && setAgents(res.data?.data || []))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isStaff]);

  const range = filters.period === "custom"
    ? { from: filters.from, to: filters.to }
    : PERIODS.find((p) => p.value === filters.period).range(todayKey());
  const params = {
    agent_id: filters.agent_id || undefined,
    currency_id: filters.currency_id || undefined,
    type: filters.type || undefined,
    search: filters.search || undefined,
    from: range.from || undefined,
    to: range.to || undefined,
  };
  const paramsKey = JSON.stringify(params);           // filtres
  const key = JSON.stringify({ paramsKey, reloadTick }); // filtres + actualisation

  useEffect(() => {
    let cancelled = false;
    api
      .get("/balances/movements", { params: { ...JSON.parse(paramsKey), page, limit: PAGE_SIZE } })
      .then((res) => {
        if (cancelled) return;
        const d = res.data || {};
        setResult((prev) => ({
          key,
          paramsKey,
          page,
          rows: page === 1 ? d.data || [] : [...prev.rows, ...(d.data || [])],
          summary: d.summary || [],
          balances: d.balances || [],
          pagination: d.pagination || null,
          error: null,
        }));
      })
      .catch((err) => {
        if (cancelled) return;
        setResult((prev) => ({
          ...prev,
          key,
          paramsKey,
          page,
          error: err.response?.data?.message || "Impossible de charger l'historique.",
        }));
      });
    return () => {
      cancelled = true;
    };
  }, [key, paramsKey, page]);

  // Temps réel : une transaction effectuée ou une part payée fait bouger les soldes
  useStaffLive(() => {
    setPage(1);
    setReloadTick((k) => k + 1);
  });

  const loading = result.key !== key || result.page !== page;
  // Squelette seulement quand les filtres changent : une actualisation garde la liste affichée
  const firstLoad = result.paramsKey !== paramsKey;
  const rows = firstLoad ? [] : result.rows;
  const groups = groupByDay(rows);
  const total = result.pagination?.total ?? 0;
  const hasMore = result.pagination && result.pagination.page < result.pagination.totalPages;
  const scopeAll = isStaff && !filters.agent_id;
  const selectedAgent = agents.find((a) => String(a.id) === String(filters.agent_id));

  // Cartes : soldes actuels, avec entrées / sorties de la période
  const summaryByCode = Object.fromEntries(result.summary.map((s) => [s.currency_code, s]));
  const activeFilters = [filters.type, filters.search, filters.currency_id, isStaff && filters.agent_id].filter(Boolean).length;

  return (
    <div className="min-h-screen bg-gray-50 p-3 sm:p-4 lg:p-6">
      <div className="mx-auto max-w-5xl space-y-5">
        {/* En-tête */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-xl font-bold text-slate-900 sm:text-2xl">
              <Wallet className="h-6 w-6 shrink-0 text-indigo-600" />
              {isStaff ? "Mouvements de soldes" : "Mes soldes"}
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              {isStaff
                ? scopeAll
                  ? "Chaque entrée et sortie d'argent sur les soldes des agents."
                  : `Soldes de ${selectedAgent?.name || "l'agent"} : chaque entrée et sortie d'argent.`
                : "Chaque entrée et sortie d'argent sur vos soldes, transaction par transaction."}
            </p>
          </div>
          <button
            onClick={() => {
              setPage(1);
              setReloadTick((k) => k + 1);
            }}
            disabled={loading}
            className="flex shrink-0 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            aria-label="Actualiser"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            <span className="hidden sm:inline">Actualiser</span>
          </button>
        </div>

        {/* Filtre agent (personnel) */}
        {isStaff && (
          <div className="flex items-center gap-2">
            <label htmlFor="mv-agent" className="sr-only">Agent</label>
            <select
              id="mv-agent"
              value={filters.agent_id}
              onChange={(e) => update({ agent_id: e.target.value })}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-800 shadow-sm focus:border-transparent focus:ring-2 focus:ring-indigo-400 sm:w-80"
            >
              <option value="">Tous les agents</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}{a.country_name ? ` – ${a.country_name}` : ""}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Soldes actuels (cliquer = filtrer la devise) */}
        <section aria-label="Soldes actuels">
          <div className="-mx-3 flex snap-x gap-3 overflow-x-auto px-3 pb-1 sm:mx-0 sm:grid sm:grid-cols-2 sm:overflow-visible sm:px-0 lg:grid-cols-4">
            {result.balances.map((b) => (
              <BalanceCard
                key={b.currency_code}
                balance={b}
                summary={summaryByCode[b.currency_code]}
                scopeAll={scopeAll}
                active={String(filters.currency_id) === String(b.currency_id)}
                onClick={() => update({ currency_id: String(filters.currency_id) === String(b.currency_id) ? "" : String(b.currency_id) })}
              />
            ))}
            {!firstLoad && result.balances.length === 0 && (
              <p className="text-sm text-slate-500">Aucun solde.</p>
            )}
          </div>
          {result.balances.length > 0 && (
            <p className="mt-2 text-xs text-slate-500">
              Solde actuel · entrées et sorties de la période choisie. Touchez une devise pour ne voir qu'elle.
            </p>
          )}
        </section>

        {/* Filtres */}
        <section className="space-y-3 rounded-2xl bg-white p-3 shadow-sm ring-1 ring-black/5 sm:p-4" aria-label="Filtres">
          <div className="flex flex-wrap items-center gap-2">
            {PERIODS.map((p) => (
              <button
                key={p.value}
                type="button"
                onClick={() => {
                  update({ period: p.value });
                  setShowDates(false);
                }}
                aria-pressed={filters.period === p.value}
                className={`rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
                  filters.period === p.value ? "bg-indigo-600 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                }`}
              >
                {p.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setShowDates((v) => !v)}
              aria-pressed={filters.period === "custom"}
              className={`inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
                filters.period === "custom" ? "bg-indigo-600 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
              }`}
            >
              <CalendarRange size={13} /> Dates
            </button>
          </div>

          {showDates && (
            <div className="flex flex-wrap items-end gap-2">
              <label className="text-xs text-slate-600">
                Du
                <input
                  type="date"
                  value={filters.from}
                  max={filters.to || undefined}
                  onChange={(e) => update({ period: "custom", from: e.target.value })}
                  className="mt-1 block rounded-lg border border-slate-200 px-2 py-1.5 text-sm"
                />
              </label>
              <label className="text-xs text-slate-600">
                Au
                <input
                  type="date"
                  value={filters.to}
                  min={filters.from || undefined}
                  onChange={(e) => update({ period: "custom", to: e.target.value })}
                  className="mt-1 block rounded-lg border border-slate-200 px-2 py-1.5 text-sm"
                />
              </label>
            </div>
          )}

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="flex overflow-x-auto rounded-xl bg-slate-100 p-1" role="group" aria-label="Type de mouvement">
              {TYPES.map((t) => (
                <button
                  key={t.value}
                  type="button"
                  onClick={() => update({ type: t.value })}
                  aria-pressed={filters.type === t.value}
                  className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                    filters.type === t.value ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div className="relative sm:ml-auto sm:w-64">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Référence de transaction"
                aria-label="Rechercher une référence de transaction"
                className="w-full rounded-xl border border-slate-200 py-2 pl-8 pr-3 text-sm focus:border-transparent focus:ring-2 focus:ring-indigo-400"
              />
            </div>
          </div>

          {activeFilters > 0 && (
            <button
              type="button"
              onClick={() => {
                setSearchInput("");
                update({ type: "", search: "", currency_id: "", ...(isStaff ? { agent_id: "" } : {}) });
              }}
              className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800"
            >
              <X size={12} /> Effacer les filtres
            </button>
          )}
        </section>

        {/* Liste */}
        <section aria-label="Mouvements" aria-busy={loading}>
          <div className="mb-2 flex items-center justify-between text-xs text-slate-500">
            <span>{firstLoad ? "Chargement…" : `${total} mouvement${total > 1 ? "s" : ""}`}</span>
          </div>

          {result.error && (
            <div className="mb-3 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              <AlertCircle size={15} className="mt-0.5 shrink-0" />
              {result.error}
            </div>
          )}

          {firstLoad ? (
            <div className="space-y-2" aria-hidden="true">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-16 animate-pulse rounded-2xl bg-white ring-1 ring-black/5" />
              ))}
            </div>
          ) : groups.length === 0 ? (
            <div className="rounded-2xl bg-white p-8 text-center shadow-sm ring-1 ring-black/5">
              <Wallet className="mx-auto mb-3 h-8 w-8 text-slate-300" />
              <p className="text-sm text-slate-600">Aucun mouvement sur cette période.</p>
              {filters.period !== "all" && (
                <button onClick={() => update({ period: "all" })} className="mt-2 text-sm text-indigo-600 hover:underline">
                  Voir tout l'historique
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {groups.map((g) => (
                <div key={g.key}>
                  <h2 className="px-1 pb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                    {dayLabel(g.key)}
                  </h2>
                  <ul className="divide-y divide-slate-100 overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5">
                    {g.rows.map((m) => (
                      <MovementRow key={m.id} m={m} showAgent={scopeAll} />
                    ))}
                  </ul>
                </div>
              ))}

              {hasMore && (
                <button
                  onClick={() => setPage((p) => p + 1)}
                  disabled={loading}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white py-2.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                >
                  {loading && <Loader2 size={14} className="animate-spin" />}
                  Voir plus
                </button>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
