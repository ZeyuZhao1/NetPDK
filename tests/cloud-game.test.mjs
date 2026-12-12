import test from 'node:test';
import assert from 'node:assert/strict';
import {Game, HandType as H, botMove} from '../cloud/game.js';

const cards = (...groups) => groups.flatMap(([rank,n=1]) => Array.from({length:n},(_,i) => ['♠','♥','♣','♦'][i%4] + rank));
const setup = (hands) => {
  const game = new Game();
  hands.forEach((hand,i) => {game.add_player(String(i),`Player ${i}`,true);game.players[String(i)].hand = hand;});
  game.game_started = true; game.current_turn_sid = '0'; game.last_player_sid = '0';
  return game;
};

test('recognizes all supported hands and sequence limits', () => {
  const game = new Game();
  const samples = [
    [H.SINGLE,cards(['3'])], [H.PAIR,cards(['4',2])], [H.THREE_OF_A_KIND,cards(['5',3])],
    [H.THREE_WITH_ONE,cards(['6',3],['8'])], [H.THREE_WITH_TWO,cards(['7',3],['8',2])],
    [H.STRAIGHT,cards(['3'],['4'],['5'],['6'],['7'])],
    [H.CONSECUTIVE_PAIRS,cards(['3',2],['4',2],['5',2])],
    [H.AIRPLANE,cards(['3',3],['4',3])],
    [H.AIRPLANE_WITH_SINGLES,cards(['3',3],['4',3],['6'],['8'])],
    [H.AIRPLANE_WITH_PAIRS,cards(['3',3],['4',3],['6',2],['8',2])],
    [H.BOMB,cards(['9',4])], [H.FOUR_WITH_TWO,cards(['9',4],['3'],['4'])],
    [H.FOUR_WITH_TWO,cards(['9',4],['3',2])],
    [H.FOUR_WITH_TWO,cards(['9',4],['3',2],['4',2])], [H.ROCKET,['小王','大王']],
  ];
  for (const [type,hand] of samples) assert.equal(game._get_play_info(hand).hand_type,type,JSON.stringify(hand));
  for (const hand of [[],['bogus'],cards(['10'],['J'],['Q'],['K'],['A'],['2']),cards(['3'],['4'],['5'],['6']),cards(['3',5])]) assert.equal(game._get_play_info(hand).hand_type,H.UNKNOWN);
  game.update_room_settings({allow_rocket:false,allow_four_with_two:false,allow_airplane_wings:false});
  for (const type of [H.ROCKET,H.FOUR_WITH_TWO,H.AIRPLANE_WITH_SINGLES,H.AIRPLANE_WITH_PAIRS]) {
    for (const [sampleType,hand] of samples) if (sampleType === type) assert.equal(game._get_play_info(hand).hand_type,H.UNKNOWN);
  }
});

test('turns, ownership multiplicities, passing and winner are authoritative', () => {
  const game = setup([cards(['3'],['6']),cards(['4'],['7']),cards(['5'],['8'])]);
  const before = game.toJSON();
  assert.equal(game.play_turn('1',cards(['4']))[0],null);
  assert.equal(game.play_turn('0',['♠3','♠3'])[0],null);
  assert.equal(game.pass_turn('0')[0],false);
  assert.deepEqual(game.toJSON(),before);
  assert.equal(game.play_turn('0',cards(['3']))[0],'OK');
  assert.equal(game.play_turn('1',cards(['4']))[0],'OK');
  assert.equal(game.play_turn('2',cards(['5']))[0],'OK');
  assert.equal(game.pass_turn('0')[0],true);
  assert.equal(game.pass_turn('1')[0],true);
  assert.equal(game.current_turn_sid,'2');
  assert.deepEqual(game.last_played_cards,[]);
  assert.equal(game.pass_turn('2')[0],false);
  assert.equal(game.play_turn('2',cards(['8']))[0],'WIN');
  assert.equal(game.game_started,false);
  assert.equal(game.play_turn('0',cards(['6']))[0],null);
  assert.equal(game.start_game(),true);
  assert.equal(game.current_turn_sid,'0');
  assert.deepEqual(game.last_played_cards,[]);
  assert.ok(game.player_order.every(sid => game.players[sid].hand.length === 18));
});

test('same type, equal length, bombs and rockets govern following', () => {
  const game = new Game();
  game.current_turn_sid = 'b'; game.last_player_sid = 'a';
  game.last_played_cards = cards(['3',2]);
  assert.equal(game._validate_play(cards(['4']))[0],false);
  assert.equal(game._validate_play(cards(['3',2]))[0],false);
  assert.equal(game._validate_play(cards(['4',2]))[0],true);
  assert.equal(game._validate_play(cards(['3',4]))[0],true);
  game.last_played_cards = cards(['4',4]);
  assert.equal(game._validate_play(cards(['3',4]))[0],false);
  assert.equal(game._validate_play(['小王','大王'])[0],true);
  game.last_played_cards = ['小王','大王'];
  assert.equal(game._validate_play(cards(['2',4]))[0],false);
  game.last_played_cards = cards(['3'],['4'],['5'],['6'],['7']);
  assert.equal(game._validate_play(cards(['4'],['5'],['6'],['7'],['8'],['9']))[0],false);
});

test('serialization and private snapshots do not share state or leak opponents', () => {
  const game = setup([cards(['3'],['6']),cards(['4'],['7'])]);
  const saved = game.toJSON();
  const restored = new Game(saved);
  assert.deepEqual(restored.toJSON(),saved);
  const state = restored.get_game_state('0');
  assert.deepEqual(state.my_hand,game.players['0'].hand);
  assert.equal(state.players[1].hand,undefined);
  assert.equal(state.deck,undefined);
  state.my_hand.pop(); state.room_settings.num_decks = 6; state.player_order.pop();
  saved.players['0'].hand.pop();
  assert.equal(restored.players['0'].hand.length,2);
  assert.equal(restored.room_settings.num_decks,1);
  assert.equal(restored.player_order.length,2);
  assert.deepEqual(restored.get_game_state('stranger').my_hand,[]);
});

test('settings and lobby limits; exact deck counts for six decks', () => {
  const game = new Game();
  assert.equal(game.start_game(),false);
  for (let i=0; i<12; i++) assert.equal(game.add_player(String(i),'Player'),true);
  assert.equal(game.add_player('overflow','Overflow'),false);
  game.update_room_settings({num_decks:100, include_jokers:false, made_up:true, allow_rocket:'false'});
  assert.equal(game.room_settings.num_decks,6);
  assert.equal(game.room_settings.allow_rocket,true);
  assert.equal(game.room_settings.made_up,undefined);
  assert.equal(game.start_game(),true);
  assert.equal(game.add_player('later','Later'),false);
  const all = game.player_order.flatMap(sid => game.players[sid].hand);
  assert.equal(all.length,312);
  assert.equal(all.filter(card => card === '♠3').length,6);
  assert.ok(all.every(card => !card.includes('王')));
  assert.equal(game.start_game(),false);
});

test('bots finish real games across player counts, deck counts and optional rules', () => {
  for (const [players,decks,jokers] of [[2,1,true],[3,1,false],[6,2,true],[12,6,true]]) {
    const game = new Game();
    game.update_room_settings({num_decks:decks,include_jokers:jokers,allow_airplane_wings:decks===1,allow_four_with_two:decks===1});
    for (let i=0;i<players;i++) game.add_player(String(i),`Bot ${i}`,true);
    game.start_game();
    const dealt = game.player_order.reduce((n,sid) => n+game.players[sid].hand.length,0);
    let turns = 0;
    while (game.game_started && turns++ < dealt * players + players) {
      const sid = game.current_turn_sid;
      const move = botMove(game,sid);
      if (move[0] === 'pass') assert.equal(game.pass_turn(sid)[0],true);
      else assert.ok(['OK','WIN'].includes(game.play_turn(sid,move)[0]),JSON.stringify(move));
    }
    assert.equal(game.game_started,false,`${players} players, ${decks} decks`);
    assert.equal(game.players[game.last_player_sid].hand.length,0);
  }
});

test('removing players does not leave a stale turn or infinite cycle', () => {
  const game = setup([cards(['3']),cards(['4']),cards(['5'])]);
  game.remove_player('0');
  assert.equal(game.current_turn_sid,'1');
  assert.equal(game.last_player_sid,null);
  assert.equal(game.play_turn('1',cards(['4']))[0],'WIN');
  game.remove_player('1');
  assert.equal(game.game_started,false);
  game.remove_player('2');
  assert.equal(game.current_turn_sid,null);
});

function following(hand,last,opponentCount=8) {
  const game=setup([hand,Array(opponentCount).fill('♠10')]);
  game.last_player_sid='1';game.last_played_cards=last;
  return game;
}

test('bot preserves a straight and pairs instead of reflexively following low', () => {
  const game=following(cards(['5'],['6'],['7'],['8'],['9'],['K']),cards(['4']));
  assert.deepEqual(botMove(game,'0'),cards(['K']));
  const pair=following(cards(['6',2],['9'],['Q']),cards(['5']));
  assert.deepEqual(botMove(pair,'0'),cards(['9']));
});

test('bot blocks public imminent single and pair finishes with high control', () => {
  const single=following(cards(['4'],['Q'],['A'],['6',3]),cards(['3']),1);
  assert.deepEqual(botMove(single,'0'),cards(['A']));
  const pair=following(cards(['4',2],['K',2],['A',2],['7']),cards(['3',2]),2);
  assert.deepEqual(botMove(pair,'0'),cards(['A',2]));
  const lead=setup([cards(['3'],['A'],['7',2]),cards(['4'])]);
  assert.deepEqual(botMove(lead,'0'),cards(['7',2]));
});

test('bot uses a bomb to stop an imminent finish but saves it in a long quiet game', () => {
  const urgent=following(cards(['3',4],['4'],['6']),cards(['A']),1);
  assert.deepEqual(botMove(urgent,'0'),cards(['3',4]));
  const quiet=following(cards(['3',4],['4'],['6'],['8'],['10'],['Q'],['A']),cards(['2']),8);
  assert.deepEqual(botMove(quiet,'0'),['pass']);
});

test('bot chooses varied attachments to preserve a pair and rocket', () => {
  const game=following([...cards(['5',3],['3',2],['9']),'小王','大王'],cards(['4',3],['6']));
  const move=botMove(game,'0');
  assert.deepEqual(move,cards(['5',3],['9']));
  const plane=following([...cards(['4',3],['5',3],['3',2],['7'],['9']),'小王','大王'],cards(['3',3],['4',3],['6'],['8']));
  const planeMove=botMove(plane,'0');
  assert.equal(plane._get_play_info(planeMove).hand_type,H.AIRPLANE_WITH_SINGLES);
  assert.ok(planeMove.includes('♠7') && planeMove.includes('♠9'));
  assert.ok(!planeMove.includes('♠3') && !planeMove.includes('♥3'));
});

test('bot takes a complete legal winning hand before other strategy', () => {
  const hand=cards(['5',3],['7',2]);
  const game=following(hand,cards(['4',3],['6',2]),1);
  assert.deepEqual(botMove(game,'0'),hand);
  assert.equal(game.play_turn('0',botMove(game,'0'))[0],'WIN');
});

test('suggestions work for humans and cannot depend on hidden opponent cards', () => {
  const game=following(cards(['5'],['6'],['7'],['8'],['9'],['K']),cards(['4']),4);
  game.players['0'].is_bot=false;
  const expected=botMove(game,'0');
  game.players['1'].hand=cards(['2',4]);
  assert.deepEqual(botMove(game,'0'),expected);
  game.players['1'].hand=new Proxy([],{
    get(_target,key) {
      if (key==='length') return 4;
      throw new Error(`bot inspected hidden opponent cards: ${String(key)}`);
    }
  });
  game.deck=new Proxy([], {get(){throw new Error('bot inspected shuffled deck');}});
  assert.deepEqual(botMove(game,'0'),expected);
});

test('a second rocket cannot beat a rocket even with several decks',()=>{
  const game=following(['小王','大王','♠3'],['小王','大王']);
  game.update_room_settings({num_decks:2});
  assert.equal(game.play_turn('0',['小王','大王'])[0],null);
  assert.deepEqual(botMove(game,'0'),['pass']);
});

test('only committed plays count, across tricks, reloads and rematches',()=>{
  const game=setup([cards(['3',2],['6']),cards(['4'],['7'])]);
  const legacy=game.toJSON();
  delete legacy.played;
  assert.deepEqual(new Game(legacy).played,Array(15).fill(0));
  assert.equal(game.play_turn('0',['♠3','♠3'])[0],null);
  assert.equal(game.play_turn('0',cards(['3',2]))[0],'OK');
  game.pass_turn('1');
  const restored=new Game(game.toJSON());
  assert.deepEqual(restored.played,[2,...Array(14).fill(0)]);
  assert.equal(restored.play_turn('0',['♠6'])[0],'WIN');
  assert.equal(restored.played[3],1);
  restored.start_game();
  assert.deepEqual(restored.played,Array(15).fill(0));
  assert.equal('deck' in restored.toJSON(),false);
});

test('take an unbeatable lead before shedding the final low single',()=>{
  const game=setup([['♠3','大王'],cards(['5'],['7'],['A']),cards(['6'],['8'],['K'])]);
  assert.deepEqual(botMove(game,'0'),['大王']);
});

test('public counting in a complete duel can prove a deliberate pass',()=>{
  const game=following(cards(['3'],['4',2],['6'],['9']),['♥6'],4);
  // The unseen ranks are 3, 3, 4, 8. Saving 9 to take 8 keeps the
  // opponent from forcing out the remaining low cards.
  game.played=[1,1,4,3,4,3,3,4,4,4,4,4,4,1,1];
  game.players['1'].hand=new Proxy([], {get(_,key){
    if(key==='length') return 4;
    throw Error('read a private card');
  }});
  assert.deepEqual(botMove(game,'0'),['pass']);
  game.played.fill(0);
  assert.deepEqual(botMove(game,'0'),['♠9']);
});
