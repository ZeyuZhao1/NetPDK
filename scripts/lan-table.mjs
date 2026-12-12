// The Flask table and the Worker share the same rules and strategy modules.
import { readFileSync } from 'node:fs';
import { Game } from '../static/js/rules.js';
import { beginTable, tableAction, tableView } from '../cloud/tables.js';
import { teamBot } from '../cloud/team-ai.js';
const { state, sid, event, data } = JSON.parse(readFileSync(0, 'utf8'));
const game = new Game(state);
function run() {
  if (event === 'start_game') return { message: beginTable(game) };
  if (event === 'bot' || event === 'request_hint') {
    const choice = teamBot(tableView(game, sid));
    if (event === 'request_hint')
      return {
        hint: {
          cards: [],
          ...choice.data,
          message:
            choice.event === 'bid'
              ? choice.data.bid
                ? '建议叫 ' + choice.data.bid + ' 分'
                : '建议不叫'
              : choice.event === 'pass_turn'
                ? '建议过牌'
                : '建议牌已选好。',
        },
      };
    return { message: tableAction(game, sid, choice.event, choice.data) };
  }
  return { message: tableAction(game, sid, event, data) };
}
try {
  const result = run();
  process.stdout.write(JSON.stringify({ ...result, state: game.toJSON() }));
} catch (error) {
  if (error.status !== 400) throw error;
  process.stdout.write(JSON.stringify({ error: error.message }));
}
