import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

// D1-compatible bindings around actual SQLite exercise conditional revision updates.
function database() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE rooms (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, state TEXT NOT NULL, updated_at INTEGER NOT NULL)');
  return {
    sqlite,
    prepare(sql) {
      let values = [];
      return {
        bind(...args) { values = args; return this; },
        async first() { return sqlite.prepare(sql).get(...values) || null; },
        async run() { const result = sqlite.prepare(sql).run(...values); return {meta: {changes: result.changes}}; },
      };
    },
  };
}
async function harness(t) {
  const db = database();
  t.after(() => db.sqlite.close());
  const {default: worker} = await import('../cloud/worker.js');
  const request = async (path, {method = 'GET', token, body, headers = {}} = {}, handler = worker) => {
    const response = await handler.fetch(new Request(`https://cards.example${path}`, {
      method,
      headers: {...(body === undefined ? {} : {'Content-Type': 'application/json'}), ...(token ? {Authorization: `Bearer ${token}`} : {}), ...headers},
      ...(body === undefined ? {} : {body: JSON.stringify(body)}),
    }), {DB: db});
    const data = await response.json();
    return {status: response.status, ...data};
  };
  const create = async room => {
    const result = await request('/api/rooms', {method: 'POST', body: room ? {room} : {}});
    assert.equal(result.status, 200, result.message);
    return {room: result.room, token: result.token, sid: result.state.my_sid};
  };
  const action = (client, event, data = {}, request_id = crypto.randomUUID()) => request(`/api/rooms/${client.room}`, {method: 'POST', token: client.token, body: {event, data, request_id}});
  const poll = client => request(`/api/rooms/${client.room}`, {token: client.token});
  const join = async (client, name) => { const response = await action(client, 'join_game', {name}); assert.equal(response.status, 200, response.message); return response.state; };
  return {db, request, create, action, poll, join};
}

test('rooms isolate players, authentication and private hands', async t => {
  const h = await harness(t);
  const host = await h.create(), guest = await h.create(host.room), isolated = await h.create();
  await h.join(host, '房主'); await h.join(guest, '朋友'); await h.join(isolated, '另一个房间');
  assert.equal((await h.poll(isolated)).state.players.length, 1);
  assert.equal((await h.poll(host)).state.players.length, 2);
  assert.equal((await h.request(`/api/rooms/${host.room}`)).status, 401);
  assert.equal((await h.request(`/api/rooms/${host.room}`, {token: isolated.token})).status, 401);
  assert.equal((await h.request(`/api/rooms/${host.room}`, {token: 'invalid'})).status, 401);
  for (const [event, data] of [['start_game', {}], ['add_bot', {}], ['update_room_settings', {num_decks: 2, preset: 'full'}]]) {
    assert.equal((await h.action(guest, event, data)).status, 403);
  }
  const start = await h.action(host, 'start_game');
  assert.equal(start.status, 200, start.message);
  const a = (await h.poll(host)).state, b = (await h.poll(guest)).state;
  assert.equal(a.game_started, true);
  assert.equal(a.my_sid, host.sid); assert.equal(b.my_sid, guest.sid);
  assert.ok(a.my_hand.length > 0); assert.ok(b.my_hand.length > 0);
  assert.notDeepEqual(a.my_hand, b.my_hand);
  assert.ok(a.players.every(player => !('hand' in player)));
  assert.ok(!('deck' in a)); assert.ok(!('members' in a));
  assert.equal(a.players.find(p => p.sid === guest.sid).card_count, b.my_hand.length);
  assert.equal((await h.request('/api/rooms', {method: 'POST', body: {room: host.room}})).status, 400);
  const current = a.current_turn_sid === host.sid ? host : guest;
  const waiting = current === host ? guest : host;
  assert.equal((await h.action(waiting, 'play_cards', {cards: ['♠3']})).status, 400);
  const hand = (await h.poll(current)).state.my_hand;
  const played = await h.action(current, 'play_cards', {cards: [hand[0]]});
  assert.equal(played.status, 200, played.message);
  assert.deepEqual((await h.poll(waiting)).state.last_played_cards, [hand[0]]);
  assert.equal((await h.poll(current)).state.my_hand.length, hand.length - 1);
  const passed = await h.action(waiting, 'pass_turn');
  assert.equal(passed.status, 200, passed.message);
  assert.equal(passed.state.current_turn_sid, current.sid);
});

test('retries are deduplicated, concurrent actions survive and restart restores seats', async t => {
  const h = await harness(t);
  const host = await h.create(); await h.join(host, '房主');
  const sameId = crypto.randomUUID();
  const first = await h.action(host, 'add_bot', {}, sameId);
  const duplicate = await h.action(host, 'add_bot', {}, sameId);
  assert.equal(first.status, 200); assert.equal(duplicate.status, 200);
  assert.equal(duplicate.state.revision, first.state.revision);
  assert.equal(duplicate.state.players.length, 2);
  const writes = await Promise.all(Array.from({length: 3}, () => h.action(host, 'add_bot')));
  assert.ok(writes.every(result => result.status === 200));
  const after = (await h.poll(host)).state;
  assert.equal(after.players.length, 5);
  assert.equal(after.revision, first.state.revision + 3);
  // A new worker module instance has no shared heap state with the original instance.
  const restarted = (await import(`../cloud/worker.js?restart=${crypto.randomUUID()}`)).default;
  const restored = await h.request(`/api/rooms/${host.room}`, {token: host.token}, restarted);
  assert.equal(restored.status, 200);
  assert.deepEqual(restored.state, after);
  const persisted = JSON.parse(h.db.sqlite.prepare('SELECT state FROM rooms WHERE id = ?').get(host.room).state);
  assert.ok(!JSON.stringify(persisted).includes(host.token), 'only credential hashes should be stored');
});

test('explicit leave invalidates credentials, transfers host and permits joining again', async t => {
  const h = await harness(t);
  const host = await h.create(), guest = await h.create(host.room);
  await h.join(host, '房主'); await h.join(guest, '朋友');
  assert.equal((await h.action(host, 'start_game')).status, 200);
  const left = await h.action(host, 'leave_room');
  assert.equal(left.status, 200);
  assert.equal(left.state.game_started, false);
  assert.equal((await h.poll(host)).status, 401);
  const remaining = (await h.poll(guest)).state;
  assert.equal(remaining.host_sid, guest.sid);
  assert.equal(remaining.players.length, 1);
  const newcomer = await h.create(host.room);
  const joined = await h.join(newcomer, '重新加入');
  assert.equal(joined.players.length, 2);
  assert.notEqual(newcomer.sid, host.sid);
  assert.equal((await h.action(guest, 'start_game')).status, 200);
});

test('invalid requests and cross-site writes are rejected without mutating the room', async t => {
  const h = await harness(t);
  const host = await h.create(); await h.join(host, '房主');
  const before = (await h.poll(host)).state;
  assert.equal((await h.action(host, 'unknown')).status, 400);
  assert.equal((await h.action(host, 'update_room_settings', {num_decks: 9, preset: 'full'})).status, 400);
  assert.equal((await h.request(`/api/rooms/${host.room}`, {method: 'POST', token: host.token, body: {event: 'add_bot'}})).status, 400);
  assert.equal((await h.request(`/api/rooms/${host.room}`, {method: 'POST', token: host.token, headers: {Origin: 'https://evil.example'}, body: {event: 'add_bot', request_id: 'evil'}})).status, 403);
  assert.equal((await h.request('/api/rooms', {method: 'POST', body: {room: 'wrong'}})).status, 400);
  assert.deepEqual((await h.poll(host)).state, before);
});

test('hints select a legal own-hand move without mutation; only hosts can remove bots', async t => {
  const h=await harness(t);
  const host=await h.create(),guest=await h.create(host.room);
  await h.join(host,'房主');await h.join(guest,'牌友');
  const added=await h.action(host,'add_bot');
  const bot=added.state.players.find(p=>p.is_bot);
  assert.equal((await h.action(guest,'remove_bot',{sid:bot.sid})).status,403);
  assert.equal((await h.action(host,'remove_bot',{sid:guest.sid})).status,400);
  const removed=await h.action(host,'remove_bot',{sid:bot.sid});
  assert.equal(removed.state.players.length,2);
  await h.action(host,'start_game');
  const before=(await h.poll(host)).state;
  const hinted=await h.action(host,'request_hint');
  assert.equal(hinted.status,200);
  assert.ok(hinted.hint.cards.length>0);
  const remaining=[...before.my_hand];
  for(const card of hinted.hint.cards){const i=remaining.indexOf(card);assert.ok(i>=0);remaining.splice(i,1);}
  assert.deepEqual((await h.poll(host)).state,before,'hint must not play or alter state');
  assert.equal((await h.action(guest,'request_hint')).status,400);
  const play=await h.action(host,'play_cards',{cards:hinted.hint.cards});
  assert.equal(play.status,200,play.message);
});

test('named room creation and entry join atomically, while legacy reservations still work', async t => {
  const h = await harness(t);
  const create = await h.request('/api/rooms', {method: 'POST', body: {name: '  房主  '}});
  assert.equal(create.status, 200, create.message);
  const host = {room: create.room, token: create.token, sid: create.state.my_sid};
  assert.equal(create.state.host_sid, host.sid);
  assert.equal(create.state.players.length, 1);
  assert.equal(create.state.players[0].name, '房主');
  const entered = await h.request('/api/rooms', {method: 'POST', body: {room: host.room.toLowerCase(), name: '新牌友'}});
  assert.equal(entered.status, 200, entered.message);
  assert.equal(entered.state.players.length, 2);
  assert.equal(entered.state.players.find(player => player.sid === entered.state.my_sid).name, '新牌友');
  const persisted = JSON.parse(h.db.sqlite.prepare('SELECT state FROM rooms WHERE id = ?').get(host.room).state);
  assert.equal(Object.keys(persisted.members).length, 2);
  assert.equal(Object.keys(persisted.game.players).length, 2);
  assert.equal((await h.action(host, 'start_game')).status, 200, 'no separate join_game action is needed');

  const legacy = await h.create();
  assert.equal((await h.poll(legacy)).state.players.length, 0, 'omitted name preserves old reservation contract');
  assert.equal((await h.join(legacy, '旧客户端')).players.length, 1);
});

test('invalid names never create rooms, consume seats or mutate existing rooms', async t => {
  const h = await harness(t);
  for (const name of ['', '   ', null, false, 12, {}, []]) {
    const response = await h.request('/api/rooms', {method: 'POST', body: {name}});
    assert.equal(response.status, 400, JSON.stringify(name));
    assert.ok(!('token' in response));
  }
  assert.equal(h.db.sqlite.prepare('SELECT COUNT(*) AS count FROM rooms').get().count, 0);
  const host = await h.create(); await h.join(host, '房主');
  const row = () => h.db.sqlite.prepare('SELECT * FROM rooms WHERE id = ?').get(host.room);
  const before = row();
  for (const name of ['', '\n\t ', null, false, 12, {}, []]) {
    const response = await h.request('/api/rooms', {method: 'POST', body: {room: host.room, name}});
    assert.equal(response.status, 400, JSON.stringify(name));
    assert.deepEqual(row(), before);
  }
});

test('bots and pending human reservations share capacity, including concurrent named entry', async t => {
  const h = await harness(t);
  const host = await h.create(); await h.join(host, '房主');
  for (let i = 0; i < 11; i++) assert.equal((await h.action(host, 'add_bot')).status, 200);
  const row = () => h.db.sqlite.prepare('SELECT * FROM rooms WHERE id = ?').get(host.room);
  const full = row();
  for (const body of [{room: host.room}, {room: host.room, name: '挤不进来'}]) {
    const response = await h.request('/api/rooms', {method: 'POST', body});
    assert.equal(response.status, 400);
    assert.ok(!('token' in response));
    assert.deepEqual(row(), full);
  }
  const bot = (await h.poll(host)).state.players.find(player => player.is_bot);
  assert.equal((await h.action(host, 'remove_bot', {sid: bot.sid})).status, 200);
  const reserved = await h.create(host.room);
  const beforeAdd = row();
  assert.equal((await h.action(host, 'add_bot')).status, 400, 'a bot must not take a reserved human seat');
  assert.deepEqual(row(), beforeAdd);
  assert.equal((await h.join(reserved, '保留座位')).players.length, 12, 'a reservation can still become a player at capacity');

  const anotherBot = (await h.poll(host)).state.players.find(player => player.is_bot);
  assert.equal((await h.action(host, 'remove_bot', {sid: anotherBot.sid})).status, 200);
  const entrants = await Promise.all(['先到', '后到'].map(name => h.request('/api/rooms', {method: 'POST', body: {room: host.room, name}})));
  assert.deepEqual(entrants.map(result => result.status).sort(), [200, 400]);
  const stored = JSON.parse(row().state);
  assert.equal(Object.keys(stored.game.players).length, 12);
  assert.equal(Object.keys(stored.members).length, 3, 'only the successful entrant gets a human credential');
});

test('pending reservations alone cannot exceed room capacity', async t => {
  const h = await harness(t);
  const host = await h.create();
  for (let i = 0; i < 11; i++) await h.create(host.room);
  const before = h.db.sqlite.prepare('SELECT * FROM rooms WHERE id = ?').get(host.room);
  assert.equal((await h.request('/api/rooms', {method: 'POST', body: {room: host.room, name: '没有座位'}})).status, 400);
  assert.deepEqual(h.db.sqlite.prepare('SELECT * FROM rooms WHERE id = ?').get(host.room), before);
  assert.equal((await h.join(host, '已有预留')).players.length, 1);
});

test('action payloads, preset prototype names and operation IDs reject bad input without mutations', async t => {
  const h = await harness(t);
  const host = await h.create(); await h.join(host, '房主');
  const row = () => h.db.sqlite.prepare('SELECT * FROM rooms WHERE id = ?').get(host.room);
  const before = row();
  for (const value of [null, [], ['full'], '', 'full', 4, true, false]) {
    for (const event of ['add_bot', 'join_game', 'update_room_settings', 'request_hint']) {
      const result = await h.action(host, event, value);
      assert.equal(result.status, 400, `${event}: ${JSON.stringify(value)}`);
      assert.deepEqual(row(), before);
    }
  }
  for (const preset of ['constructor', '__proto__', 'toString', 'hasOwnProperty', ['full'], {}]) {
    assert.equal((await h.action(host, 'update_room_settings', {num_decks: 1, preset})).status, 400, JSON.stringify(preset));
    assert.deepEqual(row(), before);
  }
  for (const request_id of ['', ' ', '\t\n', 'x'.repeat(101), null, [], 9]) {
    const result = await h.request(`/api/rooms/${host.room}`, {method: 'POST', token: host.token, body: {event: 'add_bot', data: {}, request_id}});
    assert.equal(result.status, 400, JSON.stringify(request_id));
    assert.deepEqual(row(), before);
  }
  const withoutData = await h.request(`/api/rooms/${host.room}`, {method: 'POST', token: host.token, body: {event: 'add_bot', request_id: crypto.randomUUID()}});
  assert.equal(withoutData.status, 200, 'omitted action data still defaults to an empty object');
});

test('unchanged polling checks membership and advances a due bot exactly once',async t=>{
  const h=await harness(t);
  const host=await h.create();
  await h.join(host,'A');await h.action(host,'add_bot');
  const start=await h.action(host,'start_game');
  const move=await h.action(host,'play_cards',{cards:[start.state.my_hand[0]]});
  const rev=move.state.revision, path=`/api/rooms/${host.room}?since=${rev}`;
  assert.notEqual(move.state.current_turn_sid,host.sid);
  assert.equal((await h.request(path,{token:'wrong'})).status,401);
  const db=h.db.sqlite;
  const room=JSON.parse(db.prepare('SELECT state FROM rooms').get().state);
  room.bot_after=0;
  db.prepare('UPDATE rooms SET state=?').run(JSON.stringify(room));
  const responses=await Promise.all([1,2].map(()=>h.request(path,{token:host.token})));
  assert.ok(responses.every(r=>r.state.revision===rev+1 && r.state.current_turn_sid===host.sid));
  const {default:worker}=await import('../cloud/worker.js');
  const poll=await worker.fetch(new Request('https://cards.example/api/rooms/'+host.room+'?since='+(rev+1),
    {headers:{Authorization:'Bearer '+host.token}}),{DB:h.db});
  assert.equal(poll.status,204);
  assert.equal(await poll.text(),'');
});

test('an old operation cannot land on a later turn and a committed retry is harmless',async t=>{
  const h=await harness(t);
  const a=await h.create(), b=await h.create(a.room);
  await h.join(a,'A');await h.join(b,'B');
  const {state}=await h.action(a,'start_game');
  const body={event:'play_cards',data:{cards:[state.my_hand[0]]},request_id:'first',expected_revision:state.revision};
  const send=()=>h.request('/api/rooms/'+a.room,{method:'POST',token:a.token,body});
  assert.equal((await send()).status,200);
  const passed=await h.action(b,'pass_turn');
  assert.equal((await send()).state.revision,passed.state.revision);
  body.request_id='second';body.data.cards=[state.my_hand[1]];
  assert.equal((await send()).status,412);
  assert.equal((await h.poll(a)).state.revision,passed.state.revision);
});

test('packaged Worker plays a complete hinted game against a bot and resets for rematch',async t=>{
  const {default:worker}=await import('../dist/server/index.js');
  const h=await harness(t);
  const entry=await h.request('/api/rooms',{method:'POST',body:{name:'Host'}},worker);
  const path='/api/rooms/'+entry.room;
  const post=(event,data={})=>h.request(path,{method:'POST',token:entry.token,
    body:{event,data,request_id:crypto.randomUUID()}},worker);
  const poll=()=>h.request(path,{token:entry.token},worker);
  const db=h.db.sqlite;
  await post('add_bot');
  let {state}=await post('start_game');
  for(let n=0;n<110 && state.game_started;n++){
    if(state.current_turn_sid===state.my_sid) {
      const {hint}=await post('request_hint');
      const result=await post(hint.cards.length?'play_cards':'pass_turn',{cards:hint.cards});
      assert.equal(result.status,200,result.message);
      state=result.state;
    } else {
      db.exec("UPDATE rooms SET state=json_set(state,'$.bot_after',0)");
      state=(await poll()).state;
    }
  }
  assert.ok(state.winner_name);
  const restart=await post('start_game');
  assert.equal(restart.state.winner_name,null);
  assert.equal(restart.state.my_hand.length,27);
  assert.deepEqual(restart.state.last_played_cards,[]);
  for(const route of ['/static/js/main.js','/static/js/rules.js','/static/js/cloud-transport.js']){
    const response=await worker.fetch(new Request('https://cards.example'+route),{});
    assert.match(response.headers.get('content-type'),/javascript/);
  }
});

for(const [mode,seats] of [['ddz',3],['gd',4]])test(mode+' multi-seat permissions, privacy, bot fill, hints and round transitions',async t=>{
  const h=await harness(t);
  const host=await h.request('/api/rooms',{method:'POST',body:{name:'房主',mode}});
  assert.equal(host.state.room_settings.mode,mode);
  assert.equal((await h.action(host,'start_game')).status,400);
  const guest=await h.request('/api/rooms',{method:'POST',body:{name:'B',room:host.room}});
  assert.equal((await h.action(guest,'fill_bots')).status,403);
  assert.equal((await h.action(guest,'update_room_settings',{mode:'ddz'})).status,403);
  const add=await h.action(host,'fill_bots');
  assert.equal(add.state.players.length,seats);
  assert.equal((await h.action(host,'add_bot')).status,400);
  assert.equal((await h.request('/api/rooms',{method:'POST',body:{name:'overflow',room:host.room}})).status,400);
  for(let round=1;round<=2;round++){
    let {state}=await h.action(host,'start_game');
    assert.equal(state.round.deal,round);
    assert.deepEqual(state.round.bottom,[]);
    assert.equal(state.my_hand.length,mode==='gd'?27:17);
    assert.equal((await h.action(host,'reset_match')).status,403);
    assert.equal((await h.action(host,'update_room_settings',{mode})).status,400);
    const clients=[host,guest];
    const offTurn=clients.find(c=>c.state.my_sid!==state.current_turn_sid);
    assert.equal((await h.action(offTurn,'request_hint')).status,400);
    let steps=0;
    while(state.game_started){
      const human=clients.find(c=>c.state.my_sid===state.current_turn_sid);
      if(human){
        const suggestion=await h.action(human,'request_hint');
        assert.equal(suggestion.state.revision,state.revision);
        const hint=suggestion.hint;
        const event=hint.bid!=null?'bid':hint.cards.length?'play_cards':'pass_turn';
        const response=await h.action(human,event,hint);
        assert.equal(response.status,200,response.message);
        state=response.state;
      }else{
        h.db.sqlite.exec("UPDATE rooms SET state=json_set(state,'$.bot_after',0)");
        state=(await h.poll(host)).state;
      }
      assert.ok(state.players.every(p=>!p.hand));
      assert.ok(++steps<=450);
    }
    assert.ok(state.winner_name);
    if(mode==='gd')assert.equal(state.round.out.length,4);
    else assert.equal(state.round.scores.reduce((a,b)=>a+b),0);
  }
  const reset=await h.action(host,'reset_match');
  assert.ok(!reset.state.round&&!reset.state.winner_name);
  const original=await h.action(host,'update_room_settings',{mode:'pdk',num_decks:1,preset:'classic'});
  assert.equal(original.state.room_settings.mode,'pdk');
  assert.equal((await h.action(host,'start_game')).status,200);
});

test('quick play creates and deals the chosen game in one request and never auto-starts a shared room', async t => {
  const h = await harness(t);
  for (const [mode, count, cards] of [['pdk', 3, 18], ['ddz', 3, 17], ['gd', 4, 27]]) {
    const client = await h.request('/api/rooms', {method:'POST', body:{mode, quick:true, name:'小桥'}});
    assert.equal(client.status, 200, client.message);
    const {state} = client;
    assert.equal(state.game_started, true);
    assert.equal(state.room_settings.mode, mode);
    assert.equal(state.my_hand.length, cards);
    assert.equal(state.players.length, count);
    assert.equal(state.players.filter(p => p.is_bot).length, count - 1);
    assert.ok(state.players.every(p => !('hand' in p)));
    assert.deepEqual((await h.poll(client)).state.my_hand, state.my_hand);
  }
  const {room} = await h.request('/api/rooms', {method:'POST',body:{mode:'gd', name:'房主'}});
  const guest = await h.request('/api/rooms', {method:'POST',body:{room, mode:'ddz', quick:true, name:'来客'}});
  assert.equal(guest.state.room_settings.mode, 'gd');
  assert.equal(guest.state.game_started, false);
  assert.equal(guest.state.players.length, 2);
});

test('the cloud page ships its three-column picker and complete stylesheet atomically', async () => {
  const {default: worker} = await import('../dist/server/index.js');
  const fetchAsset = path => worker.fetch(new Request('https://cards.example' + path), {});
  const page = await (await fetchAsset('/')).text();
  const css = await (await fetchAsset('/static/css/style.css')).text();
  assert.ok(css.length && page.includes('<style>' + css + '</style>'));
  assert.ok(!page.includes('rel="stylesheet"'));
  assert.deepEqual([...page.matchAll(/data-mode="(\w+)"/g)].map(match => match[1]), ['pdk', 'ddz', 'gd']);
  assert.match(page, /#modes\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
  const fan = await fetchAsset('/static/art/fan.svg?v=6');
  assert.equal(fan.status, 200);
  assert.match(fan.headers.get('content-type'), /image\/svg\+xml/);
});
