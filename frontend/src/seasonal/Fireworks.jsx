// seasonal/Fireworks.jsx — feux d'artifice du nouvel an (dans ChristmasDecor)
// Canvas plein écran, transparent : des salves de 3 à 5 fusées toutes les 22 s, qui
// montent du bas de l'écran et éclatent en gerbes (sphère, anneau, saule doré).
// Entre deux salves, plus rien n'est calculé ni dessiné (batterie). Aucun clic capté.
import { useEffect, useRef } from "react";

// Couleurs assez soutenues pour rester visibles sur le fond clair du site
const COLORS = ["#ef4444", "#f97316", "#eab308", "#16a34a", "#0891b2", "#2563eb", "#9333ea", "#db2777"];
const GOLD = ["#f59e0b", "#d97706"];
const ROCKET_GRAVITY = 0.08;
const FIRST_VOLLEY_MS = 1200;
const VOLLEY_EVERY_MS = 22000;
const MAX_PARTICLES = 700;

const rand = (min, max) => min + Math.random() * (max - min);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

export default function Fireworks() {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d");
    const rockets = [];
    const particles = [];
    const flashes = [];
    const timers = new Set();
    let width = 0;
    let height = 0;
    let scale = 1;          // taille des gerbes selon l'écran
    let frame = null;       // requestAnimationFrame en cours
    let last = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      scale = Math.min(1.25, Math.max(0.6, Math.min(width, height) / 700));
    };

    const later = (fn, ms) => {
      const t = setTimeout(() => {
        timers.delete(t);
        fn();
      }, ms);
      timers.add(t);
    };

    // ── Fusée : monte jusqu'à sa hauteur d'éclatement ──
    const launch = () => {
      if (document.hidden) return;
      const x = rand(width * 0.15, width * 0.85);
      const targetY = rand(height * 0.12, height * 0.42);
      rockets.push({
        x,
        y: height + 10,
        vx: rand(-0.6, 0.6),
        vy: -Math.sqrt(2 * ROCKET_GRAVITY * (height - targetY)) * rand(0.98, 1.04),
        trail: [],
        color: pick(COLORS),
      });
      start();
    };

    const volley = () => {
      const count = Math.round(rand(3, 5));
      let delay = 0;
      for (let i = 0; i < count; i += 1) {
        later(launch, delay);
        delay += rand(300, 850);
      }
    };

    // ── Éclatement ──
    const explode = (r) => {
      const kind = pick(["sphere", "sphere", "ring", "willow"]);
      const colors = kind === "willow" ? GOLD : [r.color, Math.random() < 0.4 ? pick(COLORS) : r.color];
      const small = width < 640;
      const count = Math.round((kind === "ring" ? 56 : 90) * (small ? 0.7 : 1));
      for (let i = 0; i < count && particles.length < MAX_PARTICLES; i += 1) {
        const angle = (Math.PI * 2 * i) / count + rand(-0.05, 0.05);
        const speed = (kind === "ring" ? 4 : kind === "willow" ? rand(1.4, 3.2) : rand(1.2, 4.6)) * scale;
        particles.push({
          x: r.x,
          y: r.y,
          px: r.x,
          py: r.y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          color: colors[i % colors.length],
          life: 1,
          decay: kind === "willow" ? rand(0.006, 0.009) : rand(0.010, 0.015),
          gravity: kind === "willow" ? 0.03 : 0.045,
          width: (kind === "willow" ? 2 : 2.8) * (small ? 0.8 : 1),
        });
      }
      flashes.push({ x: r.x, y: r.y, life: 1, radius: 70 * scale, color: colors[0] });
    };

    // ── Animation (pas de temps borné : pas de saut au retour sur l'onglet) ──
    const tick = (now) => {
      const k = Math.min((now - (last || now)) / 16.67, 3);
      last = now;
      ctx.clearRect(0, 0, width, height);
      ctx.lineCap = "round";

      // Halo de la couleur de la gerbe, bref
      for (let i = flashes.length - 1; i >= 0; i -= 1) {
        const f = flashes[i];
        const g = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.radius);
        g.addColorStop(0, f.color);
        g.addColorStop(1, `${f.color}00`);
        ctx.globalAlpha = 0.35 * f.life;
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.radius, 0, Math.PI * 2);
        ctx.fill();
        f.life -= 0.07 * k;
        if (f.life <= 0) flashes.splice(i, 1);
      }

      for (let i = rockets.length - 1; i >= 0; i -= 1) {
        const r = rockets[i];
        r.trail.push({ x: r.x, y: r.y });
        if (r.trail.length > 10) r.trail.shift();
        r.x += r.vx * k;
        r.y += r.vy * k;
        r.vy += ROCKET_GRAVITY * k;
        ctx.lineWidth = 2.5;
        for (let j = 1; j < r.trail.length; j += 1) {
          ctx.globalAlpha = j / r.trail.length;
          ctx.strokeStyle = j === r.trail.length - 1 ? "#fff7d6" : "#f59e0b";
          ctx.beginPath();
          ctx.moveTo(r.trail[j - 1].x, r.trail[j - 1].y);
          ctx.lineTo(r.trail[j].x, r.trail[j].y);
          ctx.stroke();
        }
        if (r.vy >= -0.6) {
          explode(r);
          rockets.splice(i, 1);
        }
      }

      for (let i = particles.length - 1; i >= 0; i -= 1) {
        const p = particles[i];
        p.px = p.x;
        p.py = p.y;
        p.vx *= 0.985 ** k;
        p.vy = p.vy * 0.985 ** k + p.gravity * k;
        p.x += p.vx * k;
        p.y += p.vy * k;
        p.life -= p.decay * k;
        if (p.life <= 0) {
          particles.splice(i, 1);
          continue;
        }
        // Bien lumineux, puis scintillement en fin de vie
        ctx.globalAlpha = p.life < 0.3 ? p.life * rand(0.6, 2.2) : Math.min(1, p.life * 1.4);
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.width;
        ctx.beginPath();
        ctx.moveTo(p.px - p.vx * 2.5, p.py - p.vy * 2.5);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      if (rockets.length || particles.length || flashes.length) {
        frame = requestAnimationFrame(tick);
      } else {
        frame = null;   // plus rien à dessiner : on s'arrête jusqu'à la prochaine salve
        last = 0;
      }
    };

    function start() {
      if (frame === null) frame = requestAnimationFrame(tick);
    }

    resize();
    window.addEventListener("resize", resize);
    later(volley, FIRST_VOLLEY_MS);
    const interval = setInterval(volley, VOLLEY_EVERY_MS);

    return () => {
      window.removeEventListener("resize", resize);
      clearInterval(interval);
      timers.forEach(clearTimeout);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, []);

  return <canvas ref={canvasRef} className="mc-fireworks absolute inset-0 h-full w-full" />;
}
