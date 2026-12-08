// wrapped/WrappedStory.jsx — « Mon année MoveCash » : le récap annuel en story plein écran
//
// Diapositives qui défilent seules (barres de progression en haut) :
//   toucher à droite → suivante, à gauche → précédente, maintenir → pause,
//   clavier ← → (espace = pause, Échap = fermer).
// Les diapositives sans donnée (pas de redirection, pas de chronométrage…) sont sautées.
import { createElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  X, Pause, Play, Sparkles, Trophy, Users, Route, CalendarDays, Zap, Handshake, Coins,
  Sunrise, Sun, Moon, Medal, Award, Share2, RotateCcw, Wallet, Rocket, Gem,
} from "lucide-react";
import { MONTHS, MONTH_INITIALS, fmtCompact, fmtDay, fmtInt, fmtMoney, plural } from "./format";

const DEFAULT_DURATION = 6500;

const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

// ─── Petits éléments ─────────────────────────────────────────────────────────

// Chiffre qui défile jusqu'à sa valeur
function CountUp({ value, format = fmtInt, duration = 1400 }) {
  const [shown, setShown] = useState(() => (reducedMotion() ? value : 0));
  useEffect(() => {
    if (reducedMotion()) return undefined;
    let frame;
    const start = performance.now();
    const tick = (now) => {
      const p = Math.min(1, (now - start) / duration);
      setShown(value * (1 - (1 - p) ** 3));
      if (p < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, duration]);
  return <span className="tabular-nums">{format(shown)}</span>;
}

// Apparition décalée
const Rise = ({ delay = 0, className = "", children }) => (
  <div className={`mc-wrap-rise ${className}`} style={{ animationDelay: `${delay}ms` }}>{children}</div>
);

const Kicker = ({ children, delay = 0 }) => (
  <Rise delay={delay} className="text-sm font-semibold uppercase tracking-[0.2em] text-white/80">{children}</Rise>
);

const Big = ({ children, delay = 200, className = "" }) => (
  <div className={`mc-wrap-pop max-w-full font-black leading-none tracking-tight [overflow-wrap:anywhere] ${className}`} style={{ animationDelay: `${delay}ms` }}>
    {children}
  </div>
);

const Pill = ({ children, delay = 0 }) => (
  <Rise delay={delay} className="inline-flex items-center gap-1.5 rounded-full bg-white/20 px-3 py-1.5 text-sm font-semibold text-white backdrop-blur">
    {children}
  </Rise>
);

const IconBadge = ({ icon, delay = 0 }) => (
  <div className="mc-wrap-pop mb-6 grid h-16 w-16 place-items-center rounded-2xl bg-white/20 backdrop-blur" style={{ animationDelay: `${delay}ms` }}>
    {createElement(icon, { className: "h-8 w-8 text-white", "aria-hidden": true })}
  </div>
);

// Fond : dégradé + formes floues qui flottent + année géante en filigrane
function Backdrop({ theme, year }) {
  return (
    <div className={`absolute inset-0 bg-gradient-to-br ${theme}`} aria-hidden="true">
      <div className="mc-wrap-float absolute -left-16 -top-16 h-64 w-64 rounded-full bg-white/20 blur-3xl" />
      <div className="mc-wrap-float absolute -bottom-20 -right-10 h-72 w-72 rounded-full bg-black/20 blur-3xl" style={{ animationDelay: "-4s" }} />
      <div className="absolute -bottom-6 -right-4 select-none text-[9rem] font-black leading-none text-white/10">{year}</div>
    </div>
  );
}

// ─── Diapositives ────────────────────────────────────────────────────────────
const buildSlides = (w) => {
  const t = w.totals;
  const y = w.year;
  const slides = [];
  const first = w.agent.name.split(/[\s(]/)[0];

  slides.push({
    key: "intro", theme: "from-indigo-700 via-blue-700 to-sky-500", duration: 5000,
    body: (
      <>
        <Rise className="mb-8 flex items-center gap-2 text-white/90">
          <Sparkles className="h-5 w-5" /> <span className="font-semibold">MoveCash</span>
        </Rise>
        <Kicker delay={150}>Votre année</Kicker>
        <Big delay={300} className="mt-2 text-[6.5rem] text-white">{y}</Big>
        <Rise delay={700} className="mt-6 text-2xl font-bold text-white">Bonjour {first} !</Rise>
        <Rise delay={900} className="mt-2 text-lg text-white/85">Revivons ensemble vos moments forts.</Rise>
      </>
    ),
  });

  if (t.transactions === 0) {
    slides.push({
      key: "empty", theme: "from-slate-700 via-slate-800 to-indigo-900",
      body: (
        <>
          <IconBadge icon={Rocket} />
          <Kicker>Pour l'instant</Kicker>
          <Rise delay={200} className="mt-3 text-3xl font-black text-white">Pas encore de transaction effectuée en {y}.</Rise>
          <Rise delay={500} className="mt-4 text-lg text-white/85">Votre récap se remplira au fil de vos transactions.</Rise>
        </>
      ),
    });
  } else {
    // Nombre de transactions et rang
    slides.push({
      key: "count", theme: "from-fuchsia-600 via-pink-600 to-orange-400",
      body: (
        <>
          <IconBadge icon={Trophy} />
          <Kicker>En {y}, vous avez effectué</Kicker>
          <Big className="mt-3 text-8xl text-white"><CountUp value={t.transactions} /></Big>
          <Rise delay={600} className="mt-2 text-2xl font-bold text-white">{plural(t.transactions, "transaction", "transactions")}</Rise>
          <Rise delay={900} className="mt-4 text-lg text-white/85">
            soit {fmtMoney(t.per_active_day)} par jour d'activité, sur {fmtInt(t.active_days)} {plural(t.active_days, "jour", "jours")}.
          </Rise>
          {w.rank && w.rank.of > 1 && (
            <div className="mt-6">
              <Pill delay={1200}>
                <Medal className="h-4 w-4" />
                {w.rank.position === 1
                  ? "N° 1 des agents de l'année"
                  : `${w.rank.position}${w.rank.position === 1 ? "er" : "e"} sur ${w.rank.of} agents · top ${w.rank.top_pct} %`}
              </Pill>
            </div>
          )}
        </>
      ),
    });

    // Volume
    slides.push({
      key: "volume", theme: "from-emerald-600 via-teal-600 to-cyan-500",
      body: (
        <>
          <IconBadge icon={Wallet} />
          <Kicker>L'équivalent de</Kicker>
          <Big className="mt-3 text-6xl text-white sm:text-7xl"><CountUp value={t.volume_rub} format={fmtCompact} /> ₽</Big>
          <Rise delay={600} className="mt-3 text-2xl font-bold text-white">est passé entre vos mains.</Rise>
          <div className="mt-6 flex flex-wrap gap-2">
            {w.sent.map((s, i) => (
              <Pill key={`s${s.code}`} delay={900 + i * 150}>{fmtCompact(s.amount)} {s.symbol} encaissés</Pill>
            ))}
            {w.paid.map((s, i) => (
              <Pill key={`p${s.code}`} delay={1100 + i * 150}>{fmtCompact(s.amount)} {s.symbol} versés</Pill>
            ))}
          </div>
          <Rise delay={1500} className="mt-4 text-xs text-white/70">Valeur en roubles au taux interne.</Rise>
        </>
      ),
    });

    // Clients
    if (t.clients > 0) {
      slides.push({
        key: "clients", theme: "from-amber-500 via-orange-500 to-rose-500",
        body: (
          <>
            <IconBadge icon={Users} />
            <Big className="text-8xl text-white"><CountUp value={t.clients} /></Big>
            <Rise delay={500} className="mt-3 text-3xl font-black text-white">
              {plural(t.clients, "client vous a fait confiance.", "clients différents vous ont fait confiance.")}
            </Rise>
            <Rise delay={900} className="mt-4 text-lg text-white/85">Merci de prendre si bien soin d'eux.</Rise>
          </>
        ),
      });
    }

    // Route et moyen de paiement préférés
    if (w.corridor) {
      slides.push({
        key: "corridor", theme: "from-sky-600 via-indigo-600 to-violet-700",
        body: (
          <>
            <IconBadge icon={Route} />
            <Kicker>Votre route préférée</Kicker>
            <Big className="mt-4 text-4xl text-white sm:text-5xl">{w.corridor.from_country}</Big>
            <Rise delay={500} className="my-2 text-4xl text-white/80">↓</Rise>
            <Big delay={700} className="text-4xl text-white sm:text-5xl">{w.corridor.to_country}</Big>
            <Rise delay={1100} className="mt-5 text-lg text-white/85">
              {w.corridor.share} % de vos transactions ont pris ce chemin.
            </Rise>
            {w.method && (
              <div className="mt-5">
                <Pill delay={1400}>Moyen de paiement favori : {w.method.name} ({w.method.share} %)</Pill>
              </div>
            )}
          </>
        ),
      });
    }

    // Mois par mois
    const activeMonths = w.months.filter((m) => m > 0).length;
    if (activeMonths >= 2 && w.best_month) {
      const max = Math.max(...w.months);
      slides.push({
        key: "months", theme: "from-slate-900 via-indigo-900 to-blue-800", duration: 7500,
        body: (
          <>
            <Kicker>Votre année, mois par mois</Kicker>
            <div
              className="mt-8 flex h-60 items-stretch gap-1.5 pt-6"
              role="img"
              aria-label={`Transactions par mois : ${w.months.map((m, i) => `${MONTHS[i]} ${m}`).join(", ")}`}
            >
              {w.months.map((m, i) => {
                const best = i + 1 === w.best_month.month;
                const pct = Math.max(m > 0 ? 6 : 2, (m / max) * 100);
                return (
                  <div key={i} className="flex flex-1 flex-col items-center gap-1.5">
                    {/* Zone des barres : hauteur commune, l'étiquette ne prend pas de place */}
                    <div className="relative flex w-full flex-1 items-end">
                      <div
                        className={`mc-wrap-bar w-full rounded-t-md ${best ? "bg-amber-300" : m > 0 ? "bg-white/70" : "bg-white/15"}`}
                        style={{ height: `${pct}%`, animationDelay: `${200 + i * 70}ms` }}
                      />
                      {best && (
                        <span
                          className="mc-wrap-rise absolute inset-x-0 text-center text-xs font-bold text-amber-300"
                          style={{ bottom: `calc(${pct}% + 4px)`, animationDelay: "1300ms" }}
                        >
                          {fmtInt(m)}
                        </span>
                      )}
                    </div>
                    <span className={`text-[11px] font-semibold ${best ? "text-amber-300" : "text-white/60"}`}>{MONTH_INITIALS[i]}</span>
                  </div>
                );
              })}
            </div>
            <Rise delay={1400} className="mt-8 text-2xl font-black text-white">
              Votre meilleur mois : {MONTHS[w.best_month.month - 1]}
            </Rise>
            <Rise delay={1600} className="mt-2 text-lg text-white/85">
              avec {fmtInt(w.best_month.count)} {plural(w.best_month.count, "transaction", "transactions")}.
            </Rise>
          </>
        ),
      });
    }

    // Journée record
    if (w.record_day && w.record_day.count >= 2) {
      slides.push({
        key: "record", theme: "from-rose-600 via-red-600 to-orange-500",
        body: (
          <>
            <IconBadge icon={CalendarDays} />
            <Kicker>Votre journée record</Kicker>
            <Big className="mt-4 text-5xl text-white">{fmtDay(w.record_day.date)}</Big>
            <Big delay={600} className="mt-6 text-8xl text-white"><CountUp value={w.record_day.count} /></Big>
            <Rise delay={900} className="mt-2 text-2xl font-bold text-white">transactions en une seule journée.</Rise>
            <Rise delay={1200} className="mt-3 text-lg text-white/85">Une sacrée journée !</Rise>
          </>
        ),
      });
    }

    // Plus gros transfert
    if (w.biggest) {
      slides.push({
        key: "biggest", theme: "from-yellow-400 via-amber-500 to-orange-600",
        body: (
          <>
            <IconBadge icon={Gem} />
            <Kicker>Votre plus gros transfert</Kicker>
            <Big className="mt-4 text-5xl text-white sm:text-6xl">
              <CountUp value={w.biggest.amount} format={fmtMoney} /> {w.biggest.symbol}
            </Big>
            <Rise delay={700} className="mt-4 text-2xl font-bold text-white">vers {w.biggest.to_country}</Rise>
            <Rise delay={900} className="mt-1 text-lg text-white/85">le {fmtDay(w.biggest.date)}.</Rise>
          </>
        ),
      });
    }

    // Rapidité
    if (w.speed) {
      slides.push({
        key: "speed", theme: "from-lime-500 via-emerald-500 to-teal-600",
        body: (
          <>
            <IconBadge icon={Zap} />
            <Kicker>Après le paiement du client, il vous faut en général</Kicker>
            {w.speed.median_minutes < 60 ? (
              <>
                <Big className="mt-4 text-8xl text-white"><CountUp value={w.speed.median_minutes} /></Big>
                <Rise delay={600} className="mt-2 text-2xl font-bold text-white">
                  {plural(w.speed.median_minutes, "minute", "minutes")} pour effectuer la transaction.
                </Rise>
              </>
            ) : (
              <>
                {/* Une heure ou plus : « 4 h 19 » */}
                <Big className="mt-4 text-7xl text-white sm:text-8xl">
                  {Math.floor(w.speed.median_minutes / 60)} h
                  {w.speed.median_minutes % 60 ? ` ${String(w.speed.median_minutes % 60).padStart(2, "0")}` : ""}
                </Big>
                <Rise delay={600} className="mt-2 text-2xl font-bold text-white">pour effectuer la transaction.</Rise>
              </>
            )}
            {w.speed.faster_than_pct !== null && w.speed.faster_than_pct > 0 && (
              <div className="mt-6">
                <Pill delay={1000}><Zap className="h-4 w-4" /> Plus rapide que {w.speed.faster_than_pct} % des agents</Pill>
              </div>
            )}
          </>
        ),
      });
    }

    // Esprit d'équipe
    const team = w.team || {};
    if (team.parts_paid + team.parts_shared > 0) {
      slides.push({
        key: "team", theme: "from-violet-600 via-purple-600 to-fuchsia-500",
        body: (
          <>
            <IconBadge icon={Handshake} />
            <Kicker>Esprit d'équipe</Kicker>
            {team.parts_paid > 0 && (
              <>
                <Big className="mt-4 text-7xl text-white"><CountUp value={team.parts_paid} /></Big>
                <Rise delay={500} className="mt-2 text-xl font-bold text-white">
                  {plural(team.parts_paid, "part payée pour un collègue", "parts payées pour vos collègues")}
                </Rise>
              </>
            )}
            {team.parts_shared > 0 && (
              <>
                <Big delay={800} className="mt-6 text-7xl text-white"><CountUp value={team.parts_shared} /></Big>
                <Rise delay={1100} className="mt-2 text-xl font-bold text-white">
                  {plural(team.parts_shared, "part confiée à un autre agent", "parts confiées à d'autres agents")}
                </Rise>
              </>
            )}
            <Rise delay={1400} className="mt-5 text-lg text-white/85">Ensemble, on va plus loin.</Rise>
          </>
        ),
      });
    }

    // Commissions
    if (w.commissions.by_currency.length) {
      slides.push({
        key: "commissions", theme: "from-green-600 via-emerald-600 to-lime-500",
        body: (
          <>
            <IconBadge icon={Coins} />
            <Kicker>Vos commissions de l'année</Kicker>
            <div className="mt-5 space-y-2">
              {w.commissions.by_currency.map((c, i) => (
                <Big key={c.code} delay={250 + i * 250} className="text-4xl text-white sm:text-5xl">
                  <CountUp value={c.amount} format={fmtMoney} /> <span className="text-3xl">{c.symbol}</span>
                </Big>
              ))}
            </div>
            {w.commissions.by_currency.length > 1 && (
              <Rise delay={1200} className="mt-5 text-lg text-white/85">
                soit environ {fmtCompact(w.commissions.total_rub)} ₽ au total.
              </Rise>
            )}
          </>
        ),
      });
    }

    // Heure de pointe
    if (w.peak_hour) {
      const h = w.peak_hour.hour;
      const [icon, theme, mood] =
        h < 5 || h >= 21 ? [Moon, "from-indigo-950 via-slate-900 to-violet-900", "Quand la ville dort, vous êtes là."]
        : h < 9 ? [Sunrise, "from-amber-300 via-orange-400 to-rose-500", "Vos clients sont servis dès le matin."]
        : h < 17 ? [Sun, "from-sky-400 via-cyan-500 to-blue-600", "Au cœur de la journée, vous êtes au rendez-vous."]
        : [Sunrise, "from-orange-500 via-rose-600 to-purple-700", "En fin de journée, vous ne lâchez rien."];
      slides.push({
        key: "hour", theme,
        body: (
          <>
            <IconBadge icon={icon} />
            <Kicker>Votre heure de pointe</Kicker>
            <Big className="mt-4 text-8xl text-white">{h} h</Big>
            <Rise delay={600} className="mt-4 text-xl font-bold text-white">{mood}</Rise>
            <Rise delay={900} className="mt-2 text-lg text-white/85">{w.peak_hour.share} % de vos transactions à cette heure-là.</Rise>
          </>
        ),
      });
    }
  }

  // Profil de l'année
  slides.push({
    key: "persona", theme: "from-blue-700 via-indigo-700 to-fuchsia-600", duration: 7000,
    body: (
      <>
        <IconBadge icon={Award} />
        <Kicker>Votre profil {y}</Kicker>
        <Big className="mt-4 text-6xl text-white">{w.persona.title}</Big>
        <Rise delay={700} className="mt-5 text-xl text-white/90">{w.persona.text}</Rise>
      </>
    ),
  });

  slides.push({ key: "summary", summary: true, theme: "from-slate-950 via-slate-900 to-indigo-950", duration: 9000 });
  return slides;
};

// ─── Carte récapitulative (dernière diapositive) ────────────────────────────
function Summary({ w, onReplay, onClose }) {
  const [copied, setCopied] = useState(false);
  const t = w.totals;
  // [libellé, valeur, pleine largeur ?]
  const items = [
    ["Transactions", fmtInt(t.transactions)],
    ["Clients", fmtInt(t.clients)],
    ["Volume", `${fmtCompact(t.volume_rub)} ₽`],
    ["Rang", w.rank && w.rank.of > 1 ? `${w.rank.position} / ${w.rank.of}` : "—"],
    ["Meilleur mois", w.best_month ? MONTHS[w.best_month.month - 1] : "—", true],
    ["Route favorite", w.corridor ? `${w.corridor.from_country} → ${w.corridor.to_country}` : "—", true],
  ];

  const share = async () => {
    const text = `Mon année ${w.year} chez MoveCash : ${fmtInt(t.transactions)} transactions, ${fmtInt(t.clients)} clients, profil « ${w.persona.title} ».`;
    try {
      if (navigator.share) await navigator.share({ title: `Mon année ${w.year} · MoveCash`, text });
      else {
        await navigator.clipboard.writeText(text);
        setCopied(true);
      }
    } catch {
      /* partage annulé */
    }
  };

  return (
    <div className="flex h-full flex-col justify-center">
      <div className="mc-wrap-pop rounded-3xl bg-gradient-to-br from-indigo-600 via-blue-600 to-fuchsia-600 p-5 text-white shadow-2xl ring-1 ring-white/20">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-sm font-semibold"><Sparkles className="h-4 w-4" /> MoveCash</span>
          <span className="text-sm font-black">{w.year}</span>
        </div>
        <p className="mt-4 text-2xl font-black leading-tight">{w.agent.name}</p>
        <p className="mt-1 text-sm text-white/85">Profil : <strong>{w.persona.title}</strong></p>
        <dl className="mt-5 grid grid-cols-2 gap-3">
          {items.map(([label, value, wide], i) => (
            <div key={label} className={`mc-wrap-rise rounded-2xl bg-white/15 p-3 ${wide ? "col-span-2" : ""}`} style={{ animationDelay: `${300 + i * 100}ms` }}>
              <dt className="text-[11px] font-semibold uppercase tracking-wide text-white/75">{label}</dt>
              <dd className="mt-1 truncate text-lg font-black" title={value}>{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      <Rise delay={1000} className="mt-6 text-center text-lg font-bold text-white">Merci pour cette belle année !</Rise>
      <Rise delay={1200} className="mt-5 flex flex-wrap justify-center gap-2" >
        <button type="button" onClick={share} className="inline-flex items-center gap-2 rounded-full bg-white px-4 py-2.5 text-sm font-bold text-slate-900 hover:bg-white/90">
          <Share2 className="h-4 w-4" /> {copied ? "Copié !" : "Partager"}
        </button>
        <button type="button" onClick={onReplay} className="inline-flex items-center gap-2 rounded-full bg-white/15 px-4 py-2.5 text-sm font-bold text-white hover:bg-white/25">
          <RotateCcw className="h-4 w-4" /> Revoir
        </button>
        <button type="button" onClick={onClose} className="inline-flex items-center gap-2 rounded-full bg-white/15 px-4 py-2.5 text-sm font-bold text-white hover:bg-white/25">
          Fermer
        </button>
      </Rise>
    </div>
  );
}

// ─── Lecteur ─────────────────────────────────────────────────────────────────
export default function WrappedStory({ data, onClose }) {
  const slides = useMemo(() => buildSlides(data), [data]);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [round, setRound] = useState(0); // « Revoir » relance tout
  const hold = useRef({ timer: null, held: false });
  const last = slides.length - 1;
  const slide = slides[index];

  const next = useCallback(() => setIndex((i) => Math.min(i + 1, last)), [last]);
  const prev = useCallback(() => setIndex((i) => Math.max(i - 1, 0)), []);

  // Clavier, défilement de la page bloqué, pause quand l'onglet est caché
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") next();
      else if (e.key === "ArrowLeft") prev();
      else if (e.key === " ") {
        e.preventDefault();
        setPaused((p) => !p);
      }
    };
    const onVisibility = () => document.hidden && setPaused(true);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.body.style.overflow = overflow;
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [next, prev, onClose]);

  // Toucher : appui court = navigation, appui long = pause le temps de l'appui
  const onPointerDown = (e) => {
    if (e.target.closest("button")) return;
    hold.current.held = false;
    clearTimeout(hold.current.timer);
    hold.current.timer = setTimeout(() => {
      hold.current.held = true;
      setPaused(true);
    }, 220);
  };
  const onPointerUp = (e) => {
    if (e.target.closest("button")) return;
    clearTimeout(hold.current.timer);
    if (hold.current.held) {
      hold.current.held = false;
      setPaused(false);
      return;
    }
    const box = e.currentTarget.getBoundingClientRect();
    if (e.clientX - box.left < box.width * 0.3) prev();
    else next();
  };

  const replay = () => {
    setRound((r) => r + 1);
    setIndex(0);
    setPaused(false);
  };

  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/90" role="dialog" aria-modal="true" aria-label={`Votre année ${data.year} chez MoveCash`}>
      <div
        className="relative h-full w-full touch-manipulation select-none overflow-hidden sm:h-[min(860px,94vh)] sm:w-auto sm:aspect-[9/16] sm:rounded-3xl"
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onPointerCancel={() => clearTimeout(hold.current.timer)}
      >
        <Backdrop theme={slide.theme} year={data.year} />

        {/* Barres de progression */}
        <div className="absolute inset-x-0 top-0 z-20 flex gap-1 px-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
          {slides.map((s, i) => (
            <div key={s.key} className="h-1 flex-1 overflow-hidden rounded-full bg-white/30">
              {i < index && <div className="h-full w-full bg-white" />}
              {i === index && (
                <div
                  key={`${round}-${index}`}
                  className="mc-wrap-progress h-full bg-white"
                  style={{ animationDuration: `${s.duration || DEFAULT_DURATION}ms`, animationPlayState: paused ? "paused" : "running" }}
                  onAnimationEnd={() => index < last && next()}
                />
              )}
            </div>
          ))}
        </div>

        {/* Pause / fermer */}
        <div className="absolute right-2 top-[calc(max(0.75rem,env(safe-area-inset-top))+0.75rem)] z-30 flex gap-1">
          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            className="grid h-10 w-10 place-items-center rounded-full text-white hover:bg-white/15"
            aria-label={paused ? "Reprendre" : "Mettre en pause"}
          >
            {paused ? <Play className="h-5 w-5" /> : <Pause className="h-5 w-5" />}
          </button>
          <button type="button" onClick={onClose} className="grid h-10 w-10 place-items-center rounded-full text-white hover:bg-white/15" aria-label="Fermer">
            <X className="h-6 w-6" />
          </button>
        </div>

        {/* Contenu de la diapositive */}
        <div key={`${round}-${slide.key}`} className="relative z-10 flex h-full flex-col justify-center px-7 pb-12 pt-20" aria-live="polite">
          {slide.summary ? <Summary w={data} onReplay={replay} onClose={onClose} /> : slide.body}
        </div>

        {index === 0 && (
          <p className="pointer-events-none absolute inset-x-0 bottom-[max(1.5rem,env(safe-area-inset-bottom))] z-20 text-center text-sm font-medium text-white/80 mc-wrap-rise" style={{ animationDelay: "1400ms" }}>
            Touchez pour continuer
          </p>
        )}
      </div>
    </div>,
    document.body
  );
}
