import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../static/js/rules.js';
import { declarations, shapes, higher, exchangeOptions } from '../static/js/variants.js';
import { beginTable, tableView, tableAction, setupTribute } from '../cloud/tables.js';
import { teamBot } from '../cloud/team-ai.js';

const cards = (...ranks) =>
  ranks.flatMap(([r, count = 1]) => Array.from({ length: count }, (_, i) => '♠♣♥♦'[i % 4] + r));
const table = (mode) => {
  const g = new Game();
  g.update_room_settings({ mode });
  for (const s of mode === 'gd' ? 'abcd' : 'abc') g.add_player(s, s, true);
  beginTable(g);
  return g;
};
const act = (g, event, data) => tableAction(g, g.current_turn_sid, event, data);
const play = (g, ...cards) => act(g, 'play_cards', { cards });
const pass = (g) => act(g, 'pass_turn');
const types = (h, mode = 'gd', level = 7) => declarations(h, mode, { level }).map((m) => m.type);

test('landlord auction is private, ordered, supports redealing and immediate 3', () => {
  const g = table('ddz');
  const first = g.current_turn_sid;
  assert.equal(g.round.bottom.length, 3);
  for (const s of 'abc') {
    const v = tableView(g, s);
    assert.deepEqual(v.round.bottom, []);
    assert.equal(v.my_hand.length, 17);
    assert.equal(
      v.players.some((p) => 'hand' in p),
      false,
    );
  }
  assert.throws(() => play(g, '♠3'));
  for (let i = 0; i < 3; i++) act(g, 'bid', { bid: 0 });
  assert.equal(g.round.deal, 2);
  assert.notEqual(g.current_turn_sid, first);
  const id = g.current_turn_sid;
  act(g, 'bid', { bid: 1 });
  assert.throws(() => act(g, 'bid', { bid: 1 }));
  assert.throws(() => act(g, 'bid', { bid: 2.5 }));
  act(g, 'bid', { bid: 0 });
  act(g, 'bid', { bid: 0 });
  assert.equal(g.round.landlord, id);
  assert.equal(g.current_turn_sid, id);
  const cards = tableView(g, 'a').round.bottom;
  assert.equal(cards.length, 3);
  assert.ok(cards.every((c) => g.players[id].hand.includes(c)));
  assert.equal(new Set(g.player_order.flatMap((s) => g.players[s].hand)).size, 54);
  assert.throws(() => act(g, 'bid', { bid: 3 }));
  const h = table('ddz');
  act(h, 'bid', { bid: 3 });
  assert.equal(h.round.phase, 'play');
});

test('landlord attachments, sequences, rockets and four-with-two boundaries', () => {
  const check = (hand, type) => assert.ok(types(hand, 'ddz').includes(type), hand.join(' '));
  check(cards(['3', 3], ['9']), '三带一');
  check(cards(['3', 3], ['2', 2]), '三带二');
  check(cards(['3', 4], ['2', 2]), '四带两单');
  check(cards(['4', 4], ['9', 2], ['Q', 2]), '四带两对');
  const plane = cards(['8', 3], ['9', 3]);
  check(plane, '飞机');
  check([...plane, '♠2', '小王'], '飞机带单');
  check([...plane, '♠A', '♥A'], '飞机带单');
  check([...plane, ...cards(['2', 2], ['K', 2])], '飞机带对');
  check(['小王', '大王'], '火箭');
  for (const h of [
    [...plane, '大王', '小王'],
    [...plane, '♦8', '小王'],
    cards(['A', 3], ['2', 3]),
    cards(['J'], ['Q'], ['K'], ['A'], ['2']),
    cards(['Q', 4], ['4', 4]),
  ])
    assert.deepEqual(types(h, 'ddz'), []);
});

test('spring and reverse spring stack with bombs; score is zero sum', () => {
  const g = table('ddz');
  g.current_turn_sid = 'a';
  act(g, 'bid', { bid: 3 });
  g.players.a.hand = cards(['9', 4]);
  play(g, ...g.players.a.hand);
  assert.deepEqual(g.round.change, [24, -12, -12]);
  assert.equal(g.round.multiplier, 4);
  beginTable(g);
  g.current_turn_sid = 'a';
  act(g, 'bid', { bid: 3 });
  g.players.a.hand = ['♠3', '♣8'];
  g.players.b.hand = ['♠4'];
  play(g, '♠3');
  play(g, '♠4');
  assert.match(g.round.summary, /反春/);
  assert.deepEqual(g.round.scores, [12, -6, -6]);
});

test('guandan promoted rank, low ace sequences, no wrap, no joker substitution', () => {
  const moves = (h) => declarations(h, 'gd', { level: 7 });
  assert.ok(higher(moves(['♠7'])[0], moves(['♠A'])[0]));
  assert.ok(higher(moves(['小王'])[0], moves(['♥7'])[0]));
  assert.equal(moves(['♥7', '♥7']).length, 1);
  assert.deepEqual(types(['大王', '♥7']), []);
  assert.deepEqual(types(['♠3', '♣3', '♦3', '大王', '大王']), ['三带二']);
  assert.deepEqual(types(cards(['A', 2], ['2', 2], ['3', 2])), ['连对']);
  assert.deepEqual(types(cards(['A', 3], ['2', 3])), ['钢板']);
  assert.deepEqual(types(['♠A', '♥2', '♠3', '♠4', '♠5']), ['顺子']);
  assert.deepEqual(types(['♠K', '♥A', '♦2', '♠3', '♠4']), []);
  assert.deepEqual(types(['♠3', '♥4', '♠5', '♠6', '♠7', '♣8']), []);
  assert.deepEqual(types(cards(['8', 3], ['9'])), []);
});

test('all bomb tiers and declarations are distinct; stored choice governs the next play', () => {
  const moves = (h) => declarations(h, 'gd', { level: 7 });
  const line = [
    cards(['3', 4]),
    cards(['7', 4]),
    cards(['4', 5]),
    ['♠A', '♠2', '♠3', '♠4', '♠5'],
    ['♦10', '♦J', '♦Q', '♦K', '♥7'],
    cards(['3', 6]),
    cards(['3', 7]),
    cards(['3', 8]),
    [...cards(['3', 8]), '♥7'],
    [...cards(['3', 8]), '♥7', '♥7'],
    ['小王', '小王', '大王', '大王'],
  ].map((h) => moves(h)[0]);
  for (let i = 1; i < line.length; i++) {
    assert.ok(higher(line[i], line[i - 1]));
    assert.equal(higher(line[i - 1], line[i]), false);
  }
  const hand = [...cards(['8', 2], ['9', 2]), '♥7', '♥7'];
  const options = moves(hand);
  assert.deepEqual(new Set(options.map((m) => m.type + m.value)), new Set(['钢板9', '连对9', '连对10']));
  const g = table('gd');
  g.round.level = 7;
  g.current_turn_sid = 'a';
  g.players.a.hand = [...hand, '大王'];
  assert.throws(() => act(g, 'play_cards', { cards: hand, key: 'fake' }));
  act(g, 'play_cards', { cards: hand, key: options.find((m) => m.type === '连对' && m.value === 9).key });
  assert.equal(g.round.last.value, 9);
  g.players.b.hand = cards(['8', 2], ['9', 2], ['10', 2]);
  play(g, ...g.players.b.hand);
  assert.equal(g.round.last.value, 10);
});

test('finished leader passes wind to partner, then double finish awards three levels', () => {
  const g = table('gd');
  g.current_turn_sid = 'a';
  g.players.a.hand = ['大王'];
  g.players.c.hand = ['♠3'];
  play(g, '大王');
  pass(g);
  pass(g);
  pass(g);
  assert.equal(g.current_turn_sid, 'c');
  assert.deepEqual(g.last_played_cards, []);
  assert.throws(() => pass(g));
  play(g, '♠3');
  assert.equal(g.game_started, false);
  assert.deepEqual(g.round.levels, [5, 2]);
  beginTable(g);
  assert.equal(g.round.level, 5);
  assert.equal(g.round.declarer, 0);
});

function rankedFinish(order, level = 2, attempts = 0) {
  const g = table('gd');
  g.round.level = g.round.levels[0] = level;
  g.round.attempts[0] = attempts;
  g.round.out = order.slice(0, 2).split('');
  for (const id of g.round.out) g.players[id].hand = [];
  g.current_turn_sid = order[2];
  g.players[order[2]].hand = ['♠3'];
  play(g, '♠3');
  return g;
}
test('1-3, 1-4, reaching A, failed attempts, changed declarer, and championship reset', () => {
  assert.deepEqual(rankedFinish('abcd').round.levels, [4, 2]);
  assert.deepEqual(rankedFinish('abdc').round.levels, [3, 2]);
  const reach = rankedFinish('abcd', 13);
  assert.equal(reach.round.champion, false);
  assert.equal(reach.round.levels[0], 14);
  assert.equal(rankedFinish('abdc', 14).round.attempts[0], 1);
  assert.equal(rankedFinish('abdc', 14, 2).round.levels[0], 2);
  const other = rankedFinish('badc', 14, 2);
  assert.deepEqual(other.round.levels, [2, 4]);
  beginTable(other);
  assert.equal(other.round.level, 4);
  const g = rankedFinish('abcd', 14);
  assert.equal(g.round.champion, true);
  beginTable(g);
  assert.deepEqual(g.round.levels, [2, 2]);
  assert.equal(g.round.phase, 'play');
});

test('double tribute, ties, protected wild cards, legal returns and cancellation', () => {
  const g = table('gd');
  g.players.a.hand = ['♠3', '♥2', '♣J'];
  g.players.c.hand = ['♣7', '♠Q'];
  g.players.b.hand = ['♠A', '♥2', '♠9'];
  g.players.d.hand = ['小王', '♠8'];
  setupTribute(g, ['a', 'c', 'b', 'd']);
  assert.throws(() => play(g, '♥2'));
  assert.throws(() => pass(g));
  play(g, '♠A');
  play(g, '小王');
  assert.equal(g.current_turn_sid, 'a');
  assert.throws(() => play(g, '♣J'));
  play(g, '♠3');
  play(g, '♣7');
  assert.ok(g.players.a.hand.includes('小王'));
  assert.ok(g.players.b.hand.includes('♣7'));
  assert.equal(g.current_turn_sid, 'd');
  assert.equal(g.round.phase, 'play');
  g.players.d.hand = ['♥A'];
  g.players.b.hand = ['♠A'];
  setupTribute(g, ['a', 'c', 'd', 'b']);
  play(g, '♥A');
  play(g, '♠A');
  assert.equal(g.round.exchange.offers[0].sid, 'b');
  g.players.d.hand = ['大王'];
  g.players.b.hand = ['大王'];
  setupTribute(g, ['a', 'c', 'b', 'd']);
  assert.equal(g.current_turn_sid, 'a');
  assert.equal(g.round.phase, 'play');
  assert.deepEqual(exchangeOptions(['♥2', '♠K', '♣J'], { level: 2, phase: 'return' }), ['♣J']);
});
test('single tribute, including payment to a partner and two red jokers', () => {
  const g = table('gd');
  g.players.c.hand = ['大王', '大王'];
  setupTribute(g, ['a', 'b', 'd', 'c']);
  assert.equal(g.round.phase, 'play');
  assert.equal(g.current_turn_sid, 'a');
  g.players.c.hand = ['♠3', '♠2'];
  g.players.a.hand = ['♠5', '♠A'];
  setupTribute(g, ['a', 'b', 'd', 'c']);
  play(g, '♠2');
  play(g, '♠5');
  assert.equal(g.current_turn_sid, 'c');
  assert.ok(g.players.a.hand.includes('♠2'));
});

test('bots close games with only public cards and their own hand after each restore', () => {
  for (const mode of ['gd', 'ddz']) {
    let g = table(mode);
    for (let round = 0; round < 10; round++) {
      if (round) beginTable(g);
      let turns = 0;
      while (g.game_started) {
        const view = tableView(g, g.current_turn_sid),
          before = JSON.stringify(view);
        const decision = teamBot(view);
        assert.equal(JSON.stringify(view), before);
        act(g, decision.event, decision.data);
        assert.ok(++turns < 450);
        g = new Game(g.toJSON());
        const pile = g.player_order
          .flatMap((s) => g.players[s].hand)
          .concat(g.round.seen, g.round.phase === 'bid' ? g.round.bottom : []);
        assert.equal(pile.length, mode === 'gd' ? 108 : 54);
        assert.equal(new Set(pile).size, 54);
      }
      assert.ok(g.round.winner);
    }
  }
});

test('partners let a winning teammate keep control, but take an immediate finish', () => {
  const g = table('ddz');
  g.current_turn_sid = 'a';
  act(g, 'bid', { bid: 3 });
  g.current_turn_sid = 'b';
  g.players.b.hand = ['♠4', '♠5'];
  play(g, '♠4');
  g.players.c.hand = ['♥7', '♥Q', '♥A'];
  assert.equal(teamBot(tableView(g, 'c')).event, 'pass_turn');
  g.players.c.hand = ['♥7'];
  assert.deepEqual(teamBot(tableView(g, 'c')).data.cards, ['♥7']);
});
test('when a single would let the next enemy win, play a blocking high card', () => {
  const g = table('ddz');
  g.current_turn_sid = 'a';
  act(g, 'bid', { bid: 3 });
  g.players.a.hand = ['♠3', '♠8', '大王'];
  g.players.b.hand = ['♠9'];
  g.players.c.hand = ['♣K', '♦5', '♠6', '小王'];
  assert.deepEqual(teamBot(tableView(g, 'a')).data.cards, ['大王']);
});
test('strategy is independent of the hidden distribution and sealed bottom', () => {
  const g = table('ddz');
  const s = g.current_turn_sid;
  const idea = teamBot(tableView(g, s));
  g.round.bottom = ['大王', '小王', '♠2'];
  for (const other of g.player_order.filter((x) => x !== s)) {
    g.players[other].hand = new Proxy([], {
      get(_, key) {
        if (key === 'length') return 17;
        throw Error('private cards read');
      },
    });
  }
  assert.deepEqual(teamBot(tableView(g, s)), idea);
  assert.deepEqual(tableView(g, s).round.bottom, []);
});
