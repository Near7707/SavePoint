// v0.6.58–59: comparing the open chat with the chat file on the server, before and after SavePoint writes it.
//
// SillyTavern writes the whole chat (messages and chat metadata) on every save, so a write from a
// screen that does not hold everything the file holds loses the rest. Before writing, the file must be
// "covered" by the page: every message in the file is on the page with the same content, and every
// metadata key SavePoint sends from the page (PAGE_KEYS) has the same value on the page. The page may have more (messages not saved
// yet). SavePoint's own parts are left out of that comparison: its memory (chat metadata `module`),
// its marks on messages and swipes (`own` keys in `extra`), and `is_system` (the hide state).
// v0.7.8-a1: so is a translation's display (`SHOWN_ONLY`), except what the user typed on the user's own message.
// After writing, the file is read again and compared with what was written.
//
// Messages and metadata values are compared as hashes of a canonical JSON (keys sorted, as JSON would
// keep them), so a long chat is not held twice in memory.

export function hashString(text) {
    let a = 2166136261, b = 5381;
    for (let i = 0; i < text.length; i++) {
        const n = text.charCodeAt(i);
        a = Math.imul(a ^ n, 16777619);
        b = Math.imul(b, 33) ^ n;
    }
    return `${text.length}:${a >>> 0}:${b >>> 0}`;
}
// JSON with object keys in a fixed order; values JSON would drop (undefined, functions) are dropped.
export function canon(v) {
    if (v === null || typeof v !== 'object') { const s = JSON.stringify(v); return s === undefined ? 'null' : s; }
    if (typeof v.toJSON === 'function') return canon(v.toJSON());
    if (Array.isArray(v)) return '[' + v.map(x => x === undefined || typeof x === 'function' ? 'null' : canon(x)).join(',') + ']';
    const keys = Object.keys(v).filter(k => v[k] !== undefined && typeof v[k] !== 'function').sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
}
const hashOf = v => hashString(canon(v));
// v0.6.59: SillyTavern rewrites a message's older attachment fields when it shows the message
// (ensureMessageMediaIsArray: `file` → `files`, `image`/`image_swipes`/`video` → `media`), so a page and
// its file can hold the same attachment in two shapes. Both sides are brought to the newer shape before
// comparing, the way SillyTavern does it.
const has = (o, k) => Object.hasOwn(o, k);
export function mediaShape(extra) {
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return extra;
    const o = { ...extra };
    if (has(o, 'file')) {
        const v = o.file; delete o.file;
        o.files = Array.isArray(o.files) ? [...o.files] : [];
        if (v) o.files.push(v);
    }
    if (Array.isArray(o.image_swipes)) {
        o.media = Array.isArray(o.media) ? [...o.media] : [];
        for (const sw of o.image_swipes) if (sw && typeof sw === 'string') { o.media_display = 'gallery'; o.media.push({ type: 'image', url: sw }); }
        delete o.image_swipes;
    }
    if (has(o, 'image')) {
        o.media = Array.isArray(o.media) ? [...o.media] : [];
        const v = o.image; delete o.image;
        if (v && typeof v === 'string') o.media.push({ type: 'image', url: v });
        if (o.media_display === 'gallery') { const i = o.media.findIndex(t => t?.url === v); if (i > -1) o.media_index = i; }
        o.media = o.media.filter((x, i, a) => i === a.findIndex(t => t?.url === x?.url));
    }
    if (has(o, 'video')) {
        o.media = Array.isArray(o.media) ? [...o.media] : [];
        const v = o.video; delete o.video;
        if (v && typeof v === 'string') o.media.push({ type: 'video', url: v });
    }
    return o;
}
// v0.7.8-a1: what a translation shows instead of the text, kept on the message by SillyTavern's own Chat Translation
// and by translation extensions that do not save the chat themselves. Left out of `plain`, so a page that has a translation
// the file does not have yet (or the other way round) does not stop a write; a write sends the page's value, as
// SillyTavern's own save does. On the user's own messages `display_text` stays compared: there SillyTavern's outgoing
// translation keeps what the user typed (and `mes` holds the translation), which cannot be made again.
export const SHOWN_ONLY = ['display_text', 'reasoning_display_text'];
const SHOWN_ONLY_USER = ['reasoning_display_text'];
// A message without SavePoint's parts (and without its translation display, see SHOWN_ONLY).
function plain(m, own) {
    if (!m || typeof m !== 'object' || Array.isArray(m)) return m;
    const out = { ...m };
    delete out.is_system;
    if (out.extra && typeof out.extra === 'object' && !Array.isArray(out.extra)) out.extra = mediaShape(out.extra);
    const shown = m.is_user === true ? SHOWN_ONLY_USER : SHOWN_ONLY;
    const strip = x => {
        if (!x || typeof x !== 'object' || Array.isArray(x)) return x;
        const e = { ...x };
        for (const k of own) delete e[k];
        for (const k of shown) delete e[k];
        return Object.keys(e).length ? e : undefined;
    };
    out.extra = strip(out.extra);
    if (out.extra === undefined) delete out.extra;
    if (Array.isArray(out.swipe_info)) out.swipe_info = out.swipe_info.map(s => {
        if (!s || typeof s !== 'object' || Array.isArray(s)) return s;
        const c = { ...s }; c.extra = strip(c.extra);
        if (c.extra === undefined) delete c.extra;
        return c;
    });
    return out;
}
// What the comparisons need from a chat: per message a full hash and a hash without SavePoint's parts,
// and per metadata key a hash (null meta: the file has no metadata header).
export function snapshot(meta, messages, own) {
    const list = Array.isArray(messages) ? messages : [];
    return {
        full: list.map(hashOf),
        plain: list.map(m => hashOf(plain(m, own))),
        // v0.7.0-b2b: per message, does it carry SavePoint's hide (own[0], hidden)? So a later read can tell a hide the file took away.
        hid: list.map(m => !!(m && typeof m === 'object' && m.is_system && m.extra && typeof m.extra === 'object' && m.extra[own[0]])),
        // v0.7.0-b2b1 (review of b2b, P2): per message, is it hidden at all (SavePoint's mark or not)?
        sys: list.map(m => !!(m && typeof m === 'object' && m.is_system)),
        // v0.7.0-b2b3: per message, the value of a temporary release (own[4]), or null.
        live: list.map(m => (m && typeof m === 'object' && m.extra && typeof m.extra === 'object' && typeof m.extra[own[4]] === 'string' ? m.extra[own[4]] : null)),
        meta: meta && typeof meta === 'object' ? Object.fromEntries(Object.keys(meta).filter(k => meta[k] !== undefined).map(k => [k, hashOf(meta[k])])) : null,
    };
}
// The chat file as /api/chats/get returns it: a header line with chat_metadata, then the messages.
// null: nothing usable came back (a missing file and a failed read look the same here).
export function splitFile(data) {
    if (!Array.isArray(data) || !data.length) return null;
    const head = data[0] && typeof data[0] === 'object' && !Array.isArray(data[0]) && 'chat_metadata' in data[0] ? data[0] : null;
    if (head && (!head.chat_metadata || typeof head.chat_metadata !== 'object')) return null;
    return { meta: head ? head.chat_metadata : null, messages: head ? data.slice(1) : data };
}
// v0.6.101: the chat metadata keys SavePoint sends as the page has them (besides its memory `module`): the file's
// identity and the mark of a carried-over first message. Every other key (another extension's state, the author's note)
// is sent as the file last read has it (index.js sendMeta), so SavePoint never writes the page's value of a key it does
// not own, and such a key never stops a write. (v0.6.59–0.6.100 compared every key; an extension that changes its key on
// the page and saves it later, or never, blocked SavePoint in that room until SillyTavern saved the page.)
export const PAGE_KEYS = ['integrity', 'tainted'];
// Does the page hold everything the file holds (SavePoint's parts aside)?
// { ok } or { ok: false, why: 'more' (the file has more messages) | 'diff' (a message differs) | 'meta'
// | 'gone' (a message the file had when it was last read is no longer in it), at }.
// `seen`: the file as it was last confirmed. A message the page has beyond the file is a new one, unless
// that same message was in the file before: then it was deleted somewhere else, and a write would bring it back.
// v0.6.60: `cut` is the lowest message count this page itself went down to by deleting since `seen` was
// read (null: it deleted nothing). Where the file now has fewer messages than `seen` had, a message the page
// still has at such a place came back from a deletion elsewhere — even when it was edited here since — unless
// this page deleted down to that place itself (then it is a new message made after that deletion).
export function covers(page, file, module, seen = null, cut = null) {
    if (file.plain.length > page.plain.length) return { ok: false, why: 'more', at: page.plain.length };
    for (let i = 0; i < file.plain.length; i++) if (file.plain[i] !== page.plain[i]) return { ok: false, why: 'diff', at: i };
    if (seen) for (let i = file.plain.length; i < Math.min(page.plain.length, seen.plain.length); i++)
        if (page.plain[i] === seen.plain[i] || !(cut !== null && cut <= i)) return { ok: false, why: 'gone', at: i };
    if (file.meta) for (const k of PAGE_KEYS) {
        if (!Object.hasOwn(file.meta, k)) continue;
        if (!page.meta || page.meta[k] !== file.meta[k]) return { ok: false, why: 'meta', at: k };
    }
    return { ok: true };
}
// After a write: 'ok' (the file has what was written: the same memory and the same messages, more may
// have been saved after them), 'failed' (the file is exactly as it was before the write), or 'unsure'.
// v0.6.59: the memory has to be in the file. A file still without a metadata header after the write
// (an older group chat) cannot show it, so that is never 'ok'.
export function writeResult(written, before, after, module) {
    const sameMod = (a, b) => (a.meta?.[module] ?? null) === (b.meta?.[module] ?? null);
    if (after.meta && sameMod(after, written) && after.full.length >= written.full.length && written.full.every((h, i) => after.full[i] === h)) return 'ok';
    if (before && sameMod(after, before) && after.full.length === before.full.length && before.full.every((h, i) => after.full[i] === h)
        && JSON.stringify(after.meta) === JSON.stringify(before.meta)) return 'failed';
    return 'unsure';
}
// Two snapshots of the same page, everything included (for "did the room change while we asked?").
// v0.6.60: `plain` compares the messages without SavePoint's own parts (its hide flags and marks, which
// earlier changes in the room's queue may set while a change waits for its turn).
export function samePage(a, b, module, { plain = false } = {}) {
    const x = plain ? a.plain : a.full, y = plain ? b.plain : b.full;
    if (x.length !== y.length || x.some((h, i) => y[i] !== h)) return false;
    const keys = new Set([...Object.keys(a.meta || {}), ...Object.keys(b.meta || {})]);
    for (const k of keys) if (k !== module && (a.meta || {})[k] !== (b.meta || {})[k]) return false;
    return true;
}
