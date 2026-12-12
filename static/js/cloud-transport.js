/* Room-scoped HTTP transport with the same event interface as Socket.IO. */
(() => {
    window.io = () => {
        const handlers = new Map();
        const fire = (event, data) => (handlers.get(event) || []).forEach(fn => fn(data));
        let room = (new URL(location.href).searchParams.get('room') || '').trim().toUpperCase();
        const key = value => `netpdk:room:${value}`;
        const readToken = value => { try { return sessionStorage.getItem(key(value)); } catch { return null; } };
        const saveToken = (value, valueToken) => { try { sessionStorage.setItem(key(value), valueToken); } catch { /* Storage is optional. */ } };
        let token = room ? readToken(room) : null;
        let revision = null, timer = null, busy = false, stopped = false, failures = 0;
        let performingAction = false, pendingAction = null, lastWinner = null, readyRoom = null;
        let offline = true;
        const status = (message, connected = false) => {
            offline = !connected;
            fire('connection_status', {message, connected, restoring: !connected && !!token && revision === null});
        };
        const roomReady = () => {
            if (readyRoom !== room) { readyRoom = room; fire('room_ready', {room}); }
        };
        const expire = () => {
            try { sessionStorage.removeItem(key(room)); } catch { /* Storage is optional. */ }
            if (pendingAction) fire('action_pending',{pending:false});
            token = null; revision = null; lastWinner = null; readyRoom = null; pendingAction = null;
            status('会话已失效，请重新加入。');
            fire('session_expired', {message:'房间或会话已失效，请重新加入。'});
        };
        const request = async (path, method = 'GET', data, auth = true) => {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 15000);
            try {
                const response = await fetch(path, {
                    method, cache:'no-store', signal:controller.signal,
                    headers:{'Content-Type':'application/json', ...(auth && token ? {Authorization:`Bearer ${token}`} : {})},
                    ...(data === undefined ? {} : {body:JSON.stringify(data)})
                });
                if (method==='GET' && response.status===204) return {};
                let result;
                try { result = await response.json(); }
                catch { result = {}; }
                if (!response.ok || !result || typeof result !== 'object' || (response.ok && !result.state)) {
                    const error = new Error(result?.message || `服务请求失败 (${response.status})`);
                    error.status = response.ok ? 502 : response.status;
                    throw error;
                }
                return result;
            } finally { clearTimeout(timeout); }
        };
        const update = state => {
            if (!state) return;
            failures = 0; status('云端已连接', true); roomReady();
            if (typeof state.revision === 'number' && revision !== null && state.revision <= revision) return;
            revision = state.revision ?? null;
            fire('game_update', state);
            if (state.winner_name && state.winner_name !== lastWinner) fire('game_over', {winner_name:state.winner_name});
            lastWinner = state.winner_name || null;
        };
        const schedule = () => {
            clearTimeout(timer);
            if (!stopped && token) {
                const delay = Math.max(document.hidden ? 10000 : 1000, Math.min(1000 * 2 ** Math.min(failures, 4), 15000));
                timer = setTimeout(poll, delay);
            }
        };
        const poll = async () => {
            if (busy || stopped || !token) { schedule(); return; }
            busy = true;
            try {
                const suffix = revision === null ? '' : `?since=${revision}`;
                const result = await request(`/api/rooms/${encodeURIComponent(room)}${suffix}`);
                if (result.state) update(result.state);
                else if (failures || offline) { failures = 0; status('云端已连接',true); }
            }
            catch (error) {
                failures++; status('连接中断，正在重试…');
                if (error.status === 401 || error.status === 404) expire();
            } finally {
                busy = false;
                if (pendingAction && token) { const next = pendingAction; pendingAction = null; emit(...next); }
                else { pendingAction = null; schedule(); }
            }
        };
        const retryable = error => error.name === 'AbortError' || error instanceof TypeError || [409,502,503,504].includes(error.status);
        const actionRequest = async (event, data, expected) => {
            // Every retry keeps the same operation ID: a lost response must not
            // cause an already committed play, pass, or bot addition to run twice.
            const body = {event, data, request_id:crypto.randomUUID()};
            if (expected !== null) body.expected_revision = expected;
            for (let attempt = 0; ; attempt++) {
                try { return await request(`/api/rooms/${encodeURIComponent(room)}`, 'POST', body); }
                catch (error) {
                    if (attempt >= 2 || !retryable(error)) throw error;
                    status('网络波动，正在确认操作…');
                    await new Promise(resolve => setTimeout(resolve, 400 * 2 ** attempt));
                }
            }
        };
        const leave = () => {
            stopped = true; pendingAction = null;
            try { sessionStorage.removeItem(key(room)); } catch { /* Storage is optional. */ }
            token = null;
            const fresh = new URL(location.href); fresh.searchParams.delete('room');
            location.assign(fresh.href);
        };
        const emit = async (event, data = {}, expected = revision) => {
            if (busy) {
                if (!performingAction && !pendingAction) {
                    pendingAction = [event, data, expected];
                    fire('action_pending', {pending:true});
                }
                return;
            }
            busy = performingAction = true;
            fire('action_pending', {pending:true});
            clearTimeout(timer);
            try {
                if (event === 'join_game' && !token) {
                    status('正在连接房间…');
                    room = (data.room || '').trim().toUpperCase();
                    // Validate and take a seat in one request; no unused seat is
                    // reserved when joining fails. Older servers remain supported.
                    const result = await request('/api/rooms', 'POST', {room:room || undefined, name:data.name,mode:data.mode,quick:data.quick}, false);
                    room = result.room; token = result.token;
                    saveToken(room, token);
                    const invite = new URL(location.href); invite.searchParams.set('room', room);
                    history.replaceState(null, '', invite);
                    roomReady();
                    if (result.state.players.some(player => player.sid === result.state.my_sid)) {
                        update(result.state); return;
                    }
                }
                if (!token) throw new Error('请先加入房间。');
                const result = await actionRequest(event, data, expected);
                if (event === 'leave_room') { leave(); return; }
                update(result.state);
                if (result.hint) fire('hint', result.hint);
            } catch (error) {
                if (event === 'join_game' && !token) {
                    status('等待加入房间');
                    fire('error', {message:retryable(error) ? '房间连接失败，请检查网络后再试。' : error.message});
                } else if (error.status === 401 || error.status === 404) {
                    if (event === 'leave_room') leave();
                    else expire();
                } else {
                    if (retryable(error)) { failures++; status('连接中断，正在重试…'); }
                    else status('操作未完成', !!token);
                    const message = retryable(error) ? '操作结果尚未确认，正在同步最新状态，请稍后再操作。' : error.message;
                    fire('error', {message});
                }
            } finally { busy = performingAction = false; fire('action_pending', {pending:false}); schedule(); }
        };
        const wake = () => {
            if (!token || stopped) return;
            clearTimeout(timer);
            if (!busy) poll();
        };
        window.addEventListener('online', wake);
        window.addEventListener('offline', () => status('网络已断开，恢复后将自动同步。'));
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) wake();
            else if (!busy) schedule();
        });
        setTimeout(() => {
            if (token) { status('正在恢复房间…'); poll(); }
            else status('输入昵称后新建或加入房间');
        }, 0);
        return {on(event, handler) { handlers.set(event, [...(handlers.get(event) || []), handler]); }, emit};
    };
})();
