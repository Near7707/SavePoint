// SavePoint vault: save slots and autosaves stored as files in the SillyTavern server's
// user files folder (data/<user>/user/files/), independent of settings.json.
//
// Rules
// - savepoint-index.json is the one authoritative list. The copy in settings is only a cache
//   that is overwritten from it; the two are never updated separately.
// - Every change: write the new content file -> write the index -> delete files no longer
//   listed. Before an index is overwritten, the previous one is kept as savepoint-index.prev.json.
// - Autosaves use fixed names per room (savepoint-auto-<room>-0..3.json), so a room's autosaves
//   can be found by opening that room even if both index files are lost. Four names rotate
//   while three are kept, so a new autosave never overwrites one that is still listed.
// - v0.6.31: a QUICK slot (one per room, written only by a manual quicksave or scene clear) uses
//   savepoint-quick-<room>-0..1.json. The new file and the index are written before the old file is
//   deleted, so a failed write never loses the previous QUICK. QUICK slots are not pruned with
//   autosaves; they stay until deleted by hand.
// - The server has no "list folder" API. Manual slots can only be found through an index file;
//   without one they must be imported by hand from the server folder.

export const INDEX = 'savepoint-index.json';
export const PREV_INDEX = 'savepoint-index.prev.json';
export const AUTO_KEEP = 3;
const AUTO_NAMES = 4;

const clone = v => structuredClone(v);
const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);

function hash(text) {
    let a = 2166136261, b = 5381;
    for (let i = 0; i < text.length; i++) {
        const n = text.charCodeAt(i);
        a = Math.imul(a ^ n, 16777619);
        b = Math.imul(b, 33) ^ n;
    }
    return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}
export const roomHash = roomKey => hash(String(roomKey || ''));
export const autoName = (rh, k) => `savepoint-auto-${rh}-${k}.json`;
export const quickName = (rh, k) => `savepoint-quick-${rh}-${k}.json`;
export const quickId = rh => `quick_${rh}`;
export const slotName = id => `savepoint-slot-${String(id).replace(/[^a-zA-Z0-9_-]/g, '')}.json`;
const fileOk = name => /^[a-zA-Z0-9_\-.]+$/.test(name) && !name.startsWith('.');

// What the index and the settings cache keep about a slot: everything but the memory itself.
export function metaOf(record, file, k) {
    // The carried last reply stays in the save file only, so the index stays small.
    const { mem: _m, local: _l, lastReply: _r, ...rest } = record;
    const meta = { ...clone(rest), file };
    if (Number.isInteger(k)) meta.k = k;
    return meta;
}
export const fileBody = record => ({ format: 'savepoint', version: record.version || '', saves: [record] });
const indexBody = saves => ({ format: 'savepoint-index', updated: Date.now(), saves });
const validIndex = d => plain(d) && d.format === 'savepoint-index' && Array.isArray(d.saves) &&
    d.saves.every(e => plain(e) && typeof e.id === 'string' && typeof e.file === 'string' && fileOk(e.file));
// v0.7.6-a1: a save's content as one string (keys sorted), to tell "the same save" from "a different save in the same place".
export function canon(v) {
    if (Array.isArray(v)) return '[' + v.map(x => (x === undefined ? 'null' : canon(x))).join(',') + ']';
    if (plain(v)) return '{' + Object.keys(v).filter(k => v[k] !== undefined && k !== 'local').sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
    return JSON.stringify(v) ?? 'null';
}
// A save kept from settings that could not take its place on the server becomes a FILE slot. Its id comes from
// the save itself, so the same copy coming back (e.g. from another device's older settings) finds the same slot.
export function keptCopy(record) {
    const id = `kept_${hash(canon(record))}`;
    const copy = { ...clone(record), id, name: `${record.name || '세이브'} (설정에서 옮김)`, auto: false, quick: false };
    delete copy.roomHash; delete copy.memMark; delete copy.local;
    return copy;
}
const recordFrom = d => (plain(d) && d.format === 'savepoint' && Array.isArray(d.saves) && plain(d.saves[0]) && plain(d.saves[0].mem) ? d.saves[0] : null);

export class Vault {
    // io: { put(name, obj), get(name) -> obj | null (missing), del(name), exists(names) -> {name: bool} }
    constructor(io, { onChange = () => {} } = {}) {
        this.io = io;
        this.onChange = onChange;
        this.entries = [];
        this.ready = false;       // init finished
        this.online = false;      // server storage works
        this.hadIndex = false;    // an index was read or written in this session
        this.notice = null;       // e.g. 'index-missing'
        this.error = null;
        this.lastBackup = null;
        this.queue = Promise.resolve();
    }
    // All vault operations run one at a time.
    run(fn) {
        const p = this.queue.then(fn);
        this.queue = p.catch(() => {});
        return p;
    }
    fail(e) { this.error = String(e?.message || e); throw e; }

    async writeIndex(next) {
        // Keep the previous list; but never overwrite an existing backup list with nothing
        // when this session never had an index to begin with.
        if (this.hadIndex) await this.io.put(PREV_INDEX, indexBody(this.entries));
        await this.io.put(INDEX, indexBody(next));
        this.entries = next; this.hadIndex = true; this.error = null; this.lastBackup = Date.now();
        this.onChange(clone(next));
    }

    // cache: entries from settings (meta only). Returns nothing; sets online/notice.
    async init(cache = []) {
        return this.run(async () => {
            let idx;
            try { idx = await this.io.get(INDEX); } catch (e) { this.online = false; this.ready = true; this.error = String(e?.message || e); return; }
            this.online = true;
            if (validIndex(idx)) {
                this.entries = idx.saves; this.hadIndex = true;
                this.onChange(clone(this.entries));
            } else {
                // No index. A cache from settings can rebuild it if its files still exist.
                const prev = await this.io.get(PREV_INDEX).catch(() => null);
                if (validIndex(prev)) this.notice = 'index-missing';
                const known = (cache || []).filter(e => plain(e) && typeof e.file === 'string' && fileOk(e.file));
                if (known.length) {
                    const there = await this.io.exists(known.map(e => e.file));
                    const alive = known.filter(e => there[e.file]);
                    if (alive.length) await this.writeIndex(alive);
                }
            }
            this.ready = true;
        });
    }

    // v0.7.6-a3: try the server again on a page whose start could not read it (a save asks; see index.js vaultUsable).
    // It reads the list only and never writes: rebuilding a missing list from the settings cache stays a start-time
    // step (init), as a page that is already running does not rebuild a list.
    // - the list is there -> online with it.
    // - no list (or not a list) and nothing in the cache: a server never used here -> online with an empty list, as at the start.
    // - no list but the cache names saves, or this page had a list before -> stays offline (a reload checks again).
    async reconnect(cache = []) {
        return this.run(async () => {
            if (this.online) return true;
            let idx;
            try { idx = await this.io.get(INDEX); } catch (e) { this.error = String(e?.message || e); return false; }
            if (validIndex(idx)) { this.entries = idx.saves; this.hadIndex = true; }
            else if (this.hadIndex || (cache || []).some(e => plain(e) && typeof e.file === 'string' && fileOk(e.file))) {
                this.error = '서버의 세이브 목록 파일을 찾지 못했어요. 새로고침하면 다시 확인해요';
                return false;
            } else this.entries = [];
            this.online = true; this.error = null;
            this.onChange(clone(this.entries));
            return true;
        });
    }

    // Store a full record (with mem). Autosaves rotate per room; manual slots overwrite their file.
    async put(record, opts = {}) {
        return this.run(() => this.putNow(record, opts));
    }
    // The body of put; only call it from inside run().
    async putNow(record, { keepRooms = 30 } = {}) {
        {
            try {
                const others = this.entries.filter(e => e.id !== record.id && !(record.auto && e.auto && e.roomHash === record.roomHash)
                    && !(record.quick && e.quick && e.roomHash === record.roomHash));
                let file, k, removed = [], next;
                if (record.quick) {
                    const olds = this.entries.filter(e => e.quick && e.roomHash === record.roomHash);
                    const taken = new Set(olds.map(e => e.k));
                    k = [0, 1].find(n => !taken.has(n)) ?? [...olds].sort((a, b) => a.updated - b.updated)[0].k;
                    file = quickName(record.roomHash, k);
                    removed = olds;
                    next = [metaOf(record, file, k), ...others];
                } else if (record.auto) {
                    const autos = this.entries.filter(e => e.auto && e.roomHash === record.roomHash).sort((a, b) => b.updated - a.updated);
                    const taken = new Set(autos.map(e => e.k));
                    k = [...Array(AUTO_NAMES).keys()].find(n => !taken.has(n)) ?? autos[autos.length - 1].k;
                    file = autoName(record.roomHash, k);
                    const kept = autos.filter(e => e.k !== k).slice(0, AUTO_KEEP - 1);
                    removed = autos.filter(e => !kept.includes(e));
                    next = [metaOf(record, file, k), ...kept, ...others];
                    // Only the newest `keepRooms` rooms keep autosaves.
                    const rooms = [...new Set(next.filter(e => e.auto).sort((a, b) => b.updated - a.updated).map(e => e.roomHash))];
                    const drop = new Set(rooms.slice(keepRooms));
                    removed.push(...next.filter(e => e.auto && drop.has(e.roomHash)));
                    next = next.filter(e => !(e.auto && drop.has(e.roomHash)));
                } else {
                    file = slotName(record.id);
                    const i = this.entries.findIndex(e => e.id === record.id);
                    next = i >= 0 ? this.entries.map(e => (e.id === record.id ? metaOf(record, file) : e)) : [metaOf(record, file), ...others];
                }
                await this.io.put(file, fileBody(record));
                await this.writeIndex(next);
                for (const e of removed) if (e.file !== file && !next.some(x => x.file === e.file)) await this.io.del(e.file).catch(() => {});
                return metaOf(record, file, k);
            } catch (e) { this.fail(e); }
        }
    }

    // v0.7.6-a1: move a save kept in settings (after a failed server write) to the server without replacing
    // anything that is already there. In the queue:
    // - read the index again (another device may have written since this page read it). A page that had an
    //   index and now finds none stops (the copy stays in settings): it does not rebuild the list.
    // - its place is empty (same id for a FILE slot, the room's QUICK for a QUICK) -> stored there as usual.
    //   An AUTO is never put back as an AUTO (it would push out newer autosaves, or drop out of the list
    //   itself): it is kept as a FILE slot.
    // - that place holds the same save (same content) -> 'same': nothing written, the caller drops its copy.
    // - that place holds a different save -> neither is replaced: the copy is kept as a FILE slot (keptCopy).
    // - a file there cannot be read -> throws; the caller keeps the copy and stops.
    // `still()` is asked at the start and right before writing: false means the settings copy changed (renamed,
    // replaced by a newer save) and nothing is written ('skip'). Device clocks are never compared.
    async migrate(record, { keepRooms = 30, still = () => true } = {}) {
        return this.run(async () => {
            if (!still()) return { how: 'skip' };
            const rec = clone(record);
            const body = canon(rec);
            let idx;
            try { idx = await this.io.get(INDEX); } catch (e) { this.fail(e); }
            if (validIndex(idx)) { this.entries = idx.saves; this.hadIndex = true; this.onChange(clone(this.entries)); }
            else if (idx || this.hadIndex) this.fail(new Error('서버의 세이브 목록 파일이 없거나 읽을 수 없어요'));
            const holds = async e => {
                let d;
                try { d = await this.io.get(e.file); } catch (err) { this.fail(err); }
                const r = recordFrom(d);
                return !!r && canon(r) === body;
            };
            const holdsKept = async (copy) => {
                const e = this.entries.find(x => x.id === copy.id);
                if (!e) return false;
                let d;
                try { d = await this.io.get(e.file); } catch (err) { this.fail(err); }
                const r = recordFrom(d);
                // v0.7.6-a2: the user may have renamed the kept slot; its name alone does not make it another save.
                const unnamed = x => canon({ ...x, name: undefined });
                if (r && unnamed(r) === unnamed(copy)) return true;
                this.fail(new Error('설정에서 옮긴 세이브 자리에 다른 내용이 있어요'));
            };
            const places = rec.auto ? this.entries.filter(e => e.id === rec.id)
                : rec.quick ? this.entries.filter(e => e.quick && e.roomHash === rec.roomHash)
                : this.entries.filter(e => e.id === rec.id);
            for (const e of places) if (await holds(e)) return { how: 'same', meta: e };
            let target = rec, how = 'put';
            if (rec.auto || places.length) {
                target = keptCopy(rec); how = 'kept';
                if (await holdsKept(target)) return { how: 'same', meta: this.entries.find(x => x.id === target.id), kept: true };
            }
            if (!still()) return { how: 'skip' };
            const meta = await this.putNow(target, { keepRooms });
            return { how, meta };
        });
    }

    async read(entry) {
        const d = await this.io.get(entry.file);
        const rec = recordFrom(d);
        if (!rec) throw new Error('세이브 파일을 찾지 못했거나 형식이 잘못됐어요.');
        return rec;
    }

    async remove(id) {
        return this.run(async () => {
            const e = this.entries.find(x => x.id === id);
            if (!e) return;
            try {
                await this.writeIndex(this.entries.filter(x => x.id !== id));
                await this.io.del(e.file).catch(() => {});
            } catch (err) { this.fail(err); }
        });
    }

    // Renaming an autosave or QUICK turns a copy of it into a manual slot (the original is left alone).
    async rename(id, name, newId) {
        const e = this.entries.find(x => x.id === id);
        if (!e) return null;
        const rec = await this.read(e);
        rec.name = name;
        if (e.auto || e.quick) { rec.auto = false; rec.quick = false; rec.id = newId; delete rec.roomHash; }
        return this.put(rec);
    }

    // Look for backups without changing anything.
    async find(rh) {
        const found = new Map();
        const add = (meta, source) => { if (meta && fileOk(meta.file) && !found.has(meta.file)) found.set(meta.file, { ...meta, source }); };
        const idx = await this.io.get(INDEX).catch(() => null);
        if (validIndex(idx)) idx.saves.forEach(e => add(e, 'index'));
        const prev = await this.io.get(PREV_INDEX).catch(() => null);
        if (validIndex(prev)) prev.saves.forEach(e => add(e, 'prev'));
        if (rh) {
            for (let k = 0; k < AUTO_NAMES; k++) {
                const name = autoName(rh, k);
                if (found.has(name)) continue;
                const rec = recordFrom(await this.io.get(name).catch(() => null));
                if (rec) add({ ...metaOf(rec, name, k), roomHash: rh, auto: true }, 'room');
            }
            for (let k = 0; k < 2; k++) {
                const name = quickName(rh, k);
                if (found.has(name)) continue;
                const rec = recordFrom(await this.io.get(name).catch(() => null));
                if (rec) add({ ...metaOf(rec, name, k), roomHash: rh, quick: true, auto: false }, 'room');
            }
        }
        const list = [...found.values()];
        const there = list.length ? await this.io.exists(list.map(e => e.file)) : {};
        return list.map(e => ({ ...e, exists: e.source === 'room' ? true : !!there[e.file],
            listed: this.entries.some(x => x.file === e.file && x.updated === e.updated) }))
            .sort((a, b) => b.updated - a.updated);
    }

    // Put a found backup back into the index (reads the file first so the list matches it).
    async restore(item) {
        return this.run(async () => {
            const rec = recordFrom(await this.io.get(item.file));
            if (!rec) throw new Error('백업 파일을 읽지 못했어요.');
            const meta = metaOf(rec, item.file, item.k);
            if (item.auto) { meta.auto = true; meta.roomHash = item.roomHash || rec.roomHash; }
            if (item.quick) { meta.quick = true; meta.auto = false; meta.roomHash = item.roomHash || rec.roomHash; }
            // A room has one QUICK: restoring an older one replaces the listed one (its file is kept).
            const next = [meta, ...this.entries.filter(e => e.id !== meta.id && e.file !== meta.file && !(meta.quick && e.quick && e.roomHash === meta.roomHash))];
            try { await this.writeIndex(next); } catch (e) { this.fail(e); }
            return meta;
        });
    }
}
