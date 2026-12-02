// seasonal/ChristmasDecor.jsx — décorations de Noël sur tout le site (public, client, back-office)
// Guirlande lumineuse en haut de l'écran, neige, traîneau du Père Noël qui traverse
// l'écran de temps en temps, bonnet sur les logos (.mc-logo, via index.css), message
// de vœux une fois par jour, et feux d'artifice pour le nouvel an (31/12 → 6/01).
// Purement décoratif : rien ne capte les clics, rien n'est lu par les lecteurs d'écran
// (sauf le message de vœux), et neige / traîneau disparaissent si l'appareil demande
// moins d'animations.
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { isChristmasSeason, isChristmasHidden, hideChristmas, shouldGreet, markGreeted, greetingFor, isFireworksTime } from "./christmas";
import Fireworks from "./Fireworks";

// ─── Guirlande lumineuse ─────────────────────────────────────────────────────
const BULB_COLORS = ["#ef4444", "#facc15", "#22c55e", "#3b82f6"];
const SWAG = 80; // largeur d'un arc, en px
// Points de l'arc M0 1 Q40 15 80 1 où pendent les ampoules
const BULB_POINTS = [0.25, 0.5, 0.75].map((t) => ({
  x: 2 * (1 - t) * t * 40 + t * t * 80,
  y: (1 - t) ** 2 + 2 * (1 - t) * t * 15 + t * t,
}));

function Garland() {
  const [count, setCount] = useState(() => Math.ceil(window.innerWidth / SWAG) + 1);

  useEffect(() => {
    const onResize = () => setCount(Math.ceil(window.innerWidth / SWAG) + 1);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  return (
    <div className="absolute inset-x-0 top-[env(safe-area-inset-top)] flex h-5 overflow-hidden">
      {Array.from({ length: count }, (_, i) => (
        <svg key={i} viewBox="0 0 80 20" width={SWAG} height="20" className="shrink-0">
          <path d="M0 1 Q40 15 80 1" stroke="#166534" strokeWidth="1.3" fill="none" />
          {BULB_POINTS.map((p, j) => {
            const n = i * 3 + j;
            const color = BULB_COLORS[n % BULB_COLORS.length];
            return (
              <g key={j}>
                <rect x={p.x - 1.3} y={p.y - 0.5} width="2.6" height="2.4" rx="0.5" fill="#4b5563" />
                <g className="mc-bulb" style={{ animationDelay: `${(n % 5) * 0.37}s` }}>
                  <ellipse cx={p.x} cy={p.y + 4.6} rx="4.2" ry="5" fill={color} opacity="0.3" />
                  <ellipse cx={p.x} cy={p.y + 4.6} rx="2.4" ry="3.4" fill={color} />
                </g>
              </g>
            );
          })}
        </svg>
      ))}
    </div>
  );
}

// ─── Neige ───────────────────────────────────────────────────────────────────
const makeFlakes = () => {
  const count = window.innerWidth < 640 ? 14 : 30;
  return Array.from({ length: count }, (_, i) => {
    const duration = 10 + Math.random() * 12;
    return {
      id: i,
      x: `${Math.random() * 100}vw`,
      size: 3 + Math.random() * 4,
      glyph: i % 5 === 0,                 // un flocon dessiné sur cinq, les autres en points
      opacity: 0.5 + Math.random() * 0.45,
      duration: `${duration}s`,
      delay: `${-Math.random() * duration}s`, // déjà en train de tomber à l'arrivée
      sway: `${6 + Math.random() * 16}px`,
      swayDuration: `${2.5 + Math.random() * 3}s`,
    };
  });
};

function Snow() {
  const [flakes] = useState(makeFlakes);
  return flakes.map((f) => (
    <span
      key={f.id}
      className="mc-flake"
      style={{ "--x": f.x, "--dur": f.duration, "--delay": f.delay, "--sway": f.sway, "--sway-dur": f.swayDuration, opacity: f.opacity }}
    >
      {f.glyph ? (
        <span className="block leading-none text-sky-300" style={{ fontSize: f.size * 2.6 }}>❄</span>
      ) : (
        <span className="block rounded-full bg-sky-200 shadow-[0_0_3px_rgb(14_165_233_/_0.45)]" style={{ width: f.size, height: f.size }} />
      )}
    </span>
  ));
}

// ─── Père Noël ───────────────────────────────────────────────────────────────
function Reindeer({ x, y, coat }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <path d="M-11 4 L-19 16 M-6 5 L-11 17 M9 4 L17 14 M13 3 L23 9" stroke="#78350f" strokeWidth="2.2" strokeLinecap="round" />
      <ellipse cx="0" cy="0" rx="17" ry="7.5" fill={coat} />
      <path d="M-17 -3 q-4 -2 -5 1" stroke="#fef3c7" strokeWidth="2.5" strokeLinecap="round" fill="none" />
      <path d="M11 -4 Q15 -10 19 -14" stroke={coat} strokeWidth="6" strokeLinecap="round" fill="none" />
      <ellipse cx="23" cy="-15" rx="6.5" ry="4.2" fill={coat} transform="rotate(-12 23 -15)" />
      <circle cx="29.3" cy="-16" r="1.6" fill="#3f2a1d" />
      <circle cx="23.5" cy="-17" r="0.9" fill="#111827" />
      <path d="M18 -18 l-3 -9 M16.6 -22.5 l-5 -3 M20 -18 l2 -10 M21.2 -23 l4.5 -3" stroke="#78350f" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M2 -7 Q4 0 2 7" stroke="#dc2626" strokeWidth="2.4" fill="none" />
      <circle cx="3.4" cy="1" r="1.8" fill="#fbbf24" />
    </g>
  );
}

// Traîneau, Père Noël qui fait signe de la main, hotte de cadeaux et deux rennes
function Sleigh({ className }) {
  return (
    <svg viewBox="0 0 250 92" className={className}>
      <g fill="#fbbf24">
        <circle cx="6" cy="54" r="1.6" opacity=".5" />
        <circle cx="14" cy="49" r="2.2" opacity=".75" />
        <circle cx="4" cy="44" r="1.2" opacity=".4" />
      </g>
      <path d="M98 50 Q122 38 140 45 M98 50 Q160 30 190 39" stroke="#78350f" strokeWidth="1.3" fill="none" />
      {/* Hotte */}
      <path d="M18 44 Q12 20 30 16 Q46 15 44 44 Z" fill="#7c2d12" />
      <path d="M25 18 Q31 11 37 18" stroke="#fbbf24" strokeWidth="2" fill="none" strokeLinecap="round" />
      <rect x="29" y="25" width="9" height="8" rx="1" fill="#16a34a" />
      <path d="M33.5 25v8M29 29h9" stroke="#fbbf24" strokeWidth="1.3" />
      {/* Père Noël */}
      <ellipse cx="58" cy="40" rx="13" ry="12" fill="#dc2626" />
      <path d="M66 34 L76 22" stroke="#dc2626" strokeWidth="5.5" strokeLinecap="round" />
      <circle cx="77" cy="20" r="3.2" fill="#15803d" />
      <circle cx="61" cy="22" r="7" fill="#fcd5b5" />
      <path d="M53 22 Q54 37 62 37 Q70 37 69 23 Q61 28 53 22 Z" fill="#fff" />
      <path d="M57 27 Q62 25 66 27" stroke="#f3f4f6" strokeWidth="2.4" fill="none" strokeLinecap="round" />
      <circle cx="64" cy="20.5" r="1.1" fill="#1f2937" />
      <circle cx="67.4" cy="23.5" r="1.7" fill="#f8a58c" />
      <path d="M53 17 Q55 8 63 8 Q69 8 69 16 Z" fill="#dc2626" />
      <path d="M56 10 Q49 5 44 11" stroke="#dc2626" strokeWidth="4.5" fill="none" strokeLinecap="round" />
      <circle cx="43" cy="12.5" r="3.3" fill="#fff" />
      <rect x="51.5" y="15" width="19" height="4.6" rx="2.3" fill="#fff" />
      {/* Traîneau */}
      <path d="M14 34 Q8 34 10 44 L15 64 H90 Q99 64 101 54 Q102 46 94 46 H40 Q32 46 30 39 Q27 33 14 34 Z" fill="#b91c1c" />
      <path d="M18 52 H92" stroke="#fbbf24" strokeWidth="2" />
      <path d="M10 74 H88 Q101 74 101 63" stroke="#d97706" strokeWidth="3" fill="none" strokeLinecap="round" />
      <path d="M26 74 V64 M76 74 V64" stroke="#d97706" strokeWidth="2.5" />
      <Reindeer x={150} y={50} coat="#92400e" />
      <Reindeer x={199} y={43} coat="#a16207" />
    </svg>
  );
}

export function SantaFace({ className }) {
  return (
    <svg viewBox="0 0 64 64" className={className}>
      <circle cx="32" cy="38" r="17" fill="#fcd5b5" />
      <path d="M14 36 Q14 62 32 62 Q50 62 50 36 Q44 46 32 44 Q20 46 14 36 Z" fill="#fff" />
      <path d="M23 45 Q32 41 41 45" stroke="#f3f4f6" strokeWidth="4" fill="none" strokeLinecap="round" />
      <circle cx="26" cy="35" r="2" fill="#1f2937" />
      <circle cx="38" cy="35" r="2" fill="#1f2937" />
      <circle cx="32" cy="40" r="3" fill="#f8a58c" />
      <path d="M14 28 Q16 6 34 6 Q46 6 50 20 L50 28 Z" fill="#dc2626" />
      <path d="M40 8 Q54 6 56 20" stroke="#dc2626" strokeWidth="7" fill="none" strokeLinecap="round" />
      <circle cx="56" cy="22" r="5" fill="#fff" />
      <rect x="11" y="24" width="42" height="9" rx="4.5" fill="#fff" />
    </svg>
  );
}

// ─── Décor complet ───────────────────────────────────────────────────────────
export default function ChristmasDecor() {
  const [active, setActive] = useState(() => isChristmasSeason() && !isChristmasHidden());
  const [greeting, setGreeting] = useState(() => active && shouldGreet());
  const wishes = greetingFor();
  // Pas de feux d'artifice si l'appareil demande moins d'animations
  const [fireworks] = useState(
    () => isFireworksTime() && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  );

  // Bonnet sur les logos (index.css) tant que les décorations sont visibles
  useEffect(() => {
    if (!active) return undefined;
    document.documentElement.dataset.season = "christmas";
    return () => {
      delete document.documentElement.dataset.season;
    };
  }, [active]);

  // Message de vœux : une fois par jour, disparaît seul après 9 s
  useEffect(() => {
    if (!greeting) return undefined;
    markGreeted();
    const t = setTimeout(() => setGreeting(false), 9000);
    return () => clearTimeout(t);
  }, [greeting]);

  if (!active) return null;

  return createPortal(
    <>
      <div className="pointer-events-none fixed inset-0 z-[35] overflow-hidden" aria-hidden="true">
        {fireworks && <Fireworks />}
        <Snow />
        {/* Le traîneau traverse le haut de l'écran toutes les 45 s */}
        <div className="mc-sleigh">
          <Sleigh className="h-[3.75rem] w-40 sm:h-[5.25rem] sm:w-56" />
        </div>
        <Garland />
      </div>

      {greeting && (
        <div
          role="status"
          className="fixed left-1/2 top-[calc(env(safe-area-inset-top)+5rem)] z-[65] flex w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 items-center gap-3 rounded-2xl bg-red-700 p-3 pr-2 text-white shadow-2xl ring-1 ring-amber-300/50"
        >
          <SantaFace className="h-12 w-12 shrink-0" />
          <div className="min-w-0 flex-1 text-sm">
            <p className="font-bold text-amber-200">{wishes.title}</p>
            <p className="text-red-50">{wishes.text}</p>
            <button
              type="button"
              onClick={() => {
                hideChristmas();
                setGreeting(false);
                setActive(false);
              }}
              className="mt-1 text-xs font-semibold text-red-200 underline underline-offset-2 hover:text-white"
            >
              Masquer les décorations
            </button>
          </div>
          <button type="button" onClick={() => setGreeting(false)} className="self-start rounded-full p-1.5 text-red-200 hover:bg-white/10 hover:text-white" aria-label="Fermer">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </>,
    document.body
  );
}
