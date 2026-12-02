// seasonal/christmas.js — quand afficher les décorations de Noël / fin d'année
// Du 1er décembre au 6 janvier inclus, chaque année : rien à redéployer pour les retirer.
// VITE_CHRISTMAS=on|off force l'affichage (essais hors saison) ou le coupe.
// Chaque visiteur peut les masquer pour la saison (bouton du message d'accueil).

const HIDDEN_KEY = "mc_christmas_hidden";   // saison masquée (année de décembre)
const GREETED_KEY = "mc_christmas_greeted"; // jour du dernier message d'accueil

const today = () => new Date().toLocaleDateString("sv"); // AAAA-MM-JJ, heure locale

const storage = {
  get: (k) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k, v) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* navigation privée : sans mémoire, rien de grave */
    }
  },
};

export const isChristmasSeason = (date = new Date()) => {
  const forced = import.meta.env.VITE_CHRISTMAS;
  if (forced === "on") return true;
  if (forced === "off") return false;
  const m = date.getMonth(); // 11 = décembre, 0 = janvier
  return m === 11 || (m === 0 && date.getDate() <= 6);
};

// Feux d'artifice du nouvel an : le 31 décembre et du 1er au 6 janvier.
// VITE_FIREWORKS=on|off force l'affichage (essais) ou le coupe.
export const isFireworksTime = (date = new Date()) => {
  const forced = import.meta.env.VITE_FIREWORKS;
  if (forced === "on") return true;
  if (forced === "off") return false;
  const m = date.getMonth();
  return (m === 11 && date.getDate() === 31) || (m === 0 && date.getDate() <= 6);
};

// La saison de janvier appartient à celle du décembre précédent
const season = (date = new Date()) => String(date.getMonth() === 0 ? date.getFullYear() - 1 : date.getFullYear());

export const isChristmasHidden = () => storage.get(HIDDEN_KEY) === season();
export const hideChristmas = () => storage.set(HIDDEN_KEY, season());

// Message d'accueil : une fois par jour au plus
export const shouldGreet = () => storage.get(GREETED_KEY) !== today();
export const markGreeted = () => storage.set(GREETED_KEY, today());

// Vœux selon la date : Noël, puis fin d'année, puis nouvel an
export const greetingFor = (date = new Date()) => {
  const m = date.getMonth();
  const d = date.getDate();
  if (m === 0) {
    return { title: `Bonne année ${date.getFullYear()} !`, text: `Toute l'équipe MoveCash vous souhaite une excellente année ${date.getFullYear()}.` };
  }
  if (d >= 26) {
    return { title: "Bonnes fêtes de fin d'année !", text: `Toute l'équipe MoveCash vous souhaite un joyeux réveillon et une belle année ${date.getFullYear() + 1}.` };
  }
  return { title: "Joyeux Noël !", text: "Toute l'équipe MoveCash vous souhaite de très belles fêtes." };
};
