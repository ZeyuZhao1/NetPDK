import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../static/js/cloud-transport.js',import.meta.url),'utf8');
const state=(revision=1)=>({revision,my_sid:'me',players:[{sid:'me'}]});
const reply=(body,status=200)=>({ok:status>=200&&status<300,status,async json(){return body;}});
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function harness(fetch,{restore=false}={}) {
    const timers=new Map(),events=[],windowEvents=new Map(),documentEvents=new Map();
    let nextTimer=0,nextId=0;
    const storage=new Map(restore?[['netpdk:room:ABCD1234','saved-token']]:[]);
    const location={href:'https://cards.test/'+(restore?'?room=ABCD1234':''),assign(url){this.href=url;}};
    const document={hidden:false,addEventListener(name,fn){documentEvents.set(name,fn);}};
    const window={addEventListener(name,fn){windowEvents.set(name,fn);}};
    const context=vm.createContext({window,document,location,URL,AbortController,TypeError,
        crypto:{randomUUID:()=>`operation-${++nextId}`},fetch,
        sessionStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
        history:{replaceState(_a,_b,url){location.href=String(url);}},
        setTimeout(fn,delay){const id=++nextTimer;timers.set(id,{fn,delay});return id;},
        clearTimeout(id){timers.delete(id);}});
    vm.runInContext(source,context);
    const socket=window.io();
    for(const event of ['connection_status','game_update','action_pending','room_ready','session_expired','error','hint']) socket.on(event,data=>events.push({event,data}));
    return {socket,events,timers,storage,location,document,
        async timer(delay){const entry=[...timers].find(([,value])=>value.delay===delay);assert.ok(entry,`missing timer ${delay}`);timers.delete(entry[0]);await entry[1].fn();await flush();},
        async windowEvent(name){await windowEvents.get(name)?.();await flush();},
        async visibility(hidden){document.hidden=hidden;await documentEvents.get('visibilitychange')?.();await flush();},
        of(event){return events.filter(item=>item.event===event).map(item=>item.data);}};
}

test('named entry takes one request and stores only a room-scoped credential',async()=>{
    const requests=[];
    const h=harness(async(path,options)=>{requests.push({path,body:JSON.parse(options.body)});return reply({room:'ABCD1234',token:'private-token',state:state()});});
    await h.socket.emit('join_game',{name:'Alice'});
    assert.equal(requests.length,1);assert.equal(requests[0].path,'/api/rooms');assert.equal(requests[0].body.name,'Alice');
    assert.equal(h.storage.get('netpdk:room:ABCD1234'),'private-token');
    assert.ok(!h.location.href.includes('private-token'));
    assert.equal(h.of('game_update').length,1);assert.equal(h.of('room_ready').length,1);
});

test('a lost action response retries the same operation ID without a duplicate mutation',async()=>{
    const operations=[];let committed=0;
    const h=harness(async(path,options)=>{
        if(path==='/api/rooms')return reply({room:'ABCD1234',token:'t',state:state()});
        const body=JSON.parse(options.body);operations.push(body);
        if(operations.length===1){committed++;throw new TypeError('response lost after commit');}
        return reply({state:state(2)});
    });
    await h.socket.emit('join_game',{name:'Alice'});h.events.length=0;
    const pending=h.socket.emit('add_bot');await flush();await h.timer(400);await pending;
    assert.equal(operations.length,2);assert.equal(committed,1);
    assert.equal(operations[0].request_id,operations[1].request_id);
    assert.equal(h.of('error').length,0);assert.equal(h.of('game_update').length,1);
    assert.deepEqual(h.of('action_pending').map(x=>x.pending),[true,false]);
});

test('validation errors are not retried and authentication expiry clears a queued action',async()=>{
    let rejectPoll,actionCalls=0;
    const h=harness(async(path,options)=>{
        if(!options.body)return new Promise(resolve=>{rejectPoll=()=>resolve(reply({message:'expired'},401));});
        actionCalls++;return reply({message:'invalid cards'},400);
    },{restore:true});
    await h.timer(0);await h.socket.emit('play_cards',{cards:['♠3']});
    rejectPoll();await flush();
    assert.equal(actionCalls,0);assert.equal(h.of('session_expired').length,1);assert.equal(h.storage.size,0);
    const fresh=harness(async(path,options)=>path==='/api/rooms'?reply({room:'ABCD1234',token:'t',state:state()}):(actionCalls++,reply({message:'invalid cards'},400)));
    await fresh.socket.emit('join_game',{name:'Alice'});await fresh.socket.emit('play_cards',{cards:['♠3']});
    assert.equal(actionCalls,1);assert.equal(fresh.of('error').at(-1).message,'invalid cards');
});

test('background polling slows down and returning or reconnecting synchronizes immediately',async()=>{
    let polls=0;
    const h=harness(async()=>{polls++;return reply({state:state(polls)});},{restore:true});
    await h.timer(0);assert.equal(polls,1);
    await h.visibility(true);assert.ok([...h.timers.values()].some(t=>t.delay===10000));
    await h.visibility(false);assert.equal(polls,2);
    await h.windowEvent('offline');assert.equal(h.of('connection_status').at(-1).connected,false);
    await h.windowEvent('online');assert.equal(polls,3);assert.equal(h.of('connection_status').at(-1).connected,true);
    assert.equal(h.of('room_ready').length,1,'polls must not reset room UI');
});

test('older or identical revisions never repaint a newer state',async()=>{
    const revisions=[3,2,3,4];
    const h=harness(async()=>reply({state:state(revisions.shift())}),{restore:true});
    await h.timer(0);await h.timer(1000);await h.timer(1000);await h.timer(1000);
    assert.deepEqual(h.of('game_update').map(x=>x.revision),[3,4]);
});

test('bounded temporary server retries keep controls pending until the outcome is known',async()=>{
    let calls=0;
    const h=harness(async(path)=>path==='/api/rooms'?reply({room:'ABCD1234',token:'t',state:state()}):(calls++,reply({message:'busy'},503)));
    await h.socket.emit('join_game',{name:'Alice'});h.events.length=0;
    const pending=h.socket.emit('add_bot');await flush();
    assert.equal(h.of('action_pending').at(-1).pending,true);
    await h.timer(400);await h.timer(800);await pending;
    assert.equal(calls,3);assert.equal(h.of('error').length,1);
    assert.equal(h.of('action_pending').at(-1).pending,false);
    assert.ok([...h.timers.values()].some(t=>t.delay===2000));
});

test('a lost leave response still exits cleanly when retry finds the revoked credential',async()=>{
    let calls=0;
    const h=harness(async(path)=>{
        if(path==='/api/rooms')return reply({room:'ABCD1234',token:'t',state:state()});
        if(++calls===1)throw new TypeError('leave committed, response lost');
        return reply({message:'credential revoked'},401);
    });
    await h.socket.emit('join_game',{name:'Alice'});
    const pending=h.socket.emit('leave_room');await flush();await h.timer(400);await pending;
    assert.equal(calls,2);assert.equal(h.storage.size,0);assert.equal(h.location.href,'https://cards.test/');
    assert.equal(h.of('session_expired').length,0);assert.equal(h.of('error').length,0);
});

test('unchanged poll reconnects with no repaint and uses the last revision',async()=>{
    let count=0;
    const h=harness(async path=>{
        if(!count++)return reply({state:state(5)});
        assert.match(path,/\?since=5$/);
        return {status:204,ok:true};
    },{restore:true});
    await h.timer(0);await h.windowEvent('offline');await h.windowEvent('online');
    assert.equal(h.of('game_update').length,1);
    assert.equal(h.of('connection_status').at(-1).connected,true);
});

test('a play queued behind a poll keeps the revision seen at click time',async()=>{
    let resolve,action;
    const h=harness(async(path,options)=>{
        if(options.body){action=JSON.parse(options.body);return reply({message:'stale'},412);}
        return new Promise(done=>{resolve=done;});
    },{restore:true});
    await h.timer(0);resolve(reply({state:state(2)}));await flush();
    const poll=h.timer(1000);await h.socket.emit('play_cards',{cards:['♠3']});
    assert.equal(h.of('action_pending').at(-1).pending,true);
    resolve(reply({state:state(4)}));await poll;await flush();
    assert.equal(action.expected_revision,2);
    assert.equal(h.of('action_pending').at(-1).pending,false);
});

test('a missing invite shows the room error without expiring an unrelated session',async()=>{
    const h=harness(async()=>reply({message:'房间不存在，请检查房间码。'},404));
    await h.socket.emit('join_game',{room:'ABCD1234',name:'Alice'});
    assert.equal(h.of('error').at(-1).message,'房间不存在，请检查房间码。');
    assert.equal(h.of('session_expired').length,0);
    assert.equal(h.of('action_pending').at(-1).pending,false);
});

test('restoring a saved seat disables new joins until a state arrives',async()=>{
    const h=harness(async()=>reply({state:state(1)}),{restore:true});
    await h.timer(0);
    assert.deepEqual(h.of('connection_status').map(item=>item.restoring),[true,false]);
    assert.equal(h.of('game_update').length,1);
});
