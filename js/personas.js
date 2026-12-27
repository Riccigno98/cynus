// Fictional opponents. Each has a rating, a style and habits that shape the human model.
import { paramsForElo } from './human.js';

const P = (o) => ({ ...o, params: paramsForElo(o.elo, o.over || {}) });

export const PERSONAS = [
  P({ id: 'leo', name: 'Leo', age: 8, elo: 400, color: '#f2b84b', city: 'Bologna',
    bio: 'Ha imparato a muovere i pezzi a Natale. Adora la donna e la muove appena può.',
    style: 'Principiante assoluto', over: { queenLove: 2.2, greed: 1.6, speed: 0.6 } }),
  P({ id: 'giulia', name: 'Giulia', age: 15, elo: 650, color: '#ef7d9a', city: 'Torino',
    bio: 'Gioca con il nonno la domenica. Conosce le regole, ma a volte si dimentica dei pezzi indifesi.',
    style: 'Istintiva', over: { greed: 1.3, speed: 0.7 } }),
  P({ id: 'marco', name: 'Marco', age: 67, elo: 850, color: '#8fb3e8', city: 'Napoli',
    bio: 'Pensionato, gioca al circolo del bar. Prudente, ama l\'Italiana e arroccare presto.',
    style: 'Prudente', over: { safety: 1.6, bookTags: { beginner: 2, open: 1.5 }, speed: 1.3 } }),
  P({ id: 'sofia', name: 'Sofia', age: 22, elo: 1050, color: '#c78bf2', city: 'Milano',
    bio: 'Studentessa di ingegneria. Attacca sempre, dà scacco appena può e sacrifica volentieri.',
    style: 'Aggressiva', over: { aggression: 1.4, greed: 0.9, bookTags: { gambit: 3, sharp: 2 } } }),
  P({ id: 'davide', name: 'Davide', age: 34, elo: 1250, color: '#5fd0a5', city: 'Verona',
    bio: 'Iscritto al circolo da due anni. Gioca il Londra con il bianco, ordinato ma senza fantasia.',
    style: 'Sistematico', over: { bookTags: { solid: 2.5, beginner: 1.5 }, safety: 1.3 } }),
  P({ id: 'elena', name: 'Elena', age: 41, elo: 1450, color: '#f28b5b', city: 'Firenze',
    bio: 'Insegnante di matematica. Solida, punisce gli errori e non regala niente.',
    style: 'Solida', over: { bookTags: { solid: 2 }, safety: 1.4, speed: 1.2 } }),
  P({ id: 'andrea', name: 'Andrea', age: 19, elo: 1650, color: '#4fb4f0', city: 'Roma',
    bio: 'Gioca blitz online tutte le sere. Tattico, veloce, a volte troppo ottimista.',
    style: 'Tattico', over: { aggression: 1.1, bookTags: { sharp: 2.5, open: 1.5 }, speed: 0.7 } }),
  P({ id: 'francesca', name: 'Francesca', age: 29, elo: 1850, color: '#e4c56b', city: 'Genova',
    bio: 'Campionessa regionale femminile. Gioco posizionale, finali precisi.',
    style: 'Posizionale', over: { bookTags: { solid: 2.5 }, speed: 1.3 } }),
  P({ id: 'roberto', name: 'Roberto', age: 52, elo: 2050, color: '#9ccf6a', city: 'Padova',
    bio: 'Candidato Maestro. Prepara le aperture e conosce le strutture.',
    style: 'Preparato', over: { speed: 1.2 } }),
  P({ id: 'professore', name: 'Il Professore', age: 74, elo: 2250, color: '#d9d9d9', city: 'Trieste',
    bio: 'Maestro FIDE in pensione. Gentile, paziente e molto, molto forte.',
    style: 'Maestro', over: { speed: 1.4 } }),
];

export const personaById = (id) => PERSONAS.find((p) => p.id === id);

export function suggestPersona(userElo) {
  let best = PERSONAS[0];
  for (const p of PERSONAS) if (Math.abs(p.elo - userElo) < Math.abs(best.elo - userElo)) best = p;
  return best;
}
