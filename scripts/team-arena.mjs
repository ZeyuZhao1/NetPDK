// Matched deals: swap entire teams, never the cards or auction. The comparison
// player uses identical move generation, but no search or risk estimation.
import { Game } from '../static/js/rules.js';
import { beginTable, tableView, tableAction } from '../cloud/tables.js';
import { teamBot } from '../cloud/team-ai.js';
import { shapes, higher } from '../static/js/variants.js';

let seed = Number(process.argv[3] || 123);
const deals = Number(process.argv[2] || 100);
const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32;
function side(view, s) {
  return view.room_settings.mode === 'gd'
    ? view.player_order.indexOf(s) % 2
    : Number(view.round.landlord === s);
}
function greedy(view) {
  const {
    round: r,
    my_hand: hand,
    room_settings: { mode },
  } = view;
  const legal = shapes(hand, mode, r.level).filter((m) => higher(m, r.last));
  const cost = (m) => m.power * 1000 + m.value - (r.last ? 0 : m.n * 20);
  const finish = legal.find((m) => m.n === hand.length);
  if (!finish && (!legal.length || (r.last && side(view, view.my_sid) === side(view, view.last_player_sid))))
    return { event: 'pass_turn' };
  const m = finish || legal.sort((a, b) => cost(a) - cost(b))[0];
  return { event: 'play_cards', data: { cards: m.cards, key: m.key } };
}
for (const mode of ['ddz', 'gd']) {
  const wins = [0, 0],
    time = [];
  for (let i = 0; i < deals; i++) {
    const start = new Game();
    start.update_room_settings({ mode });
    for (let k = 0; k < (mode === 'gd' ? 4 : 3); k++) start.add_player(String(k), 'bot' + k, true);
    const original = Math.random;
    try {
      Math.random = random;
      beginTable(start);
      while (start.round.phase === 'bid') {
        const id = start.current_turn_sid,
          d = teamBot(tableView(start, id));
        tableAction(start, id, d.event, d.data);
      }
      if (mode === 'gd') start.round.level = 2 + (i % 13);
    } finally {
      Math.random = original;
    }
    for (let team = 0; team < 2; team++) {
      const g = new Game(start.toJSON());
      let steps = 0;
      while (g.game_started) {
        const id = g.current_turn_sid,
          view = tableView(g, id),
          smart = side(view, id) === team;
        const before = performance.now();
        const d = (smart ? teamBot : greedy)(view);
        if (smart) time.push(performance.now() - before);
        tableAction(g, id, d.event, d.data);
        if (++steps > 440) throw Error('unbounded game');
      }
      if (side(g, g.round.out[0]) === team) wins[team]++;
    }
  }
  time.sort((a, b) => a - b);
  console.log({
    mode,
    deals,
    wins,
    rate: (wins[0] + wins[1]) / (deals * 2),
    p95ms: time[Math.floor(time.length * 0.95)],
  });
}
