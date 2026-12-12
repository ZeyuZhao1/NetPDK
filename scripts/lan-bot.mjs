// The Flask adapter supplies only this seat's view and public rank totals.
import { readFileSync } from 'node:fs';
import { Game, botMove } from '../cloud/game.js';
const view = JSON.parse(readFileSync(0, 'utf8'));
const players = Object.fromEntries(
  view.players.map(({ sid, card_count }) => [
    sid,
    { hand: sid === view.my_sid ? view.my_hand : Array(card_count).fill(null) },
  ]),
);
const game = new Game({ ...view, players });
process.stdout.write(JSON.stringify(botMove(game, view.my_sid)));
