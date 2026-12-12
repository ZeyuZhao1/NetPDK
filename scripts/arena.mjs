// Paired deals. The challenger plays every seat against copies of the baseline.
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { Game, botMove } from '../cloud/game.js';
const [baseline, deals = '100', seats = '3', seed = '42', decks = '1', preset = 'full'] =
  process.argv.slice(2);
if (
  !baseline ||
  ![deals, seats, decks].every((n) => Number.isInteger(+n) && +n > 0) ||
  +seats < 2 ||
  +seats > 12 ||
  +decks > 6 ||
  !['full', 'classic', 'strict'].includes(preset)
)
  throw Error('Usage: node scripts/arena.mjs baseline.mjs [deals seats seed decks preset]');
const { botMove: old } = await import(pathToFileURL(resolve(baseline)));
let state = Number(seed) >>> 0;
const random = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296;
const wins = Array(+seats).fill(0),
  times = [];
let games = 0;
for (let i = 0; i < +deals; i++) {
  const start = new Game();
  start.update_room_settings({
    num_decks: +decks,
    include_jokers: preset === 'full',
    allow_rocket: preset === 'full',
    allow_four_with_two: preset !== 'classic',
    allow_airplane_wings: preset !== 'strict',
  });
  wins.forEach((_, seat) => start.add_player(String(seat), 'bot', true));
  const original = Math.random;
  try {
    Math.random = random;
    start.start_game();
  } finally {
    Math.random = original;
  }
  for (const seat of start.player_order) {
    const g = new Game(start.toJSON());
    let steps = 0;
    while (g.game_started) {
      const id = g.current_turn_sid,
        now = performance.now();
      const move = (id === seat ? botMove : old)(g, id);
      if (id === seat) times.push(performance.now() - now);
      const [ok, error] = move[0] === 'pass' ? g.pass_turn(id) : g.play_turn(id, move);
      if (!ok || ++steps > 324 * seats) throw Error(JSON.stringify({ error, move, i, seat, id }));
    }
    games++;
    if (g.last_player_sid === seat) wins[seat]++;
  }
}
times.sort((a, b) => a - b);
console.log({
  deals,
  seats,
  seed,
  decks,
  preset,
  games,
  wins,
  rate: wins.reduce((a, b) => a + b) / games,
  p95ms: times[Math.floor(times.length * 0.95)],
  maxMs: times.at(-1),
});
