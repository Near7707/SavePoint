import test from 'node:test';
import assert from 'node:assert/strict';
import { Vault, INDEX, PREV_INDEX, roomHash, autoName, slotName, quickName, quickId, canon } from '../vault.js';

// In-memory stand-in for the SillyTavern files API. `log` records every write/delete in order.
function fakeServer({ failPut = () => false, offline = false } = {}) {
    const files = new Map(), log = [];
    const io = {
        async put(name, obj) { if (offline) throw new Error('offline'); if (failPut(name)) throw new Error('write failed: ' + name); files.set(name, JSON.parse(JSON.stringify(obj))); log.push(['put', name]); },
        async get(name) { if (offline) throw new Error('offline'); return files.has(name) ? JSON.parse(JSON.stringify(files.get(name))) : null; },
        async del(name) { files.delete(name); log.push(['del', name]); },
        async exists(names) { return Object.fromEntries(names.map(n => [n, files.has(n)])); },
    };
    return { io, files, log };
}
const mem = n => ({ scenes: [{ id: 's1', title: 'S' + n, segs: [] }], entities: [], records: [], next: {} });
let clock = 1000;
const rec = (over = {}) => ({ id: 'id' + (clock), name: 'Slot', auto: false, room: 'roomA', char: 'Ari', created: clock, updated: clock++, stats: { scenes: 1 }, msgCount: 3, pos: null, mem: mem(clock), ...over });
const RH = roomHash('roomA');
const auto = (n, rh = RH) => rec({ id: 'auto_' + rh, auto: true, roomHash: rh, name: 'auto ' + n });

test('a manual slot is a file plus an index entry; the cache gets the list without memory', async () => {
    const s = fakeServer();
    let cache = null;
    const v = new Vault(s.io, { onChange: list => { cache = list; } });
    await v.init([]);
    const r = rec({ id: 'abc' });
    await v.put(r);
    assert.deepEqual(s.log.map(x => x[1]), [slotName('abc'), INDEX]);   // file first, then index
    assert.equal(s.files.get(slotName('abc')).saves[0].mem.scenes[0].title, r.mem.scenes[0].title);
    assert.equal(cache.length, 1);
    assert.equal(cache[0].mem, undefined);
    assert.equal(cache[0].file, slotName('abc'));
    assert.equal((await v.read(cache[0])).name, 'Slot');
});

test('autosaves keep 3 per room; new file -> index -> delete oldest, never overwriting a listed file', async () => {
    const s = fakeServer();
    const v = new Vault(s.io);
    await v.init([]);
    for (let i = 1; i <= 3; i++) await v.put(auto(i));
    assert.deepEqual(v.entries.map(e => e.name), ['auto 3', 'auto 2', 'auto 1']);
    const listedBefore = new Set(v.entries.map(e => e.file));
    s.log.length = 0;
    await v.put(auto(4));
    const [first, second, third, fourth] = s.log;
    assert.equal(first[0], 'put');
    assert.ok(!listedBefore.has(first[1]), 'new autosave goes to a name not currently listed');
    assert.deepEqual([second[1], third[1]], [PREV_INDEX, INDEX]);
    assert.deepEqual(fourth, ['del', autoName(RH, 0)]);   // the oldest, after the index
    assert.deepEqual(v.entries.map(e => e.name), ['auto 4', 'auto 3', 'auto 2']);
    assert.equal(new Set(v.entries.map(e => e.file)).size, 3);
    // the previous index still lists the old three
    assert.deepEqual(s.files.get(PREV_INDEX).saves.map(e => e.name), ['auto 3', 'auto 2', 'auto 1']);
});

test('a failed content write changes nothing; a failed index write deletes nothing', async () => {
    let failing = null;
    const s = fakeServer({ failPut: n => n === failing });
    const v = new Vault(s.io);
    await v.init([]);
    for (let i = 1; i <= 3; i++) await v.put(auto(i));
    const before = JSON.stringify(v.entries);
    failing = autoName(RH, 3);
    await assert.rejects(v.put(auto(9)));
    assert.equal(JSON.stringify(v.entries), before);
    failing = INDEX;
    s.log.length = 0;
    await assert.rejects(v.put(auto(10)));
    assert.equal(JSON.stringify(v.entries), before);
    assert.ok(!s.log.some(x => x[0] === 'del'), 'no file deleted when the index was not written');
    assert.ok(v.error);
});

test('only the newest rooms keep autosaves', async () => {
    const s = fakeServer();
    const v = new Vault(s.io);
    await v.init([]);
    for (const r of ['r1', 'r2', 'r3']) await v.put(auto(1, roomHash(r)), { keepRooms: 2 });
    assert.deepEqual([...new Set(v.entries.map(e => e.roomHash))], [roomHash('r3'), roomHash('r2')]);
    assert.ok(!s.files.has(autoName(roomHash('r1'), 0)));
});

test('settings loss: a fresh session reads the server index (no recovery step needed)', async () => {
    const s = fakeServer();
    const v1 = new Vault(s.io);
    await v1.init([]);
    await v1.put(rec({ id: 'keep', name: 'Route A' }));
    let cache = null;
    const v2 = new Vault(s.io, { onChange: l => { cache = l; } });
    await v2.init([]);                       // empty settings
    assert.deepEqual(cache.map(e => e.name), ['Route A']);
    assert.equal((await v2.read(cache[0])).name, 'Route A');
});

test('index lost but settings cache intact: index is rebuilt from the cache for files that exist', async () => {
    const s = fakeServer();
    const v1 = new Vault(s.io);
    await v1.init([]);
    await v1.put(rec({ id: 'a', name: 'A' }));
    await v1.put(rec({ id: 'b', name: 'B' }));
    const cache = JSON.parse(JSON.stringify(v1.entries));
    s.files.delete(INDEX); s.files.delete(PREV_INDEX); s.files.delete(slotName('b'));
    const v2 = new Vault(s.io);
    await v2.init(cache);
    assert.deepEqual(v2.entries.map(e => e.name), ['A']);
    assert.ok(s.files.has(INDEX));
});

test('index lost, previous index present: the previous one is not overwritten and find() reports it', async () => {
    const s = fakeServer();
    const v1 = new Vault(s.io);
    await v1.init([]);
    await v1.put(rec({ id: 'a', name: 'A' }));
    await v1.put(rec({ id: 'b', name: 'B' }));
    s.files.delete(INDEX);
    const prevBefore = JSON.stringify(s.files.get(PREV_INDEX));
    const v2 = new Vault(s.io);
    await v2.init([]);
    assert.equal(v2.notice, 'index-missing');
    await v2.put(rec({ id: 'c', name: 'C' }));
    assert.equal(JSON.stringify(s.files.get(PREV_INDEX)), prevBefore, 'prev kept when this session had no index');
    const found = await v2.find(null);
    assert.deepEqual(found.filter(f => f.source === 'prev').map(f => f.name).sort(), ['A']);
    assert.ok(found.find(f => f.name === 'C').listed);
    const a = found.find(f => f.name === 'A');
    assert.equal(a.exists, true);
    assert.equal(a.listed, false);
    await v2.restore(a);
    assert.deepEqual(v2.entries.map(e => e.name).sort(), ['A', 'C']);
});

test('both index files lost: this room\'s autosaves are found by name; manual slots are not', async () => {
    const s = fakeServer();
    const v1 = new Vault(s.io);
    await v1.init([]);
    await v1.put(rec({ id: 'm', name: 'Manual' }));
    for (let i = 1; i <= 3; i++) await v1.put(auto(i));
    s.files.delete(INDEX); s.files.delete(PREV_INDEX);
    const v2 = new Vault(s.io);
    await v2.init([]);
    assert.equal(v2.entries.length, 0);
    const found = await v2.find(RH);
    assert.deepEqual(found.map(f => [f.name, f.source]), [['auto 3', 'room'], ['auto 2', 'room'], ['auto 1', 'room']]);
    assert.ok(!found.some(f => f.name === 'Manual'));
    assert.equal(v2.entries.length, 0, 'finding changes nothing');
    await v2.restore(found[0]);
    assert.deepEqual(v2.entries.map(e => e.name), ['auto 3']);
    assert.equal(v2.entries[0].auto, true);
});

test('server unreachable: init reports offline and put rejects', async () => {
    const s = fakeServer({ offline: true });
    const v = new Vault(s.io);
    await v.init([]);
    assert.equal(v.online, false);
    await assert.rejects(v.put(rec()));
});

test('delete: index first, then the file', async () => {
    const s = fakeServer();
    const v = new Vault(s.io);
    await v.init([]);
    await v.put(rec({ id: 'x' }));
    s.log.length = 0;
    await v.remove('x');
    assert.deepEqual(s.log.map(x => x[1]), [PREV_INDEX, INDEX, slotName('x')]);
    assert.equal(v.entries.length, 0);
});

test('renaming an autosave keeps a manual copy and leaves the rotation alone', async () => {
    const s = fakeServer();
    const v = new Vault(s.io);
    await v.init([]);
    await v.put(auto(1));
    const a = v.entries[0];
    await v.rename(a.id, 'Before the storm', 'kept1');
    assert.deepEqual(v.entries.map(e => [e.name, !!e.auto]).sort(), [['Before the storm', false], ['auto 1', true]]);
});

const quick = (n, rh = RH) => rec({ id: quickId(rh), quick: true, auto: false, roomHash: rh, name: 'quick ' + n, lastReply: { index: 9, text: 'long reply '.repeat(50), recorded: true } });

test('QUICK: one per room on two alternating files; new file -> index -> delete the old one', async () => {
    const s = fakeServer();
    const v = new Vault(s.io);
    await v.init([]);
    await v.put(quick(1));
    assert.deepEqual(v.entries.map(e => [e.name, e.file]), [['quick 1', quickName(RH, 0)]]);
    s.log.length = 0;
    await v.put(quick(2));
    assert.deepEqual(s.log.map(x => x.join(' ')), [`put ${quickName(RH, 1)}`, `put ${PREV_INDEX}`, `put ${INDEX}`, `del ${quickName(RH, 0)}`]);
    assert.deepEqual(v.entries.map(e => e.name), ['quick 2']);
    await v.put(quick(3));
    assert.deepEqual(v.entries.map(e => e.file), [quickName(RH, 0)]);
    assert.equal(v.entries[0].lastReply, undefined, 'the carried reply stays out of the index');
    assert.equal((await v.read(v.entries[0])).lastReply.recorded, true);
});

test('QUICK: a failed write keeps the previous QUICK listed and its file in place', async () => {
    let failing = null;
    const s = fakeServer({ failPut: n => n === failing });
    const v = new Vault(s.io);
    await v.init([]);
    await v.put(quick(1));
    failing = quickName(RH, 1);
    await assert.rejects(v.put(quick(2)));
    assert.deepEqual(v.entries.map(e => e.name), ['quick 1']);
    assert.ok(s.files.has(quickName(RH, 0)));
    failing = INDEX;
    await assert.rejects(v.put(quick(3)));
    assert.deepEqual(v.entries.map(e => e.name), ['quick 1']);
    assert.ok(s.files.has(quickName(RH, 0)), 'old QUICK file not deleted when the index was not written');
});

test('QUICK is separate from autosaves: not counted in the 3, not pruned with old rooms', async () => {
    const s = fakeServer();
    const v = new Vault(s.io);
    await v.init([]);
    await v.put(quick(1, roomHash('r1')));
    for (const r of ['r1', 'r2', 'r3']) for (let i = 1; i <= 4; i++) await v.put(auto(i, roomHash(r)), { keepRooms: 2 });
    assert.equal(v.entries.filter(e => e.auto && e.roomHash === roomHash('r2')).length, 3);
    assert.ok(!v.entries.some(e => e.auto && e.roomHash === roomHash('r1')), 'old room autosaves pruned');
    assert.ok(v.entries.some(e => e.quick && e.roomHash === roomHash('r1')), 'its QUICK stays');
});

test('QUICK: a copy becomes a manual slot and the QUICK stays; find() locates QUICK files by room', async () => {
    const s = fakeServer();
    const v = new Vault(s.io);
    await v.init([]);
    await v.put(quick(1));
    await v.rename(quickId(RH), 'Kept', 'copy1');
    assert.deepEqual(v.entries.map(e => [e.name, !!e.quick, !!e.auto]).sort(), [['Kept', false, false], ['quick 1', true, false]]);
    s.files.delete(INDEX); s.files.delete(PREV_INDEX);
    const found = await new Vault(s.io).find(RH);
    assert.ok(found.some(e => e.quick && e.file === quickName(RH, 0)));
});

// ── v0.7.6-a1: moving a save kept in settings to the server never replaces what is there ──
const listed = v => v.entries.map(e => [e.id, e.updated]);
const sameDisk = s => JSON.stringify([...s.files.entries()]);
test('(a1) migrate reads the list again: a newer QUICK written by another device is not replaced', async () => {
    const s = fakeServer();
    const A = new Vault(s.io), B = new Vault(s.io);
    await A.init([]); await A.put(rec({ id: quickId(RH), quick: true, roomHash: RH, updated: 100 }));
    await B.init([]);                                         // B's list: QUICK@100
    const newer = rec({ id: quickId(RH), quick: true, roomHash: RH, updated: 300 });
    await A.put(newer);                                       // another device writes QUICK@300
    const old = rec({ id: quickId(RH), quick: true, roomHash: RH, updated: 200 });
    const res = await B.migrate(old);
    assert.equal(res.how, 'kept');
    const q = B.entries.filter(e => e.quick && e.roomHash === RH);
    assert.equal(q.length, 1); assert.equal(q[0].updated, 300);
    assert.equal(canon((await B.read(q[0]))), canon(newer));
    const k = B.entries.find(e => e.id.startsWith('kept_'));
    assert.ok(k && !k.auto && !k.quick && !k.roomHash && k.name.endsWith('(설정에서 옮김)') && k.updated === 200);
    assert.equal(canon({ ...(await B.read(k)), id: 0, name: 0, auto: 0, quick: 0 }), canon({ ...old, id: 0, name: 0, auto: 0, quick: 0, roomHash: undefined }));
});
test('(a1) the same save already on the server: nothing is written', async () => {
    const s = fakeServer();
    const v = new Vault(s.io); await v.init([]);
    const q = rec({ id: quickId(RH), quick: true, roomHash: RH });
    await v.put(q);
    const before = sameDisk(s), n = s.log.length;
    const res = await v.migrate(structuredClone(q));
    assert.equal(res.how, 'same'); assert.equal(s.log.length, n); assert.equal(sameDisk(s), before);
    const slot = rec({ id: 'slotX' }); await v.put(slot);
    assert.equal((await v.migrate(structuredClone(slot))).how, 'same');
});
test('(a1) same id and time but different content is not "the same": kept apart', async () => {
    const s = fakeServer();
    const v = new Vault(s.io); await v.init([]);
    const a = rec({ id: 'slotY', updated: 500 }); await v.put(a);
    const b = { ...structuredClone(a), mem: mem(999) };
    assert.equal((await v.migrate(b)).how, 'kept');
    assert.equal(canon(await v.read(v.entries.find(e => e.id === 'slotY'))), canon(a));
});
test('(a1) an AUTO from settings never pushes out newer autosaves and never drops out of the list', async () => {
    const s = fakeServer();
    const v = new Vault(s.io); await v.init([]);
    for (const t of [100, 200, 300]) await v.put(rec({ id: 'auto_' + t, auto: true, roomHash: RH, updated: t }));
    const autos = () => v.entries.filter(e => e.auto).map(e => e.updated).sort();
    const res = await v.migrate(rec({ id: 'auto_50', auto: true, roomHash: RH, updated: 50 }));
    assert.equal(res.how, 'kept'); assert.deepEqual(autos(), [100, 200, 300]);
    // keepRooms 1 and a newer room: put() would have dropped it from the list at once
    const RB = roomHash('roomB');
    await v.put(rec({ id: 'auto_b', auto: true, roomHash: RB, room: 'roomB', updated: 900 }), { keepRooms: 1 });
    const r2 = await v.migrate(rec({ id: 'auto_40', auto: true, roomHash: RH, updated: 40 }), { keepRooms: 1 });
    assert.equal(r2.how, 'kept'); assert.ok(v.entries.some(e => e.id === r2.meta.id));
});
test('(a1) moving the same copy twice makes one kept slot', async () => {
    const s = fakeServer();
    const v = new Vault(s.io); await v.init([]);
    await v.put(rec({ id: quickId(RH), quick: true, roomHash: RH, updated: 300 }));
    const old = rec({ id: quickId(RH), quick: true, roomHash: RH, updated: 200 });
    assert.equal((await v.migrate(structuredClone(old))).how, 'kept');
    const n = v.entries.length, writes = s.log.length;
    const again = await v.migrate(structuredClone(old));
    assert.equal(again.how, 'same'); assert.equal(v.entries.length, n); assert.equal(s.log.length, writes);
    assert.equal(v.entries.filter(e => e.id.startsWith('kept_')).length, 1);
});
test('(a1) an empty place takes the save as before (FILE by id, QUICK by room)', async () => {
    const s = fakeServer();
    const v = new Vault(s.io); await v.init([]);
    assert.equal((await v.migrate(rec({ id: 'slotZ' }))).how, 'put');
    assert.equal((await v.migrate(rec({ id: quickId(RH), quick: true, roomHash: RH }))).how, 'put');
    assert.deepEqual(v.entries.map(e => e.id).sort(), [quickId(RH), 'slotZ'].sort());
    assert.ok(v.entries.find(e => e.id === quickId(RH)).quick);
});
test('(a1) a copy that changed (still() false) is not written, at the start or right before the write', async () => {
    const s = fakeServer();
    const v = new Vault(s.io); await v.init([]);
    const before = sameDisk(s);
    assert.equal((await v.migrate(rec({ id: 'slotS' }), { still: () => false })).how, 'skip');
    let calls = 0;
    assert.equal((await v.migrate(rec({ id: 'slotS' }), { still: () => ++calls < 2 })).how, 'skip');
    assert.equal(sameDisk(s), before);
});
test('(a1) a file that cannot be read, or a list gone mid-session: throws, nothing written', async () => {
    const s = fakeServer();
    const v = new Vault(s.io); await v.init([]);
    await v.put(rec({ id: quickId(RH), quick: true, roomHash: RH }));
    const get = s.io.get;
    s.io.get = async n => { if (n.startsWith('savepoint-quick')) throw new Error('read failed'); return get(n); };
    const before = sameDisk(s);
    await assert.rejects(v.migrate(rec({ id: quickId(RH), quick: true, roomHash: RH })));
    s.io.get = get;
    s.files.delete(INDEX);
    await assert.rejects(v.migrate(rec({ id: 'slotQ' })));
    assert.equal(s.files.has(INDEX), false);
    assert.equal(JSON.stringify([...s.files.entries()].filter(([k]) => k !== INDEX)), JSON.stringify(JSON.parse(before).filter(([k]) => k !== INDEX)));
});
test('(a2) a kept slot the user renamed: the same copy coming back is recognised, nothing more is written', async () => {
    const s = fakeServer();
    const v = new Vault(s.io); await v.init([]);
    await v.put(rec({ id: quickId(RH), quick: true, roomHash: RH, updated: 300 }));
    const old = rec({ id: quickId(RH), quick: true, roomHash: RH, updated: 200 });
    const first = await v.migrate(structuredClone(old));
    assert.equal(first.how, 'kept');
    await v.rename(first.meta.id, 'Renamed by the user');
    const n = v.entries.length, writes = s.log.length;
    const again = await v.migrate(structuredClone(old));
    assert.equal(again.how, 'same'); assert.equal(v.entries.length, n); assert.equal(s.log.length, writes);
    assert.equal(v.entries.find(e => e.id === first.meta.id).name, 'Renamed by the user');
    // anything else different in that place still stops the move
    const e = v.entries.find(x => x.id === first.meta.id);
    const body = JSON.parse(JSON.stringify(s.files.get(e.file)));
    body.saves[0].mem = mem(777);
    s.files.set(e.file, body);
    await assert.rejects(v.migrate(structuredClone(old)));
});
// v0.7.6-a3: a page whose start could not read the server tries again (reads only, never writes).
const downable = s => { let down = true; const get = s.io.get; s.io.get = async n => { if (down) throw new Error('offline'); return get(n); }; return { up: () => { down = false; }, down: () => { down = true; } }; };
test('(a3) reconnect: still down -> offline; back with a list -> online with that list, nothing written', async () => {
    const s = fakeServer();
    const w = new Vault(s.io); await w.init([]); await w.put(rec({ id: 'there' }));
    const net = downable(s);
    let cache = null;
    const v = new Vault(s.io, { onChange: list => { cache = list; } });
    await v.init([]);
    assert.equal(v.online, false);
    const writes = s.log.length;
    assert.equal(await v.reconnect([]), false); assert.equal(v.online, false); assert.match(v.error, /offline/);
    net.up();
    assert.equal(await v.reconnect([]), true);
    assert.equal(v.online, true); assert.equal(v.hadIndex, true); assert.equal(v.error, null);
    assert.deepEqual(v.entries.map(e => e.id), ['there']); assert.deepEqual(cache.map(e => e.id), ['there']);
    assert.equal(s.log.length, writes);
    // already online: true without reading
    const get = s.io.get; let reads = 0; s.io.get = async n => { reads++; return get(n); };
    assert.equal(await v.reconnect([]), true); assert.equal(reads, 0);
});
test('(a3) reconnect: no list and an empty cache is a fresh server (online, empty); no list but a cache naming saves stays offline', async () => {
    const s = fakeServer(); const net = downable(s);
    const v = new Vault(s.io); await v.init([]); net.up();
    assert.equal(await v.reconnect([]), true); assert.deepEqual(v.entries, []); assert.equal(s.log.length, 0);
    const s2 = fakeServer(); const net2 = downable(s2);
    const v2 = new Vault(s2.io); await v2.init([]); net2.up();
    const cache = [{ id: 'gone', file: slotName('gone'), updated: 1 }];
    assert.equal(await v2.reconnect(cache), false); assert.equal(v2.online, false); assert.match(v2.error, /목록 파일/);
    assert.equal(s2.log.length, 0);
    // a page that had a list before does not take a missing one as a fresh server
    const s3 = fakeServer(); const v3 = new Vault(s3.io); await v3.init([]); await v3.put(rec({ id: 'k' }));
    v3.online = false; s3.files.delete(INDEX); const n3 = s3.log.length;
    assert.equal(await v3.reconnect([]), false); assert.equal(s3.log.length, n3);
});
test('(a3) after a reconnect, a save writes over the list read then (with the previous list kept), not an empty one', async () => {
    const s = fakeServer();
    const w = new Vault(s.io); await w.init([]); await w.put(rec({ id: 'old1' }));
    const net = downable(s);
    const v = new Vault(s.io); await v.init([]); net.up();
    await v.reconnect([]);
    await v.put(rec({ id: 'new1' }));
    assert.deepEqual(s.files.get(INDEX).saves.map(e => e.id).sort(), ['new1', 'old1']);
    assert.deepEqual(s.files.get(PREV_INDEX).saves.map(e => e.id), ['old1']);
});
