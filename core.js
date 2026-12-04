import { cleanTimeAnchors, cleanStoryTime, resolveResultTime, newStoryDay, storyDayGap, formatStoryStamp, formatSegmentTime, compactSceneTimes, storyTimeContext, cleanDue, resolveDueClaim, formatDue, dueStamp, isoDay } from './temporal.js';
import { cleanLootSources, restoreLostLoot } from './loot.js';
import { upgradeEvidence, detachEvidence, cleanPrior, cleanSource, cleanQuestEvents } from './provenance.js';
// SavePoint core: pure data logic (no SillyTavern, no DOM).
// Memory = scenes (journal) + entities (who/what) + records (current state).

export const RECORD_TYPES = ['party', 'item', 'quest', 'world'];
export const ENTITY_TYPES = ['person', 'item', 'place'];
export const ASPECTS = ['relation', 'condition'];
export const QUEST_KINDS = ['promise', 'goal', 'debt', 'mystery'];
export const QUEST_STATUS = ['open', 'done', 'failed'];
// Manual status changes have no story-time evidence. Keep a marker so old record
// evidence can never be mistaken for when the user pressed the completion button.
export function setQuestStatus(record, status) {
    if (record.type !== 'quest' || !QUEST_STATUS.includes(status) || record.status === status) return;
    record.questEvents ||= {};
    if (status === 'open') delete record.questEvents.resolved;
    else record.questEvents.resolved = { status, manual: true };
    record.status = status;
}
export const WORLD_KINDS = ['place', 'rule', 'name', 'secret'];
export const HISTORY_BYTES = 3 * 1024 * 1024;

const clone = v => structuredClone(v);
const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);
const str = v => (typeof v === 'string' ? v.trim() : '');
const strList = v => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const uniq = list => [...new Set(list)];

export function emptyMem() {
    return { evidenceVersion: 1, scenes: [], entities: [], records: [], next: { s: 1, g: 1, e: 1, r: 1 } };
}
function takeId(mem, k) {
    const n = mem.next[k] || 1;
    mem.next[k] = n + 1;
    return k + n;
}

// ───────── tokens & language ─────────

export function estTokens(text) {
    const s = String(text || '');
    let ascii = 0, other = 0;
    for (let i = 0; i < s.length; i++) (s.charCodeAt(i) < 128 ? ascii++ : other++);
    return Math.ceil(ascii / 3.6 + other * 0.9);
}
const NON_LATIN = /[ᄀ-ᇿ぀-ヿ㄰-㆏㐀-鿿가-힯]/;
export function mostlyNonEnglish(value) {
    const tokens = String(value || '').split(/\s+/).filter(Boolean);
    let other = 0, latin = 0;
    for (const t of tokens) {
        if (NON_LATIN.test(t)) other++;
        else if (/[A-Za-z]{2,}/.test(t)) latin++;
    }
    if (!other) return false;
    if (!latin) return true;
    return other >= 3 && latin < other * 1.5;
}

// ───────── entities ─────────

const norm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
// Only remove a leading label that uniquely identifies this record's owner.
// Do not use fuzzy/head-noun entity matching: aliases can belong to several things.
export function normalizeRecordNames(mem) {
    const owners = new Map();
    for (const e of mem.entities || []) for (const name of [e.name, ...(e.aliases || [])]) {
        const key = norm(name);
        if (!key) continue;
        if (!owners.has(key)) owners.set(key, new Set());
        owners.get(key).add(e.id);
    }
    let changed = false;
    for (const r of mem.records || []) {
        if (!['party', 'item'].includes(r.type) || !r.entity) continue;
        for (const field of ['text', 'ko']) {
            if (typeof r[field] !== 'string') continue;
            let value = r[field];
            while (true) {
                const m = value.match(/^\s*([^:\n：]+?)\s*[:：]\s*([\s\S]+)$/);
                const ids = m && owners.get(norm(m[1]));
                if (!ids || ids.size !== 1 || !ids.has(r.entity) || !m[2].trim()) break;
                value = m[2].trim();
            }
            if (value !== r[field]) { r[field] = value; changed = true; }
        }
    }
    return changed;
}
export function entityTerms(e) {
    const terms = [e.name, ...(e.aliases || [])].map(norm);
    // Objects and places are often referred to by their head noun ("the compass" for "brass compass").
    if (e.type === 'item' || e.type === 'place') {
        const head = norm(String(e.name).replace(/\([^)]*\)/g, ' ')).split(/[^a-z]+/).filter(Boolean).pop();
        if (head && head.length >= 5) terms.push(head);
    }
    return uniq(terms.filter(t => t.length >= (NON_LATIN.test(t) ? 1 : 2)));
}
export function findEntity(mem, nameOrId) {
    const key = norm(nameOrId);
    if (!key) return null;
    return mem.entities.find(e => e.id === nameOrId) ||
        mem.entities.find(e => norm(e.name) === key) ||
        mem.entities.find(e => (e.aliases || []).some(a => norm(a) === key)) || null;
}
function termIn(text, term) {
    if (!term) return false;
    if (NON_LATIN.test(term)) return term.length >= 2 && text.includes(term);
    if (term.length < 3) return false;
    const re = new RegExp(`(^|[^a-z0-9])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(e?s)?([^a-z0-9]|$)`);
    return re.test(text);
}
// Entities named in a piece of text, with the term that matched.
export function mentionedEntities(mem, text) {
    const t = norm(text);
    const found = new Map();
    if (!t) return found;
    for (const e of mem.entities) {
        const hit = entityTerms(e).find(term => termIn(t, term));
        if (hit) found.set(e.id, hit);
    }
    return found;
}
export function entityName(mem, id) {
    return mem.entities.find(e => e.id === id)?.name || id || '';
}

// ───────── message chunks ─────────

// messages: [{ index, name, text }] (already filtered). Each chunk stays under limit chars when possible.
export function chunkMessages(messages, limit) {
    const chunks = [];
    let cur = null;
    for (const m of messages) {
        const line = `#${m.index} ${m.name}: ${m.text}`;
        if (cur && cur.size + line.length + 2 > limit) { chunks.push(cur); cur = null; }
        if (!cur) cur = { from: m.index, to: m.index, lines: [], indices: [], size: 0, texts: {} };
        cur.lines.push(line); cur.indices.push(m.index); cur.to = m.index; cur.size += line.length + 2;
        cur.texts[m.index] = String(m.text ?? '');
    }
    if (cur) chunks.push(cur);
    return chunks.map(c => ({ from: c.from, to: c.to, indices: c.indices, text: c.lines.join('\n\n'), texts: c.texts }));
}

// ───────── points: stored vs injected ─────────
// Every point is stored. Only "key" points are injected with their scene: important results,
// unresolved matters or recall cues that the outline and the current state do not already carry.
// key = the AI's choice, keyUser = the user's own choice (always wins). Old points without
// either are injected as before.
export const pointId = (g, j) => `${g.id}.${j}`;
// Scenes from early releases kept one scene-wide outline (legacyOutline, or a bare outline with no
// part outlines). Fold it into the first part's outline so its content stays in the injection.
export function foldLegacyOutline(mem) {
    let changed = false;
    for (const s of mem?.scenes || []) {
        const first = s.segs?.[0];
        const legacy = typeof s.legacyOutline === 'string' && s.legacyOutline.trim() ? s.legacyOutline.trim()
            : typeof s.outline === 'string' && s.outline.trim() && !(s.segs || []).some(g => g.outline) ? s.outline.trim() : '';
        if (legacy && first) {
            first.outline = [legacy, first.outline].filter(Boolean).join(' ');
            delete first.koOutline;
        }
        if ('legacyOutline' in s || 'outline' in s || 'koOutline' in s) { delete s.legacyOutline; delete s.outline; delete s.koOutline; changed = true; }
    }
    return changed;
}
// Provisional outlines are derived text, never an independent claim after point edits.
// Pinned points have their own prioritized injection item instead of entering this outline.
export function refreshProvisionalOutlines(mem) {
    for (const sc of mem.scenes || []) for (const g of sc.segs || []) if (g.outlinePending) {
        const value = [...new Set((g.points || []).filter(p => p.pin !== true && pointInjected(p)).map(p => str(p.text)).filter(Boolean))].join(' ');
        if (g.outline !== value) { g.outline = value; delete g.koOutline; }
    }
    return mem;
}
// A scene's outline is the outlines of its parts in order; nothing written earlier is rewritten.
export const sceneOutlineParts = s => s.segs.map(g => g.outline).filter(Boolean);
export const sceneOutlineText = s => sceneOutlineParts(s).join(' ') || s.title;
// v0.6.96: the outline sent to the collector, newest parts first within maxChars (a scene left open for hundreds of
// messages grew it without limit until the request no longer fit). The stored outline is unchanged.
export function outlineTail(s, maxChars) {
    const parts = sceneOutlineParts(s);
    if (!parts.length) return s.title;
    const shown = [];
    let size = 0;
    for (let i = parts.length - 1; i >= 0; i--) {
        const len = parts[i].length + 1;
        if (shown.length && size + len > maxChars) break;
        shown.unshift(parts[i].length > maxChars ? `…${parts[i].slice(-maxChars)}` : parts[i]); size += len;
    }
    const hidden = parts.length - shown.length;
    return `${hidden ? `(${hidden} earlier parts not shown) ` : ''}${shown.join(' ')}`;
}
export const pointInjected = p => p.pin === true || (p.keyUser ?? p.key ?? true);
export const pointSymbol = p => p.pin === true ? '⚓' : pointInjected(p) ? '●' : '○';
// The open scene's points shown to the AI (newest first within limits); the AI re-judges these.
export function openPoints(open, { maxCount = 60, maxChars = 8000 } = {}) {
    if (!open) return { shown: [], hidden: 0 };
    const all = open.segs.flatMap(g => g.points.map((p, j) => ({ id: pointId(g, j), p })));
    const tail = all.slice(-maxCount), shown = [];
    let size = 0;
    for (let i = tail.length - 1; i >= 0; i--) {
        const len = tail[i].id.length + tail[i].p.text.length + 3;
        if (size + len > maxChars) break;
        shown.unshift(tail[i]); size += len;
    }
    return { shown, hidden: all.length - shown.length };
}
export function findPointById(scene, id) {
    const [gid, j] = String(id).split('.');
    const g = scene.segs.find(x => x.id === gid);
    return g && /^\d+$/.test(j || '') ? g.points[Number(j)] || null : null;
}

// ───────── prompt context ─────────

export function openScene(mem) {
    const last = mem.scenes[mem.scenes.length - 1];
    return last && last.status === 'open' ? last : null;
}
function recordLine(mem, r, withId = true) {
    const id = withId ? `${r.id} ` : '';
    const en = x => entityName(mem, x);
    if (r.type === 'party') return `${id}[${r.aspect}] ${en(r.entity)}: ${r.text}`;
    if (r.type === 'item') return `${id}[item${r.gone ? ', gone' : r.stored?.reason === 'retired' ? ', retired prop' : ''}] ${en(r.entity)}${r.holder ? ` (held by ${en(r.holder)})` : ''}: ${r.text}`;
    if (r.type === 'quest') return `${id}[${r.kind}${r.status !== 'open' ? ', ' + r.status : ''}] ${r.text}${r.who?.length ? ` (${r.who.map(en).join(', ')})` : ''}${r.by?.length ? ` {${r.by.map(en).join(', ')}${r.to?.length ? ' -> ' + r.to.map(en).join(', ') : r.mutual ? ', to each other' : ''}}` : ''}${r.due && TERMS_KINDS.includes(r.kind) ? ` [${formatDue(mem, r, 'en')}]` : ''}`;
    return `${id}[${r.kind}] ${r.text}${r.knownBy?.length ? ` (known by ${r.knownBy.map(en).join(', ')})` : ''}`;
}
export { recordLine };
function recordEntities(r) {
    return [r.entity, r.holder, ...(r.who || []), ...(r.knownBy || [])].filter(Boolean);
}
function capLines(lines, maxChars) {
    const out = [];
    let size = 0;
    for (const l of lines) {
        if (size + l.length + 1 > maxChars) { out.push(`(… ${lines.length - out.length} more not shown)`); break; }
        out.push(l); size += l.length + 1;
    }
    return out;
}
// Context sent with each extraction: only what this chunk can touch, with a size cap.
export function promptContext(mem, chunkText, { stateChars = 12000, entityChars = 6000, openOutlineChars = 4000, recentOutlineChars = 1500 } = {}) {
    const open = openScene(mem);
    const relevant = new Set(mentionedEntities(mem, chunkText).keys());
    for (const id of open?.who || []) relevant.add(id);
    const quests = mem.records.filter(r => r.type === 'quest' && r.status === 'open' && r.track !== 'declined');
    for (const q of quests) for (const id of recordEntities(q)) relevant.add(id);
    const entities = [...mem.entities].sort((a, b) => (relevant.has(b.id) ? 1 : 0) - (relevant.has(a.id) ? 1 : 0));
    const entityLines = entities.map(e => `${e.id} ${e.type}: ${e.name}${e.aliases?.length ? ` (also: ${e.aliases.join(', ')})` : ''}`);
    const touches = r => recordEntities(r).some(id => relevant.has(id));
    // Items in the 📦 storage box are not part of the current state, but the collector still needs to
    // recognise them (id, name, last state) so a returning item is updated instead of added twice.
    const live = mem.records.filter(r => !r.stored);
    const order = [
        ...quests,
        ...live.filter(r => r.type !== 'quest' && touches(r)),
        ...live.filter(r => r.type === 'world' && (r.kind === 'rule' || r.kind === 'secret') && !touches(r)),
        ...live.filter(r => r.type !== 'quest' && !touches(r) && !(r.type === 'world' && (r.kind === 'rule' || r.kind === 'secret'))),
    ];
    const stateLines = uniq(order).map(r => recordLine(mem, r));
    const stored = mem.records.filter(r => r.stored && r.type === 'item').sort((a, b) => (touches(b) ? 1 : 0) - (touches(a) ? 1 : 0));
    const storedLines = stored.map(r => recordLine(mem, r));
    // v0.6.39: untracked quests are not sent as a whole list; only open ones about the people and
    // places in play, so the collector updates them by id instead of finding them again.
    const untrackedLines = mem.records.filter(r => r.type === 'quest' && r.track === 'declined' && r.status === 'open' && touches(r)).map(r => recordLine(mem, r));
    let openText = '(none)';
    if (open) {
        const { shown, hidden } = openPoints(open);
        openText = [`${open.id} "${open.title}"${open.where ? ` @ ${open.where}` : ''}`, `Outline so far: ${outlineTail(open, openOutlineChars)}`,
            'Points recorded so far (id: text):', ...(hidden ? [`(${hidden} earlier points not shown)`] : []),
            ...shown.map(x => `${x.id}: ${x.p.text}`)].join('\n');
    }
    const recent = mem.scenes.filter(s => s !== open).slice(-4)
        .map(s => `${s.id} "${s.title}"${s.where ? ` @ ${s.where}` : ''}: ${outlineTail(s, recentOutlineChars)}`);
    return {
        entities: entityLines.length ? capLines(entityLines, entityChars).join('\n') : '(none yet)',
        state: (stateLines.length ? capLines(stateLines, stateChars).join('\n') : '(empty)')
            + (untrackedLines.length ? `\nUNTRACKED THREADS (still true in the story; the user only chose not to list them as quests. If the messages continue one, "update" it by id; never "add" it again):\n${capLines(untrackedLines, 1500).join('\n')}` : '')
            + (storedLines.length ? `\nSTORED ITEMS (kept out of the story's current state; if one appears again, "update" it by id instead of adding it again; "gone" ones were used up, broken, lost or discarded; "retired prop" ones were scene props that need no more following. Both come back only with "back": true, never for being mentioned or partly used):\n${capLines(storedLines, 3000).join('\n')}` : ''),
        open: openText,
        recent: recent.length ? recent.join('\n') : '(none)',
    };
}


// ───────── terms of debts and promises ─────────
// A debt or promise carries the original words that set its terms. Code checks that the words
// are really in the cited message and keeps the sentences around them, so a quote of half a
// rule ("The one who loses washes the dishes.") always travels with the other half ("The one who wins dries them.").
// Terms are evidence for checking only; they are never injected.
export const TERMS_KINDS = ['debt', 'promise'];
const QUOTE_DROP = /[*_~`"'“”‘’«»「」『』]/;
// Normalized text plus a map from each normalized character back to the original position.
function normMap(text) {
    let out = '', map = [], space = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (QUOTE_DROP.test(ch)) continue;
        if (/\s/.test(ch)) { if (out && !space) { out += ' '; map.push(i); } space = true; continue; }
        space = false; out += ch.toLowerCase(); map.push(i);
    }
    if (out.endsWith(' ')) { out = out.slice(0, -1); map.pop(); }
    return { out, map };
}
export const normQuote = q => normMap(String(q || '')).out.trim();
// Where the quote is in the message, as original positions, or null.
export function findQuote(text, quote) {
    const q = normQuote(quote).replace(/[.!?…]+$/, '');
    if (q.length < 6) return null;
    const { out, map } = normMap(String(text || ''));
    const at = out.indexOf(q);
    if (at < 0) return null;
    return { start: map[at], end: map[at + q.length - 1] + 1 };
}
// The quoted passage with `around` sentences before and after it, from the original text.
export function termsContext(text, start, end, around = 2, max = 900) {
    text = String(text || '');
    const cuts = [0];
    const re = /[.!?…]+["'”’*)\]]*\s+|\n+/g;
    let m;
    while ((m = re.exec(text))) cuts.push(m.index + m[0].length);
    if (cuts[cuts.length - 1] !== text.length) cuts.push(text.length);
    const sentOf = pos => { let k = 0; while (k + 1 < cuts.length - 1 && cuts[k + 1] <= pos) k++; return k; };
    const a = Math.max(0, sentOf(start) - around), b = Math.min(cuts.length - 2, sentOf(Math.max(start, end - 1)) + around);
    let from = cuts[a], to = cuts[b + 1];
    if (to - from > max) { from = Math.max(from, start - Math.floor((max - (end - start)) / 2)); to = Math.min(to, from + max); }
    return text.slice(from, to).replace(/\s+/g, ' ').trim();
}
function termsOf(c, chunk) {
    const t = plain(c.terms) ? c.terms : null;
    if (!t) return null;
    const msg = typeof t.msg === 'string' ? Number(t.msg.replace('#', '')) : t.msg;
    const text = chunk.texts?.[msg];
    const at = text !== undefined ? findQuote(text, t.quote) : null;
    if (!at) return null;
    return { msg, quote: text.slice(at.start, at.end).replace(/\s+/g, ' ').trim(), context: termsContext(text, at.start, at.end) };
}

// ───────── result validation ─────────

const isSegRef = v => typeof v === 'string' && /^g\d+$/.test(v.trim());
// Mistakes fixed in code before validation. Each returns a note; nothing is guessed.
// 1. "continue" on the first scene when there is no open scene at all can only mean "new".
//    Later scenes are not touched.
// 2. A bare name used where an id belongs ("Theo" instead of "e1") is replaced when the name or an
//    alias matches exactly ONE entity, known or declared in this reply. Two or more matches stay
//    an error (one word can name a kite and a lane).
// 3. A point citing messages outside its own scene keeps only the ones inside it; a point with
//    none inside is left for validation to reject.
export function normalizeResult(data, { mem, chunk } = {}) {
    const notes = [];
    if (!plain(data)) return notes;
    const scenes = Array.isArray(data.scenes) ? data.scenes : [];
    if (!openScene(mem) && plain(scenes[0]) && scenes[0].scene === 'continue') {
        scenes[0].scene = 'new';
        notes.push('scenes[0]: "continue" with no open scene was read as "new".');
    }
    // Only absent text is recoverable. Invalid point shapes/evidence still fail validation below.
    for (const [i, sc] of scenes.entries()) {
        if (!plain(sc) || !['new', 'continue'].includes(sc.scene)) continue;
        delete sc.titlePending; delete sc.outlinePending;
        const points = Array.isArray(sc.points) && sc.points.every(p =>
            plain(p) && str(p.text) && ['change', 'moment'].includes(p.kind) && typeof p.key === 'boolean' && Array.isArray(p.msgs) && p.msgs.length);
        if (!points) continue;
        if ((str(sc.outline) || sc.points.length) && (sc.title === undefined || sc.title === null || (typeof sc.title === 'string' && !sc.title.trim()))) {
            const open = i === 0 && sc.scene === 'continue' ? openScene(mem) : null;
            sc.title = open?.title || 'Untitled scene';
            sc.titlePending = open ? !!open.titlePending : true;
            notes.push(`title:${i + 1}`);
        }
        if (sc.points.length && (sc.outline === undefined || sc.outline === null || (typeof sc.outline === 'string' && !sc.outline.trim()))) {
            sc.outline = [...new Set(sc.points.map(p => p.text.trim()))].join(' ');
            sc.outlinePending = true;
            notes.push(`outline:${i + 1}`);
        }
    }
    // v0.6.96: a new entity declared with "id" instead of "ref" ("id": "new1", or an id that does not exist such as "e20",
    // with a type and a name): read as its ref, so the reply is not asked again for it. An id that exists is left as it is
    // (an update of that entity); the same-name check still applies to the new one.
    // v0.6.99: the existing-id check uses the trimmed id, so " e1 " is never read as a new entity's ref "e1"
    // (that ref would take every "e1" in the reply away from the existing entity). It stays an unknown id and is asked again.
    for (const [i, e] of (Array.isArray(data.entities) ? data.entities : []).entries()) {
        if (!plain(e) || !str(e.id) || str(e.ref)) continue;
        const id = e.id.trim(), idLike = /^[sgerSGER]\d+$/.test(id);
        if ((mem?.entities || []).some(x => x.id === id)) continue;
        if (idLike && !(ENTITY_TYPES.includes(e.type) && str(e.name))) continue;
        e.ref = id; delete e.id;
        if (idLike) Object.defineProperty(e, 'refFromId', { value: true });
        notes.push(`ref:${i + 1}`);
    }
    // v0.7.5-a17 (user report: a first checkpoint failed because a place, declared as one, was the "entity" of a new
    // item record, in both replies): a new item record about a PLACE is read as a world record of kind "place" about it,
    // with the same text and evidence, so the range is not lost over it. Only a reference that is plainly a place (declared
    // so in this reply, or an existing place) is moved; a person or an unknown reference is still asked again.
    const placeRefs = new Set([
        ...(Array.isArray(data.entities) ? data.entities : []).filter(e => plain(e) && e.type === 'place' && str(e.ref)).map(e => e.ref.trim()),
        ...(mem?.entities || []).filter(x => x.type === 'place').map(x => x.id)]);
    for (const [i, c] of (Array.isArray(data.changes) ? data.changes : []).entries()) {
        if (!plain(c) || c.op !== 'add' || c.type !== 'item' || typeof c.entity !== 'string' || !placeRefs.has(c.entity.trim())) continue;
        if (c.by !== undefined || c.to !== undefined || c.status !== undefined) continue;
        c.type = 'world'; c.kind = 'place'; delete c.holder; delete c.back; delete c.retire;
        notes.push(`place:${i}`);
    }
    // A later scene marked "continue" can only mean "the scene just before goes on": merge it into
    // that scene (points and notes appended, outlines joined). No boundary is invented and nothing is lost.
    // Only well-formed scenes are ever merged or repaired; anything else is left for validation to
    // reject, so the model is asked again instead of fields being dropped silently.
    const wellFormed = x => plain(x) && ['new', 'continue'].includes(x.scene) && Array.isArray(x.points);
    for (let i = 1; i < scenes.length; i++) {
        const cur = scenes[i], prev = scenes[i - 1];
        if (!plain(cur) || cur.scene !== 'continue' || !wellFormed(cur) || !wellFormed(prev)) continue;
        const mode = t => t?.mode === 'flashback' ? 'flashback' : 'present';
        if (mode(prev.time) !== mode(cur.time) && (prev.time || cur.time)) continue;
        prev._timeParts = [...(prev._timeParts || [prev.time]), ...(cur._timeParts || [cur.time])];
        const join = (a, b) => [str(a), str(b)].filter(Boolean).join(' ');
        prev.points = [...prev.points, ...cur.points];
        prev.outline = join(prev.outline, cur.outline);
        if (cur.outlinePending) prev.outlinePending = true;
        if (typeof prev.notes === 'string' || typeof cur.notes === 'string') prev.notes = join(prev.notes, cur.notes);
        if (Array.isArray(cur.who)) prev.who = [...new Set([...(Array.isArray(prev.who) ? prev.who : []), ...cur.who])];
        if (!str(prev.where) && str(cur.where)) prev.where = cur.where;
        if (typeof cur.ended === 'boolean') prev.ended = cur.ended;
        if (cur.star === true) prev.star = true;
        scenes.splice(i, 1);
        notes.push(`merged:${i + 1}>${i}`);
        i--;
    }
    // A later scene's "start" is repaired only when the scenes' own evidence settles it: a start on a
    // message that is not in this batch (one the user hid, say) moves to the next real message, and a
    // missing start becomes the first message the scene cites. Either way every point of the scene
    // before must cite only earlier messages and every point of this scene only this one or later,
    // so no evidence is cut. Two different scenes are never merged here; anything else goes back to
    // the model through validation.
    if (chunk && Array.isArray(chunk.indices)) {
        const inChunk = chunk.indices;
        const num = v => typeof v === 'string' ? Number(v.replace('#', '').trim()) : v;
        const cited = sc => sc.points.flatMap(p => plain(p) && Array.isArray(p.msgs) ? p.msgs : []).map(num).filter(n => Number.isInteger(n) && inChunk.includes(n));
        let prevStart = chunk.from;
        for (let i = 1; i < scenes.length; i++) {
            const cur = scenes[i], prev = scenes[i - 1];
            if (!wellFormed(cur) || !wellFormed(prev)) break;
            const st = num(cur.start);
            if (Number.isInteger(st) && inChunk.includes(st) && st > prevStart) { prevStart = st; continue; }
            let to = null;
            if (Number.isInteger(st) && st > prevStart && !inChunk.includes(st)) to = inChunk.find(n => n > st) ?? null;
            else if (cur.start === undefined || cur.start === null || cur.start === '') { const c = cited(cur).filter(n => n > prevStart); to = c.length ? Math.min(...c) : null; }
            const fits = to !== null && cited(prev).every(n => n < to) && cited(cur).every(n => n >= to);
            if (!fits) break;
            notes.push(`start:${i + 1}:${String(cur.start ?? '')}>${to}`);
            cur.start = to; prevStart = to;
        }
    }
    // v0.7.7-a2 (real use: two failed checkpoints in a row, each over one point that cited only messages of another scene of the
    // same reply): such a point is moved to the scene whose messages it cites, when every message it cites is in that one scene
    // of this reply. The scenes split the batch without overlap, so the place is settled by the reply itself. Nothing is moved
    // when the starts are not all clean, when the cited messages spread over scenes or lie outside every scene, or when moving
    // would leave its scene with no point (then the scene's bounds, not the point, are likely wrong). A point whose text is
    // already in that scene is not written twice: the one there keeps both points' messages and is key if either was.
    if (chunk && Array.isArray(chunk.indices) && scenes.length > 1 && scenes.every(wellFormed)) {
        const num = v => (typeof v === 'string' && /^#?\d+$/.test(v.trim()) ? Number(v.trim().replace('#', '')) : v);
        const starts = scenes.map((sc, i) => (i === 0 ? chunk.from : num(sc.start)));
        const clean = starts.every((st, i) => Number.isInteger(st) && (i === 0 || st > starts[i - 1]));
        if (clean) {
            const hi = i => (i + 1 < starts.length ? starts[i + 1] - 1 : chunk.to);
            const inside = (m, i) => m >= starts[i] && m <= hi(i);
            const cites = p => (plain(p) && Array.isArray(p.msgs) ? p.msgs.map(num).filter(Number.isInteger) : []);
            const first = p => Math.min(...cites(p));
            for (let i = 0; i < scenes.length; i++) {
                const sc = scenes[i];
                for (let j = 0; j < sc.points.length; j++) {
                    const p = sc.points[j], nums = cites(p);
                    if (!nums.length || nums.length !== (Array.isArray(p?.msgs) ? p.msgs.length : 0) || !nums.every(m => !inside(m, i))) continue;
                    const to = scenes.findIndex((_, k) => nums.every(m => inside(m, k)));
                    if (to < 0 || sc.points.length < 2) continue;
                    const dest = scenes[to].points;
                    const same = dest.find(q => plain(q) && str(q.text) && norm(q.text) === norm(p.text));
                    if (same) {
                        if (Array.isArray(same.msgs)) same.msgs = [...new Set([...same.msgs, ...p.msgs])];
                        if (p.key === true) same.key = true;
                    } else {
                        const at = dest.findIndex(q => cites(q).length && first(q) > first(p));
                        dest.splice(at < 0 ? dest.length : at, 0, p);
                    }
                    sc.points.splice(j, 1); j--;
                    notes.push(`point:${i + 1}>${to + 1}${same ? ':same' : ''}`);
                }
            }
        }
    }
    // Names -> ids
    const declared = (Array.isArray(data.entities) ? data.entities : []).filter(e => plain(e) && str(e.ref) && !str(e.id));
    const isRef = v => typeof v === 'string' && (declared.some(e => str(e.ref) === v.trim()) || mem.entities.some(x => x.id === v.trim()));
    const byName = new Map();
    const addName = (n, target) => { const k = norm(n); if (!k) return; if (!byName.has(k)) byName.set(k, new Set()); byName.get(k).add(target); };
    for (const x of mem.entities) { addName(x.name, x.id); (x.aliases || []).forEach(a => addName(a, x.id)); }
    for (const e of declared) { addName(e.name, str(e.ref)); strList(e.aliases).forEach(a => addName(a, str(e.ref))); }
    // Aliases added to known entities in this reply count for that entity.
    for (const e of (Array.isArray(data.entities) ? data.entities : [])) if (plain(e) && str(e.id) && mem.entities.some(x => x.id === e.id)) strList(e.aliases).forEach(a => addName(a, e.id));
    const fixed = new Map();
    const fix = v => {
        if (typeof v !== 'string' || !v.trim() || isRef(v)) return v;
        const hit = byName.get(norm(v));
        if (!hit || hit.size !== 1) return v;
        const id = [...hit][0];
        fixed.set(v.trim(), id);
        return id;
    };
    const fixList = l => (Array.isArray(l) ? l.map(fix) : l);
    for (const sc of scenes) if (plain(sc)) sc.who = fixList(sc.who);
    for (const c of (Array.isArray(data.changes) ? data.changes : [])) {
        if (!plain(c)) continue;
        if (c.entity !== undefined) c.entity = fix(c.entity);
        if (c.holder !== undefined) c.holder = fix(c.holder);
        if (c.who !== undefined) c.who = fixList(c.who);
        // by/to belong to promises and debts only; elsewhere (or null) they are dropped, not an error.
        const qKind = c.op === 'add' ? (c.type === 'quest' ? c.kind : null) : mem?.records?.find(r => r.id === c.id && r.type === 'quest')?.kind;
        for (const k of ['by', 'to']) if (c[k] !== undefined && (c[k] === null || !TERMS_KINDS.includes(qKind))) delete c[k];
        if (c.mutual !== undefined && (typeof c.mutual !== 'boolean' || !TERMS_KINDS.includes(qKind))) delete c.mutual;
        // retire belongs to items only and only as true; anything else is dropped, not an error.
        if (c.retire !== undefined && (c.retire !== true || c.op !== 'update' || mem?.records?.find(r => r.id === c.id)?.type !== 'item')) delete c.retire;
        if (c.by !== undefined) c.by = fixList(c.by);
        if (c.to !== undefined) c.to = fixList(c.to);
        if (c.knownBy !== undefined) c.knownBy = fixList(c.knownBy);
    }
    if (fixed.size) notes.push(`Names used as ids were linked: ${[...fixed].map(([n, id]) => `"${n}" -> ${id}`).join(', ')}.`);
    // Point evidence inside its own scene
    if (chunk && Array.isArray(chunk.indices)) {
        const n = v => (typeof v === 'string' && /^#?\d+$/.test(v.trim()) ? Number(v.replace('#', '')) : v);
        const starts = scenes.map((sc, i) => (i === 0 ? chunk.from : n(plain(sc) ? sc.start : undefined)));
        scenes.forEach((sc, i) => {
            if (!plain(sc) || !Array.isArray(sc.points)) return;
            const lo = starts[i], next = starts[i + 1];
            if (!Number.isInteger(lo)) return;
            const hi = Number.isInteger(next) ? next - 1 : chunk.to;
            sc.points.forEach((p, j) => {
                if (!plain(p) || !Array.isArray(p.msgs)) return;
                const inside = p.msgs.filter(m => { const v = n(m); return !Number.isInteger(v) || (v >= lo && v <= hi); });
                const hasNum = inside.some(m => Number.isInteger(n(m)));
                if (inside.length < p.msgs.length && hasNum) {
                    notes.push(`scenes[${i}].points[${j}]: message numbers outside this scene were dropped.`);
                    p.msgs = inside;
                }
            });
        });
    }
    return notes;
}
export function validateResult(data, { mem, chunk, expectContinue }) {
    const errors = [];
    const open = openScene(mem);
    const inChunk = new Set(chunk.indices);
    const openSegs = new Set((open?.segs || []).map(g => g.id));
    const declared = new Map();
    const evidence = (msgs, where) => {
        if (!Array.isArray(msgs) || !msgs.length) { errors.push(`${where}: "msgs" must list at least one message number.`); return; }
        for (const m of msgs) {
            if (Number.isInteger(m)) { if (!inChunk.has(m)) errors.push(`${where}: #${m} is not one of the new messages (#${chunk.from}–#${chunk.to}).`); }
            else if (isSegRef(m)) { if (!openSegs.has(m.trim())) errors.push(`${where}: "${m}" is not a segment of the open scene.`); }
            else if (typeof m === 'string' && /^#?\d+$/.test(m.trim())) {
                const n = Number(m.replace('#', ''));
                if (!inChunk.has(n)) errors.push(`${where}: #${n} is not one of the new messages (#${chunk.from}–#${chunk.to}).`);
            } else errors.push(`${where}: invalid evidence ${JSON.stringify(m)}.`);
        }
    };
    // Terms: required when a debt or promise is added; on an update only when the terms change
    // (marking it kept, paid or failed needs only "status" and the message that shows it).
    const checkTerms = (c, w, required) => {
        const t = c.terms;
        if (t === undefined || t === null) { if (required) errors.push(`${w}: a ${c.kind} needs "terms": {"msg": <number>, "quote": "<the exact words that set the terms>"}. Quote the whole condition, every side of it, from one message.`); return; }
        if (!plain(t)) { errors.push(`${w}.terms must be {"msg": <number>, "quote": "..."}.`); return; }
        const msg = typeof t.msg === 'string' && /^#?\d+$/.test(t.msg.trim()) ? Number(t.msg.replace('#', '')) : t.msg;
        if (!Number.isInteger(msg) || !inChunk.has(msg)) { errors.push(`${w}.terms.msg must be one of the new messages (#${chunk.from}–#${chunk.to}).`); return; }
        if (!str(t.quote) || normQuote(t.quote).length < 6) { errors.push(`${w}.terms.quote must copy the words that set the terms.`); return; }
        if (chunk.texts && !findQuote(chunk.texts[msg], t.quote)) errors.push(`${w}.terms.quote is not in message #${msg}. Copy the words exactly as they appear there, in the story's language; do not translate, shorten or join separate parts.`);
    };
    if (!plain(data)) return ['The reply must be one JSON object.'];
    // Entities first, so scenes and changes can be checked against the declared refs.
    if (data.entities !== undefined && !Array.isArray(data.entities)) errors.push('"entities" must be an array.');
    const newNames = new Map();
    for (const [i, e] of (Array.isArray(data.entities) ? data.entities : []).entries()) {
        const w = `entities[${i}]`;
        if (!plain(e)) { errors.push(`${w} must be an object.`); continue; }
        if (e.aliases !== undefined && (!Array.isArray(e.aliases) || e.aliases.some(a => typeof a !== 'string'))) errors.push(`${w}.aliases must be an array of strings.`);
        if (str(e.id)) { if (!mem.entities.some(x => x.id === e.id)) errors.push(`${w}: unknown entity id "${e.id}".`); continue; }
        const ref = str(e.ref);
        if (!ref) { errors.push(`${w}.ref is missing.`); continue; }
        if (/^[sgerSGER]\d+$/.test(ref) && !e.refFromId) errors.push(`${w}.ref "${ref}" looks like an id; invent a ref such as "new1".`);
        else if (mem.entities.some(x => x.id === ref)) errors.push(`${w}.ref "${ref}" is already the id of an existing entity; invent a ref such as "new1".`);
        if (declared.has(ref)) errors.push(`${w}.ref "${ref}" is declared twice.`);
        if (!ENTITY_TYPES.includes(e.type)) errors.push(`${w}.type must be person, item or place.`);
        if (!str(e.name)) errors.push(`${w}.name is missing.`);
        const key = `${e.type}|${norm(e.name)}`;
        const same = mem.entities.find(x => x.type === e.type && norm(x.name) === norm(e.name));
        if (same) errors.push(`${w}: "${e.name}" already exists as ${same.id}. Use ${same.id} instead of declaring it again; if it is a different ${e.type}, give it a distinguishing name.`);
        else if (newNames.has(key)) errors.push(`${w}: "${e.name}" is declared twice. Give different ${e.type}s distinguishing names.`);
        newNames.set(key, ref);
        declared.set(ref, e);
    }
    // A reference is an existing entity id or a ref declared in this reply; never a bare name.
    const typeOf = r => {
        if (typeof r !== 'string' || !r.trim()) return null;
        const k = r.trim();
        if (declared.has(k)) return declared.get(k).type || null;
        return mem.entities.find(x => x.id === k)?.type || null;
    };
    // Wrong-type references get a hint on how to fix them, aimed at the actual field.
    const HINT = {
        'item.entity': 'In an "item" record, "entity" is the item itself and the person who has it goes in "holder". If this change is about a person, make it a "party" record; if it describes a place, make it a "world" record with kind "place".',
        'party.entity': 'In a "party" record, "entity" is the person the record is about. If this change is about an object, make it an "item" record whose "entity" is that object.',
        'holder': '"holder" is the person or place that has the item now.',
        'people': 'Only people can be listed here.',
    };
    const ref = (r, where, types = ENTITY_TYPES, hint = '') => {
        const t = typeOf(r);
        if (!t) errors.push(`${where} "${r}" is not a known entity id or a ref declared in "entities".`);
        else if (!types.includes(t)) {
            const name = declared.get(String(r).trim())?.name || mem.entities.find(x => x.id === r)?.name || r;
            errors.push(`${where} "${r}" (${name}) is a ${t}, but must be ${types.map(x => (x === 'item' ? 'an item' : 'a ' + x)).join(' or ')}.${hint ? ' ' + hint : ''}`);
        }
    };
    const refList = (list, where, types, hint = '') => {
        if (list === undefined) return;
        if (!Array.isArray(list)) { errors.push(`${where} must be an array.`); return; }
        list.forEach((r, k) => ref(r, `${where}[${k}]`, types, hint));
    };
    // v0.6.39: who keeps a promise or pays a debt (by) and who it is owed to (to), only when the
    // messages show it. Lists of people; "to" may be empty (a vow, or a promise made to each other).
    const roles = (c, kind, w) => {
        if (c.by === undefined && c.to === undefined) return;
        if (!TERMS_KINDS.includes(kind)) { errors.push(`${w}.by/.to are only for promises and debts; leave them out for ${kind}.`); return; }
        for (const k of ['by', 'to']) if (c[k] !== undefined && c[k] !== null) {
            if (!Array.isArray(c[k])) errors.push(`${w}.${k} must be a list of person ids (it may be empty).`);
            else refList(c[k], `${w}.${k}`, ['person'], HINT.people);
        }
    };
    if (!Array.isArray(data.scenes) || !data.scenes.length) errors.push('"scenes" must contain at least one scene.');
    let prevStart = chunk.from;
    (Array.isArray(data.scenes) ? data.scenes : []).forEach((s, i) => {
        const w = `scenes[${i}]`;
        if (!plain(s)) { errors.push(`${w} must be an object.`); return; }
        if (!['new', 'continue'].includes(s.scene)) errors.push(`${w}.scene must be "new" or "continue".`);
        if (s.scene === 'continue' && (i > 0 || !open)) errors.push(`${w}: only the first scene may "continue", and only when there is an OPEN SCENE.`);
        if (i === 0 && expectContinue === true && s.scene !== 'continue') errors.push(`${w}: these messages continue the OPEN SCENE, so the first scene must be "continue".`);
        if (i === 0 && expectContinue === false && s.scene === 'continue') errors.push(`${w}: these messages start a new scene, so the first scene must be "new".`);
        if (!str(s.title)) errors.push(`${w}.title is empty.`);
        if (!str(s.outline)) errors.push(`${w}.outline is empty.`);
        if (s.notes !== undefined && typeof s.notes !== 'string') errors.push(`${w}.notes must be a string.`);
        refList(s.who, `${w}.who`);
        if (i > 0) {
            const st = typeof s.start === 'string' ? Number(s.start.replace('#', '')) : s.start;
            if (!Number.isInteger(st) || !inChunk.has(st) || st <= prevStart) errors.push(`${w}.start must be the first message number of this scene, after the previous scene's start.`);
            else prevStart = st;
        }
        if (!Array.isArray(s.points)) errors.push(`${w}.points must be an array.`);
        else s.points.forEach((p, j) => {
            if (!plain(p) || !str(p.text)) { errors.push(`${w}.points[${j}] needs "text".`); return; }
            if (!['change', 'moment'].includes(p.kind)) errors.push(`${w}.points[${j}].kind must be "change" or "moment".`);
            if (typeof p.key !== 'boolean') errors.push(`${w}.points[${j}].key must be true or false.`);
            evidence(p.msgs, `${w}.points[${j}]`);
        });
    });
    // A point belongs to the scene its messages are in.
    if (Array.isArray(data.scenes)) {
        const n = v => (typeof v === 'string' && /^#?\d+$/.test(v.trim()) ? Number(v.replace('#', '')) : v);
        const starts = data.scenes.map((s, i) => (i === 0 ? chunk.from : n(plain(s) ? s.start : undefined)));
        data.scenes.forEach((s, i) => {
            if (!plain(s) || !Array.isArray(s.points) || !Number.isInteger(starts[i])) return;
            const hi = Number.isInteger(starts[i + 1]) ? starts[i + 1] - 1 : chunk.to;
            s.points.forEach((p, j) => {
                const nums = plain(p) && Array.isArray(p.msgs) ? p.msgs.map(n).filter(Number.isInteger) : [];
                if (nums.length && nums.every(m => m < starts[i] || m > hi))
                    errors.push(`scenes[${i}].points[${j}] cites only messages outside this scene (#${starts[i]}-#${hi}). Put the point in the scene where those messages are, and do not write the same point twice.`);
            });
        });
    }
    const hasValue = v => v !== undefined && v !== null && v !== '';
    if (data.changes !== undefined && !Array.isArray(data.changes)) errors.push('"changes" must be an array.');
    for (const [i, c] of (Array.isArray(data.changes) ? data.changes : []).entries()) {
        const w = `changes[${i}]${plain(c) && str(c.text) ? ` ("${str(c.text).slice(0, 60)}")` : ''}`;
        if (!plain(c)) { errors.push(`${w} must be an object.`); continue; }
        if (c.op === 'add') {
            if (!RECORD_TYPES.includes(c.type)) { errors.push(`${w}.type must be party, item, quest or world.`); continue; }
            if (!str(c.text)) errors.push(`${w}.text is empty.`);
            if (c.type === 'party') {
                if (!ASPECTS.includes(c.aspect)) errors.push(`${w}.aspect must be "relation" or "condition".`);
                ref(c.entity, `${w}.entity`, ['person'], HINT['party.entity']);
            }
            if (c.type === 'item') {
                ref(c.entity, `${w}.entity`, ['item'], HINT['item.entity']);
                if (hasValue(c.holder)) ref(c.holder, `${w}.holder`, ['person', 'place'], HINT.holder);
            }
            if (c.type === 'quest') {
                if (!QUEST_KINDS.includes(c.kind)) errors.push(`${w}.kind must be one of ${QUEST_KINDS.join(', ')}.`);
                if (c.status !== undefined && !QUEST_STATUS.includes(c.status)) errors.push(`${w}.status must be open, done or failed.`);
                refList(c.who, `${w}.who`, ['person'], HINT.people);
                if (TERMS_KINDS.includes(c.kind)) checkTerms(c, w, true);
                roles(c, c.kind, w);
            }
            if (c.type !== 'quest' && (c.by !== undefined || c.to !== undefined)) errors.push(`${w}.by/.to are only for promises and debts.`);
            if (c.type !== 'quest' && c.status !== undefined) errors.push(`${w}.status is only for quests.`);
            if (c.type === 'world') {
                if (!WORLD_KINDS.includes(c.kind)) errors.push(`${w}.kind must be one of ${WORLD_KINDS.join(', ')}.`);
                refList(c.knownBy, `${w}.knownBy`, ['person'], HINT.people);
                if (hasValue(c.entity)) ref(c.entity, `${w}.entity`);
            }
            evidence(c.msgs, w);
        } else if (c.op === 'update' || c.op === 'remove') {
            const rec = mem.records.find(r => r.id === c.id);
            if (!rec) { errors.push(`${w}: unknown record id "${c.id}". Only records listed in CURRENT STATE can be updated; describe a new one with "add".`); continue; }
            if (c.op === 'update') {
                if (c.text !== undefined && !str(c.text)) errors.push(`${w}.text is empty.`);
                if (c.status !== undefined && (rec.type !== 'quest' || !QUEST_STATUS.includes(c.status))) errors.push(`${w}.status is only for quests: open, done or failed.`);
                if (c.holder !== undefined && rec.type !== 'item') errors.push(`${w}.holder is only for items.`);
                else if (hasValue(c.holder)) ref(c.holder, `${w}.holder`, ['person', 'place'], HINT.holder);
                if (c.knownBy !== undefined && rec.type !== 'world') errors.push(`${w}.knownBy is only for world records.`);
                else refList(c.knownBy, `${w}.knownBy`, ['person'], HINT.people);
                if (c.back !== undefined && (rec.type !== 'item' || typeof c.back !== 'boolean')) errors.push(`${w}.back is only for items: true or false.`);
                if (c.retire !== undefined && (rec.type !== 'item' || typeof c.retire !== 'boolean')) errors.push(`${w}.retire is only for items: true or false.`);
                if (c.retire === true && c.back === true) errors.push(`${w}: "retire" and "back" cannot both be true.`);
                if (c.by !== undefined || c.to !== undefined) { if (rec.type !== 'quest') errors.push(`${w}.by/.to are only for promises and debts.`); else roles(c, rec.kind, w); }
                if (c.text === undefined && c.status === undefined && c.holder === undefined && c.knownBy === undefined && c.terms === undefined && c.due === undefined && c.back === undefined && c.retire === undefined && c.by === undefined && c.to === undefined && c.mutual === undefined) errors.push(`${w} changes nothing.`);
                if (c.terms !== undefined && c.terms !== null) {
                    if (rec.type !== 'quest' || !TERMS_KINDS.includes(rec.kind)) errors.push(`${w}.terms is only for debts and promises.`);
                    else checkTerms(c, w, false);
                }
            }
            evidence(c.msgs, w);
        } else errors.push(`${w}.op must be add, update or remove.`);
    }
    return errors;
}

// v0.7.5-a1 (user report: the scene never closes although the recorded dates move on): where a reply that passed validation keeps
// one scene across a new story day by its OWN time stamps (see newStoryDay). The times are resolved on a throwaway copy exactly as
// applyResult would; nothing is written. Returns notes for one more request, never a reason to lose the range (see extractChunk).
// v0.7.5-a2 (GPT review of a1): every boundary of a reply is reported at once (P2-2: a continued scene that begins on a new day AND
// runs into another one), and the day before is kept while the time only passes into the small hours, so a morning after them is
// still compared with the evening before (P3: 23:00 → 06:00 → 07:00), in this reply and from the open scene's recorded times.
export function dayBreaks(data, { mem, chunk, expectContinue } = {}) {
    try {
        const scenes = data.scenes, n = v => Number(String(v).replace('#', ''));
        const starts = scenes.map((s, i) => (i === 0 ? chunk.from : n(s.start)));
        const dry = { segs: [] }, tmp = { scenes: [...(mem.scenes || []), dry], timeAnchors: JSON.parse(JSON.stringify(mem.timeAnchors || {})) };
        const open = openScene(mem), out = [], A = tmp.timeAnchors;
        const label = t => formatStoryStamp(t, A, 'en');
        // The stamp the next one is compared with. A step of exactly one day that is not (yet) a new story day keeps the earlier one.
        let base = null;
        const step = t => {
            if (!t || t.certainty === 'unconfirmed' || typeof t.anchor !== 'string' || !A[t.anchor]) return null;
            if (!base) { base = t; return null; }
            if (newStoryDay(base, t, A)) { const was = base; base = t; return was; }
            if (storyDayGap(base, t, A) !== 1) base = t;
            return null;
        };
        const edges = t => [t.start, ...(t.via || []), t.end];
        const cont = scenes[0]?.scene === 'continue' && !!open;
        if (cont) for (const g of open.segs) if (g.time?.mode === 'present') edges(g.time).forEach(step);
        scenes.forEach((s, i) => {
            // v0.7.5-a3 (GPT review of a2, P2-2): a scene that is already new starts its own day count; the night of the scene
            // before it is not carried into it (a new scene from 06:00 to 08:00 on one date is not asked to split at 08:00).
            if (s.scene !== 'continue') base = null;
            const from = starts[i], to = i + 1 < scenes.length ? chunk.indices.filter(m => m < starts[i + 1]).pop() ?? from : chunk.to;
            const seg = { id: `dry${i}`, from, to };
            const time = resolveResultTime(tmp, s._timeParts ? { mode: s.time?.mode || 'present', parts: s._timeParts } : s.time, { chunk, seg, quoteMatches: findQuote });
            if (time) seg.time = time;
            dry.segs.push(seg);
            if (!time || time.mode !== 'present') return;
            const inside = [];
            edges(time).forEach((t, k) => {
                const was = step(t);
                if (!was) return;
                const at = t.evidence?.msg;
                // At the scene's own beginning (its first stamp, or shown at its first message) there is nothing before it to cut off:
                // a continued scene becomes a new one, a new scene is as it should be.
                if (k === 0 || (Number.isInteger(at) && at <= from)) {
                    if (i === 0 && cont && expectContinue !== true && !out.length)
                        out.push(`scenes[0] continues the OPEN SCENE, but by your own time stamps the story is already on a new day when these messages begin at #${from} (${label(was)} → ${label(t)}). A new story day always ends the scene: make it "scene": "new" with its own title.`);
                    return;
                }
                inside.push(`${label(was)} → ${label(t)}${Number.isInteger(at) ? `, shown at #${at}` : ''}`);
            });
            if (inside.length) out.push(`scenes[${i}] (#${from}-#${to}) runs into a new story day by your own time stamps (${inside.join('; ')}). A new story day always ends the scene, even in the same place with the same people: end the scene ("ended": true) before each message where a new day begins, and start another scene there ("scene": "new", "start": <that message number>) with its own title, outline, points and time. Keep every point, change and time stamp of your previous reply; only move them into the scene they belong to.`);
        });
        return out;
    } catch { return []; }
}

// v0.7.5-a3 (GPT review of a2, P2-1): what a reply asked to split must still carry from the first one. Every time stamp that rests on
// a message (its relation, date, clock and days at that message) and every state change (same record shape, with the same text or
// the same message numbers: a reworded text over the same messages is the same change). Points and notes are not compared.
// Returns '' when nothing is missing.
// v0.7.5-a11 (real use: all 18 changes of a first reply counted as lost by a second reply that split as asked; a real model writes
// its reply anew, so neither the words nor the exact set of messages come back): a change of the same record shape is the same
// change when the two share a supporting message (or have the same words). Exact pairs are taken first. `detail`, when given, gets
// what was not matched (for the copy-result report), so a capture says what differed.
export function splitKeeps(first, second, { mem = null, chunk = null, detail = null, save = {} } = {}) {
    try {
        const stamps = d => {
            const out = [];
            for (const sc of d.scenes || []) for (const t of sc._timeParts || [sc.time]) for (const x of [t?.start, ...(t?.via || []), t?.end])
                if (plain(x) && Number.isInteger(Number(x.msg)) && x.relation && x.relation !== 'same')
                    out.push([x.relation, x.date || '', x.clock || '', x.days ?? '', Number(x.msg)].join('|'));
            return out;
        };
        // v0.7.5-a7 (real use): with the messages at hand only the times as they would be saved are compared (below), so the same
        // time written another way ("the next day, 07:39" for "1024-04-14 07:39") is not counted as lost. The raw values are
        // compared only when there is nothing to read them against.
        const have = mem && chunk ? [] : stamps(second);
        const lostTime = mem && chunk ? [] : stamps(first).filter(k => !have.includes(k));
        // v0.7.5-a4 (GPT review of a3, P2-1): the same values are not enough; a stamp that the first reply confirms at a message
        // (its quote really there) must still be confirmed there when the second one is read the way it would be saved.
        if (mem && chunk) {
            const sure = confirmedTimes(second, mem, chunk);
            for (const k of confirmedTimes(first, mem, chunk)) if (!sure.includes(k)) lostTime.push(k);
        }
        // v0.7.5-a7 (real use): a new entity is matched by its type and name, not by the ref each reply invents ("new1" / "new2").
        const refs = d => new Map((d.entities || []).filter(e => plain(e) && typeof e.ref === 'string')
            .map(e => [e.ref.trim(), `new:${e.type}:${String(e.name || '').toLowerCase().replace(/\s+/g, ' ').trim()}`]));
        const named = [refs(first), refs(second)];
        const shapeIn = (c, w) => ['op', 'type', 'id', 'entity', 'holder', 'aspect', 'kind', 'status']
            .map(f => JSON.stringify(['entity', 'holder'].includes(f) && typeof c?.[f] === 'string' ? named[w].get(c[f].trim()) ?? c[f] : c?.[f] ?? null)).join('|');
        const text = c => String(c?.text || '').toLowerCase().replace(/\s+/g, ' ').trim();
        // v0.7.5-a9 (GPT review of a8, P2): evidence is a message number ("3" and "#3" are one) or a segment id kept as it is
        // ("g2" and "g3" are two); turning both into numbers made every segment id the same NaN.
        const ev = m => { const t = String(m ?? '').trim(); return /^#?\d+$/.test(t) ? `#${Number(t.replace('#', ''))}` : t; };
        const msgs = c => JSON.stringify([...new Set((c?.msgs || []).map(ev))].sort());
        // v0.7.5-a4 (GPT review of a3, P2-2): a deadline or the quoted terms the first reply gave must come back the same.
        const due = c => plain(c?.due) ? [normQuote(c.due.expr), Number(String(c.due.msg).replace('#', '')), c.due.days ?? '', c.due.date || ''].join('|') : '';
        const terms = c => plain(c?.terms) ? [Number(String(c.terms.msg).replace('#', '')), normQuote(c.terms.quote)].join('|') : '';
        const kept = (c, x) => (!due(c) || due(x) === due(c)) && (!terms(c) || terms(x) === terms(c));
        const pool = [...(second.changes || [])];
        const share = (c, x) => [...nums(c)].some(m => nums(x).has(m));
        const nums = x => new Set((x?.msgs || []).map(ev));
        const show = (c, w) => `${shapeIn(c, w)} | ${JSON.stringify(c?.msgs ?? null)} | ${String(c?.text ?? '').slice(0, 80)}`;
        // v0.7.5-a8 (GPT review of a7, P2-2): a change about a NEW entity is matched only when the two share a supporting message, so
        // two different new things of the same type and name (a key in each wing) are not taken for one.
        const isNew = (x, w) => ['entity', 'holder'].some(f => typeof x?.[f] === 'string' && named[w].has(x[f].trim()));
        // v0.7.5-a13 (GPT review of a11, P2-2): a shared message is enough only for a change of a record that is already there (an id,
        // or an existing entity): two different new rules over one message are not one rule. A new record keeps the a3 test.
        // v0.7.5-a14 (GPT review of a13, P2): only an update or removal of a record by its id; a NEW record stays new even when it is tied to
        // an existing entity (two different world rules about one place).
        const known = x => (x?.op === 'update' || x?.op === 'remove') && typeof x?.id === 'string' && !!x.id.trim();
        const pairs = (c, x) => shapeIn(x, 1) === shapeIn(c, 0) && (!(isNew(c, 0) || isNew(x, 1)) || share(c, x)) && kept(c, x)
            && (text(x) === text(c) || (msgs(c) !== '[]' && msgs(x) === msgs(c)) || (known(c) && known(x) && share(c, x)));
        // v0.7.5-a11: as many changes as can be paired are paired (one second-reply change for each), so an early pick never takes
        // the only partner of a later one.
        const firsts = (first.changes || []), owner = new Array(pool.length).fill(-1);
        // v0.7.5-a15 (GPT review of a14, P2): changes are applied in order, so what is saved is what was changed last.
        // v0.7.5-a16 (GPT review of a15, two P2): by field, not by change. For each record (update or removal by id) and each item an
        // "add" brings up to date (an existing item, or a new one by type and name), the first reply's last change of a field (status,
        // text, holder, ...) pairs only with the second reply's last change of that field; a removal changes every field.
        // ("open", "done", a new description sent back as "done", "open", the same description would leave a finished quest open.)
        const FIELDS = ['text', 'status', 'holder', 'knownBy', 'terms', 'due', 'back', 'retire', 'by', 'to', 'mutual'];
        const subj = (x, w) => known(x) ? `id:${x.id.trim()}`
            : x?.op === 'add' && x?.type === 'item' && typeof x?.entity === 'string' && x.entity.trim() ? `item:${named[w].get(x.entity.trim()) ?? x.entity.trim()}` : '';
        const sets = x => (x?.op === 'remove' ? FIELDS : FIELDS.filter(f => x?.[f] !== undefined));
        const lastAt = (list, w) => { const m = new Map(); list.forEach((x, k) => { const s = subj(x, w); if (s) for (const f of sets(x)) m.set(`${s}|${f}`, k); }); return m; };
        const lastFirst = lastAt(firsts, 0), lastSecond = lastAt(pool, 1);
        const stays = (c, i, j) => { const s = subj(c, 0); return !s || sets(c).every(f => lastFirst.get(`${s}|${f}`) !== i || lastSecond.get(`${s}|${f}`) === j); };
        const ok = firsts.map((c, i) => pool.map((x, j) => pairs(c, x) && stays(c, i, j)));
        const take = (i, seen) => { for (let j = 0; j < pool.length; j++) if (ok[i][j] && !seen[j]) { seen[j] = true; if (owner[j] < 0 || take(owner[j], seen)) { owner[j] = i; return true; } } return false; };
        const lostList = firsts.filter((c, i) => !take(i, new Array(pool.length).fill(false)));
        const lostChange = lostList.length;
        const unmatched = pool.filter((x, j) => owner[j] < 0);
        // v0.7.5-a18 (GPT review of a16, three P2 after a14 and a15: one item changed by "add" and by its record id, a list such as
        // knownBy put back the other way, two fields that move one saved state such as back and retire): the third finding of the
        // same kind, so the rule is the saved result itself. Both replies are saved on throwaway copies, and every record the first
        // one changes (an existing one by id, an item by what it is) must come out the same in the second; wording is left out.
        const lostState = mem && chunk ? savedStatesLost(first, second, mem, chunk, save) : [];
        if (Array.isArray(detail)) {
            for (const k of lostState) detail.push(`first reply saved state not kept: ${k}`);
            for (const k of lostTime) detail.push(`first reply time not kept: ${k}`);
            for (const c of lostList) detail.push(`first reply change not kept: ${show(c, 0)}`);
            for (const x of lostList.length ? unmatched : []) detail.push(`second reply change unmatched: ${show(x, 1)}`);
        }
        return [lostTime.length ? `time stamps ${lostTime.length}` : '', lostChange ? `changes ${lostChange}` : '', lostState.length ? `saved states ${lostState.length}` : ''].filter(Boolean).join(', ');
    } catch { return 'unreadable'; }
}

// v0.7.5-a18: what a reply would leave in the records, saved on a throwaway copy exactly as applyResult would. Each record that was
// there before is kept by its id, each item record made by the reply by what it is (an existing entity, or a new one by type and
// name); the state is every structured field (status, holder, who knows, roles, mutual, stored or gone, terms, deadline, tracking),
// never the wording. A record the first reply changes, or names by id, must have the same state after the second reply.
// v0.7.5-a19 (GPT review of a17+a18, P2): the copies are saved with the options the real save uses (box mode, quest mode, room), so
// a boxed item the first reply takes out in "auto", or raises a return notice for in "notify", is not the same as one left alone;
// whether a return notice is raised is part of the state (never its time).
function savedStates(data, mem, chunk, save = {}) {
    const known = new Set((mem.entities || []).map(e => e.id)), had = new Set((mem.records || []).map(r => r.id));
    const { mem: m } = applyResult(mem, structuredClone(data), chunk, { room: save.room ?? null, boxMode: save.boxMode, questMode: save.questMode });
    const ent = id => {
        if (typeof id !== 'string' || known.has(id)) return id ?? null;
        const e = m.entities.find(x => x.id === id);
        return e ? `new:${e.type}:${String(e.name || '').toLowerCase().replace(/\s+/g, ' ').trim()}` : id;
    };
    const set = v => [...new Set((Array.isArray(v) ? v : []).map(ent))].sort();
    const state = r => JSON.stringify([r.type, r.kind ?? null, r.status ?? null, ent(r.entity ?? null), ent(r.holder ?? null), set(r.knownBy), set(r.who), set(r.by), set(r.to),
        !!r.mutual, r.stored ? [r.stored.by, r.stored.reason || ''] : null, !!r.gone, r.terms ? [r.terms.msg, r.terms.quote] : null, dueKey(m, r), r.track || '', !!r.returnNotice]);
    const out = new Map();
    for (const id of had) { const r = m.records.find(x => x.id === id); out.set(`id:${id}`, r ? state(r) : 'removed'); }
    for (const r of m.records) if (!had.has(r.id) && r.type === 'item') {
        const k = `item:${ent(r.entity ?? null)}`;
        out.set(k, JSON.stringify([...(out.has(k) ? JSON.parse(out.get(k)) : []), state(r)].sort()));
    }
    return out;
}
function savedStatesLost(first, second, mem, chunk, save = {}) {
    const before = savedStates({ scenes: [], changes: [] }, mem, chunk, save), a = savedStates(first, mem, chunk, save), b = savedStates(second, mem, chunk, save);
    const named = new Set((first.changes || []).map(c => (typeof c?.id === 'string' ? `id:${c.id.trim()}` : '')).filter(Boolean));
    return [...a].filter(([k, v]) => (named.has(k) || v !== before.get(k)) && b.get(k) !== v).map(([k, v]) => `${k} ${v} -> ${b.get(k) ?? 'missing'}`.slice(0, 300));
}

// v0.7.5-a4: the times of a reply as they would be saved, on a throwaway copy (as in dayBreaks): each stamp confirmed from a message's
// own words ("explicit"; a "same" that only inherits says nothing new), as "#msg date-and-clock". Nothing is written.
// v0.7.5-a5 (GPT review of a4): a quoted "two days later" ("advance") is kept as "linked" but rests on the message too (P2-1), and
// present or flashback is part of the key (P2-2: the same date told as a flashback leaves the present behind).
// v0.7.5-a6 (GPT review of a5): not by kind any more. Every stamp saved with its message's own words behind it (verified and not
// unconfirmed: a dated or clocked "same", an "advance", an "explicit", a "jump") is compared; only a bare "same" that inherits
// without a quote is left out. A quoted "same" that adds nothing new is counted too: dropping it saves the first reply, nothing lost.
// v0.7.5-a8 (GPT review of a7, P2-1): the key leaves out a date the user linked to an undated reference, so a date the message
// gives ("1024-04-15") and a day counted on that link ("the next day") are not the same: moving the link moves only the second.
const unlinked = anchors => Object.fromEntries(Object.entries(anchors).map(([k, a]) => { const { link, ...rest } = a || {}; return [k, rest]; }));
function confirmedTimes(data, mem, chunk) {
    const scenes = data?.scenes || [], n = v => Number(String(v).replace('#', ''));
    const starts = scenes.map((s, i) => (i === 0 ? chunk.from : n(s.start)));
    const dry = { segs: [] }, tmp = { scenes: [...(mem.scenes || []), dry], timeAnchors: JSON.parse(JSON.stringify(mem.timeAnchors || {})) };
    const out = [];
    scenes.forEach((s, i) => {
        const from = starts[i], to = i + 1 < scenes.length ? chunk.indices.filter(m => m < starts[i + 1]).pop() ?? from : chunk.to;
        const seg = { id: `dry${i}`, from, to };
        const time = resolveResultTime(tmp, s._timeParts ? { mode: s.time?.mode || 'present', parts: s._timeParts } : s.time, { chunk, seg, quoteMatches: findQuote });
        if (time) seg.time = time;
        dry.segs.push(seg);
        if (!time) return;
        for (const t of [time.start, ...(time.via || []), time.end])
            if (t && t.certainty !== 'unconfirmed' && t.verified && Number.isInteger(t.evidence?.msg) && tmp.timeAnchors[t.anchor])
                out.push(`${time.mode} #${t.evidence.msg} ${formatStoryStamp({ ...t, period: '' }, unlinked(tmp.timeAnchors), 'en')}`);
    });
    return [...new Set(out)];
}

// ───────── scene boundaries (automatic collection, step 1) ─────────

// Checks the boundary reply against the messages actually sent and works out what may be saved:
// only scenes whose end is confirmed by the start of a following scene.
export function validateBoundary(data, { indices, hasOpen }) {
    const errors = [];
    const sent = new Set(indices);
    const num = v => (typeof v === 'string' && /^#?\d+$/.test(v.trim()) ? Number(v.replace('#', '')) : v);
    if (!plain(data)) return { errors: ['The reply must be one JSON object.'], plan: null };
    if (typeof data.continues_open_scene !== 'boolean') errors.push('"continues_open_scene" must be true or false.');
    else if (data.continues_open_scene && !hasOpen) errors.push('"continues_open_scene" must be false: there is no open scene.');
    if (!Array.isArray(data.scenes) || !data.scenes.length) errors.push('"scenes" must list at least one scene.');
    let prev = -Infinity;
    const scenes = (Array.isArray(data.scenes) ? data.scenes : []).map((s, i) => {
        const w = `scenes[${i}]`;
        if (!plain(s)) { errors.push(`${w} must be an object.`); return null; }
        const start = num(s.start);
        if (!Number.isInteger(start) || !sent.has(start)) errors.push(`${w}.start must be a message number from NEW MESSAGES (#${indices[0]}-#${indices[indices.length - 1]}).`);
        else if (start <= prev) errors.push(`${w}.start must come after the previous scene's start.`);
        else prev = start;
        if (i === 0 && start !== indices[0]) errors.push(`${w}.start must be #${indices[0]}, the first new message.`);
        if (typeof s.ended !== 'boolean') errors.push(`${w}.ended must be true or false.`);
        return { start, ended: s.ended === true };
    });
    if (errors.length) return { errors, plan: null };
    // A scene counts as finished only when it says so AND a later scene has started.
    let k = 0;
    while (k < scenes.length - 1 && scenes[k].ended) k++;
    const boundary = k > 0 ? indices.filter(n => n < scenes[k].start).pop() : null;
    return {
        errors: [],
        plan: { continuesOpen: data.continues_open_scene, closeOpen: hasOpen && !data.continues_open_scene,
            finished: k, boundary: boundary ?? null, scenes },
    };
}

// Text fields that are injected must be English. Names and aliases are exempt.
export function resultLanguageIssues(data) {
    const out = [];
    const check = (v, where) => { if (typeof v === 'string' && mostlyNonEnglish(v)) out.push(where); };
    (data?.scenes || []).forEach((s, i) => {
        if (!plain(s)) return;
        check(s.title, `scenes[${i}].title`); check(s.where, `scenes[${i}].where`);
        check(s.outline, `scenes[${i}].outline`); check(s.notes, `scenes[${i}].notes`);
        (Array.isArray(s.points) ? s.points : []).forEach((p, j) => check(p?.text, `scenes[${i}].points[${j}]`));
    });
    (Array.isArray(data?.changes) ? data.changes : []).forEach((c, i) => check(c?.text, `changes[${i}].text`));
    return out;
}

// ───────── applying a result ─────────

function numEvidence(msgs) {
    return (msgs || []).map(m => (typeof m === 'string' && /^#?\d+$/.test(m.trim()) ? Number(m.replace('#', '')) : m));
}
// ───────── quest tracking (v0.6.39) ─────────
// `track`: absent = tracked, 'pending' = found, waiting for the user, 'declined' = the user chose not to
// track it. This is about the management list only: story status (open/done/failed) keeps updating.
const QUEST_STOP = new Set('the a an and or to of in on at for with by from is are was be will his her their its they them he she it that this into about after before then than when'.split(' '));
function questWords(text) {
    return new Set(String(text || '').toLowerCase().replace(/[^a-z0-9\u00c0-\uffff\s]/g, ' ').split(/\s+/).filter(w => w.length > 2 && !QUEST_STOP.has(w)));
}
// The same thread written in other words: same kind, most of the shorter text's words shared.
export function sameQuest(a, b) {
    if (a.kind !== b.kind) return false;
    const x = questWords(a.text), y = questWords(b.text);
    if (!x.size || !y.size) return false;
    let shared = 0;
    for (const w of x) if (y.has(w)) shared++;
    return shared / Math.min(x.size, y.size) >= 0.75 && shared / Math.max(x.size, y.size) >= 0.5;
}
// v0.6.40: words only find a possible twin. It is the same thread only when nothing else tells them
// apart: the people, who keeps it / to whom, the quoted terms and the deadline. When unsure, the
// new one is shown (as found or new) instead of being hidden.
const sameSet = (a, b) => { const x = [...new Set(a || [])].sort(), y = [...new Set(b || [])].sort(); return x.length === y.length && x.every((v, i) => v === y[i]); };
// v0.6.41: what a deadline means, not where it was quoted: the story day it falls on when that can be
// placed (a calendar date, or a day of the story's time reference), else the date words, else the
// deadline words. Saying the same date again, or "tomorrow" again on the same day, is no change.
export function dueKey(mem, r) {
    const d = r?.due; if (!d) return '';
    // v0.6.42: a stated calendar date is that date whether or not the part's story day was known.
    const ymd = String(d.date || '').match(/\d{4}-\d{2}-\d{2}/)?.[0], fixed = ymd ? isoDay(ymd) : null;
    if (fixed !== null && !d.manual) return `iso:${fixed}`;
    const at = dueStamp(mem, r);
    if (at) return at.iso !== undefined && at.iso !== null ? `iso:${at.iso}` : `day:${at.anchor}:${at.day}`;
    if (d.date) return `date:${squash(d.date)}`;
    return `words:${squash(d.expr)}:${d.days ?? ''}`;
}
const squash = t => String(t || '').toLowerCase().replace(/[\s"'“”‘’.,!?…~·:;()\[\]-]+/g, '');
// The same terms: the same words, or a shorter or longer cut of the same sentence. v0.6.42: a cut
// counts only when the LONGER quote is in both originals (old and new context); words that were
// not there before ("…if you pay ten coins") are new terms.
function sameTerms(a, b) {
    if (!a?.quote || !b?.quote) return !a?.quote === !b?.quote;
    const x = squash(a.quote), y = squash(b.quote);
    if (x === y) return true;
    if (!x || !y || !(x.includes(y) || y.includes(x))) return false;
    const long = x.length >= y.length ? x : y;
    const inA = squash(a.context || a.quote).includes(long), inB = squash(b.context || b.quote).includes(long);
    return inA && inB;
}
function sameThread(mem, a, b) {
    return sameQuest(a, b) && sameSet(a.who, b.who) && sameSet(a.by, b.by) && sameSet(a.to, b.to) && !!a.mutual === !!b.mutual
        && sameTerms(a.terms, b.terms) && dueKey(mem, a) === dueKey(mem, b);
}
function declinedTwin(mem, r) {
    return mem.records.find(x => x !== r && x.type === 'quest' && x.track === 'declined' && sameThread(mem, x, r)) || null;
}
export function questTracked(r) { return r.type !== 'quest' || r.track !== 'declined' && r.track !== 'pending'; }
// v0.6.38: the order records were last added or changed in. `seq` grows with every add/update, so the
// newest relation/condition of a person is the one changed last, not the one last in the array (an
// update leaves a record where it was). Records without seq (older saves) count as 0, array order next.
function setRoles(r, c, resolve) {
    if (!TERMS_KINDS.includes(r.kind)) return;
    // v0.6.40: "to each other" only when the messages say so (mutual), never from the number of people.
    if (c.mutual === true) r.mutual = true;
    else if (c.mutual === false || (Array.isArray(c.to) && c.to.length)) delete r.mutual;
    for (const k of ['by', 'to']) if (Array.isArray(c[k])) {
        const list = uniq(c[k].map(resolve).filter(Boolean));
        if (list.length) r[k] = list; else delete r[k];
    }
}
function stamp(mem, r) { r.seq = mem.records.reduce((m, x) => Math.max(m, x.seq || 0), 0) + 1; }
export function newestParty(mem, entity, aspect) {
    let best = null, bi = -1;
    mem.records.forEach((r, i) => {
        if (r.type !== 'party' || r.entity !== entity || (aspect && r.aspect !== aspect)) return;
        if (!best || (r.seq || 0) > (best.seq || 0) || ((r.seq || 0) === (best.seq || 0) && i > bi)) { best = r; bi = i; }
    });
    return best;
}
export function applyResult(mem, data, chunk, { close = false, room = null, boxMode = 'manual', questMode = 'auto' } = {}) {
    const next = clone(upgradeEvidence(mem));
    const refs = new Map();
    for (const e of data.entities || []) {
        if (str(e.id)) {
            const ex = next.entities.find(x => x.id === e.id);
            if (ex) ex.aliases = uniq([...(ex.aliases || []), ...strList(e.aliases)]).filter(a => norm(a) !== norm(ex.name));
            continue;
        }
        // A declared ref is always a new entity. Shared aliases are fine (two different
        // compasses can both be "나침반"); sameness is only ever stated by using an existing id.
        const name = str(e.name);
        const ent = { id: takeId(next, 'e'), type: e.type, name, aliases: uniq(strList(e.aliases).filter(a => norm(a) !== norm(name))) };
        next.entities.push(ent);
        refs.set(str(e.ref), ent.id);
    }
    const resolve = r => {
        if (typeof r !== 'string' || !r.trim()) return null;
        const k = r.trim();
        if (refs.has(k)) return refs.get(k);
        return next.entities.some(x => x.id === k) ? k : null;
    };
    // Scenes: first one starts at the chunk start; later ones at their "start".
    const scenes = data.scenes;
    const starts = scenes.map((s, i) => (i === 0 ? chunk.from : Number(String(s.start).replace('#', ''))));
    const segIds = [];
    const segRanges = [];
    let current = openScene(next);
    scenes.forEach((s, i) => {
        const from = starts[i];
        const to = i + 1 < scenes.length ? chunk.indices.filter(n => n < starts[i + 1]).pop() ?? from : chunk.to;
        const seg = {
            id: takeId(next, 'g'), from, to,
            outline: str(s.outline), ...(s.outlinePending ? { outlinePending: true } : {}),
            points: s.points.map(p => ({ text: str(p.text), kind: p.kind, key: p.key === true, msgs: numEvidence(p.msgs), ...(cleanLootSources(p.loot).length ? { loot: cleanLootSources(p.loot), keyUser: true } : {}) })),
            notes: str(s.notes),
        };
        const time = resolveResultTime(next, s._timeParts ? { mode: s.time?.mode || 'present', parts: s._timeParts } : s.time, { chunk, seg, room, quoteMatches: findQuote });
        if (time) seg.time = time;
        segIds.push(seg.id); segRanges.push(seg);
        const who = uniq(strList(s.who).map(resolve).filter(Boolean));
        if (s.scene === 'continue' && current && i === 0) {
            current.segs.push(seg);
            if (current.titlePending && !current.titleUser && !s.titlePending && str(s.title)) { current.title = str(s.title); delete current.titlePending; delete current.koTitle; }
            delete current.external;
            // The scene keeps the title it started with; a later part does not rename it.
            if (str(s.where)) current.where = str(s.where);
            current.who = uniq([...current.who, ...who]);
            if (s.star === true) current.star = true;
        } else {
            if (current) current.status = 'closed';
            current = { id: takeId(next, 's'), title: str(s.title), where: str(s.where), who, status: 'open',
                star: s.star === true, pin: false, ...(s.titlePending ? { titlePending: true } : {}), segs: [seg] };
            next.scenes.push(current);
        }
        const last = i === scenes.length - 1;
        current.status = !last || close || s.ended === true ? 'closed' : 'open';
    });
    const segFor = msgs => {
        for (const m of msgs) {
            if (Number.isInteger(m)) { const g = segRanges.find(x => m >= x.from && m <= x.to); if (g) return g.id; }
            if (isSegRef(m)) return m.trim();
        }
        return segIds[segIds.length - 1];
    };
    const questSource = msgs => {
        const segs = uniq(msgs.map(m => Number.isInteger(m)
            ? segRanges.find(g => m >= g.from && m <= g.to)?.id
            : isSegRef(m) ? m : null).filter(Boolean));
        return segs.length ? { room, segs, msgs: [...msgs] } : null;
    };
    for (const c of data.changes || []) {
        const msgs = numEvidence(c.msgs);
        const src = segFor(msgs);
        const liveItem = c.op === 'add' && c.type === 'item' && resolve(c.entity)
            ? [...next.records].reverse().find(x => x.type === 'item' && !x.stored && !x.gone && x.entity === resolve(c.entity)) : null;
        if (liveItem) {
            // v0.6.96: the same item already in the current state: that record is brought up to date (description, holder,
            // evidence) instead of a second record being added. Records doubled before are left for the user to remove.
            const r = liveItem;
            if (str(c.text) && str(c.text) !== r.text) { r.text = str(c.text); delete r.ko; }
            if (c.holder !== undefined) r.holder = resolve(c.holder);
            r.src = uniq([...(r.src || []), src]); r.msgs = uniq([...(r.msgs || []), ...msgs]).slice(-12);
            stamp(next, r);
        } else if (c.op === 'add' && c.type === 'item' && resolve(c.entity) && next.records.some(x => x.type === 'item' && (x.stored || x.gone) && x.entity === resolve(c.entity))) {
            // The same item, in the storage box or gone: update that record rather than add a second one.
            const r = next.records.find(x => x.type === 'item' && (x.stored || x.gone) && x.entity === resolve(c.entity));
            if (str(c.text)) { r.text = str(c.text); delete r.ko; }
            if (c.holder !== undefined) r.holder = resolve(c.holder);
            // v0.6.41: updates that record; whether it comes back is "back": true alone, for a lost or
            // used-up item as for a put-away scene prop ("still not found" must not bring it back).
            touchItem(r, c.back === true, boxMode);
            r.src = uniq([...(r.src || []), src]); r.msgs = uniq([...(r.msgs || []), ...msgs]).slice(-12);
            stamp(next, r);
        } else if (c.op === 'add') {
            const r = { id: takeId(next, 'r'), type: c.type, text: str(c.text), src: [src], msgs, pin: false, evidenceVersion: 1 };
            if (c.type === 'party') { r.entity = resolve(c.entity); r.aspect = c.aspect; }
            if (c.type === 'item') { r.entity = resolve(c.entity); r.holder = resolve(c.holder); }
            if (c.type === 'quest') {
                r.kind = c.kind; r.status = QUEST_STATUS.includes(c.status) ? c.status : 'open'; r.who = uniq(strList(c.who).map(resolve).filter(Boolean));
                setRoles(r, c, resolve);
                r.questEvents = { created: questSource(msgs) };
                if (r.status !== 'open' && r.questEvents.created) r.questEvents.resolved = { ...clone(r.questEvents.created), status: r.status };
                const t = TERMS_KINDS.includes(c.kind) ? termsOf(c, chunk) : null;
                if (t) r.terms = t;
                const due = TERMS_KINDS.includes(c.kind) ? resolveDueClaim(c.due, { chunk, room, segOf: n => segFor([n]) }) : undefined;
                if (due) r.due = due;
                // v0.6.39: a quest like one the user chose not to track stays untracked; otherwise in
                // "confirm" mode a new quest waits for the user. Neither changes the story itself.
                const twin = declinedTwin(next, r);
                if (twin) { r.track = 'declined'; r.autoDeclined = twin.id; }
                else if (questMode === 'confirm') r.track = 'pending';
            }
            if (c.type === 'world') { r.kind = c.kind; r.knownBy = uniq(strList(c.knownBy).map(resolve).filter(Boolean)); if (c.entity) r.entity = resolve(c.entity); }
            stamp(next, r);
            next.records.push(r);
        } else if (c.op === 'update') {
            const r = next.records.find(x => x.id === c.id);
            const condBefore = { terms: r.terms ? clone(r.terms) : null, due: dueKey(next, r) };
            if (str(c.text) && str(c.text) !== r.text) { r.text = str(c.text); delete r.ko; }
            if (c.status !== undefined) {
                if (r.type === 'quest' && r.status !== c.status) {
                    r.questEvents ||= {};
                    delete r.questEvents.resolved;
                    const at = questSource(msgs);
                    if (c.status !== 'open' && at) r.questEvents.resolved = { ...at, status: c.status };
                }
                r.status = c.status;
            }
            if (c.holder !== undefined) r.holder = resolve(c.holder);
            if (Array.isArray(c.knownBy)) r.knownBy = uniq(c.knownBy.map(resolve).filter(Boolean));
            // New terms only when given; a status change keeps the original terms.
            if (r.type === 'quest' && TERMS_KINDS.includes(r.kind) && c.terms) { const t = termsOf(c, chunk); if (t) r.terms = t; }
            // A new deadline replaces an AI-read one, never one the user set.
            if (r.type === 'quest' && TERMS_KINDS.includes(r.kind) && c.due && !r.due?.manual) { const due = resolveDueClaim(c.due, { chunk, room, segOf: n => segFor([n]) }); if (due) r.due = due; }
            if (r.type === 'quest') setRoles(r, c, resolve);
            // Terms or a deadline that really changed make an untracked promise or debt a candidate
            // again (v0.6.40: compared after they were checked and applied; a re-quote changes nothing).
            if (r.type === 'quest' && r.track === 'declined' && TERMS_KINDS.includes(r.kind)
                && (!sameTerms(condBefore.terms, r.terms) || dueKey(next, r) !== condBefore.due)) { r.track = 'pending'; delete r.autoDeclined; }
            if (r.type === 'item') touchItem(r, c.back === true, boxMode);
            // v0.6.40: a scene prop that needs no more following goes to the box as "정리됨" with its last
            // state. Not for the user's own box, a pinned item or one the user added by hand.
            if (r.type === 'item' && c.retire === true && c.back !== true && !r.stored && !r.pin && !r.manual) r.stored = { by: 'story', at: Date.now(), reason: 'retired' };
            r.src = uniq([...(r.src || []), src]);
            r.msgs = uniq([...(r.msgs || []), ...msgs]).slice(-12);
            stamp(next, r);
        } else if (c.op === 'remove') {
            const r = next.records.find(x => x.id === c.id);
            if (r?.type === 'item') {
                // An item that leaves the story goes to the storage box with its last known state; it is
                // never brought back as usable. Without a stated final state it is only marked gone.
                if (str(c.text)) { r.text = str(c.text); delete r.ko; }
                // The user's own choice to keep it in the box is never overwritten by the story.
                r.gone = true; if (r.stored?.by !== 'user') r.stored = { by: 'story', at: Date.now() };
                r.src = uniq([...(r.src || []), src]); r.msgs = uniq([...(r.msgs || []), ...msgs]).slice(-12);
            } else next.records = next.records.filter(x => x.id !== c.id);
        }
    }
    normalizeRecordNames(next);
    refreshProvisionalOutlines(next);
    return { mem: next, segIds };
}

// The box (r.stored: where the user or the story put it) and the item's own state (r.gone) are kept
// apart. Only a stated return ("back": found, repaired, given back) ends "gone"; a mere mention only
// updates the record. An item the story had boxed comes out when it returns; one the user boxed
// stays in the box until the user takes it out, marked as updated.
// v0.6.36: what happens to an item the USER boxed when the story uses it again depends on the box
// mode: 'manual' only updates it, 'notify' also raises a return notice (shown once after the save),
// 'auto' takes it out. A locked item (🔒) always stays and never raises a notice.
function touchItem(r, back, boxMode = 'manual') {
    if (back) { delete r.gone; if (r.stored?.by === 'story') delete r.stored; }
    if (r.stored?.by !== 'user') return;
    r.storedUpdated = true;
    if (!back || r.stored.lock) return;
    if (boxMode === 'auto') { delete r.stored; delete r.storedUpdated; delete r.returnNotice; }
    else if (boxMode === 'notify') r.returnNotice = { at: Date.now() };
}

// Closing the open scene without new messages.
export function closeOpenScene(mem) {
    const next = clone(mem);
    const open = openScene(next);
    if (open) open.status = 'closed';
    return next;
}

// ───────── history (diffs) and rollback ─────────

const COLLECTIONS = ['scenes', 'entities', 'records'];
export function memDiff(before, after) {
    const changes = [], orderBefore = {}, orderAfter = {};
    for (const kind of COLLECTIONS) {
        const a = new Map(before[kind].map(e => [e.id, e])), b = new Map(after[kind].map(e => [e.id, e]));
        orderBefore[kind] = [...a.keys()]; orderAfter[kind] = [...b.keys()];
        for (const id of new Set([...a.keys(), ...b.keys()])) {
            if (JSON.stringify(a.get(id)) !== JSON.stringify(b.get(id))) changes.push({ kind, id, before: a.has(id) ? clone(a.get(id)) : null, after: b.has(id) ? clone(b.get(id)) : null });
        }
    }
    return { changes, orderBefore, orderAfter, nextBefore: clone(before.next), nextAfter: clone(after.next),
        ...((before.timeAnchors || after.timeAnchors) ? { timeAnchorsBefore: before.timeAnchors ? clone(before.timeAnchors) : null, timeAnchorsAfter: after.timeAnchors ? clone(after.timeAnchors) : null } : {}) };
}
export function applyDiff(mem, diff, backwards = false) {
    const out = clone(mem);
    for (const kind of COLLECTIONS) {
        const map = new Map(out[kind].map(e => [e.id, e]));
        for (const c of diff.changes) {
            if (c.kind !== kind) continue;
            const v = backwards ? c.before : c.after;
            if (v) map.set(c.id, clone(v)); else map.delete(c.id);
        }
        const order = (backwards ? diff.orderBefore : diff.orderAfter)[kind];
        out[kind] = [...order.filter(id => map.has(id)).map(id => map.get(id)), ...[...map.values()].filter(e => !order.includes(e.id))];
    }
    out.next = clone(backwards ? diff.nextBefore : diff.nextAfter);
    if ('timeAnchorsBefore' in diff) { const anchors = backwards ? diff.timeAnchorsBefore : diff.timeAnchorsAfter; if (anchors) out.timeAnchors = clone(anchors); else delete out.timeAnchors; }
    out.evidenceVersion = 0;
    normalizeRecordNames(out);
    refreshProvisionalOutlines(out);
    return upgradeEvidence(out);
}
// st: { mem, lastIndex, history, floor }
export function pushHistory(st, before, after, meta = {}) {
    st.history ||= [];
    st.history.push({ kind: meta.kind || 'edit', from: meta.from ?? null, to: meta.to ?? null, at: meta.at || Date.now(), ...(meta.run ? { run: meta.run } : {}), diff: memDiff(before, after) });
    while (st.history.length > 1 && JSON.stringify(st.history).length > HISTORY_BYTES) {
        const old = st.history.shift();
        if (old.kind === 'summary') st.floor = Math.max(st.floor ?? -1, old.to);
    }
}
// Undo every summary from the one covering messageIndex onward (and edits made after it).
export function rollbackFrom(st, messageIndex) {
    if (messageIndex <= (st.floor ?? -1)) return false;
    const i = st.history.findIndex(h => h.kind === 'summary' && h.to >= messageIndex);
    if (i < 0) return false;
    const before = st.mem;
    for (let k = st.history.length - 1; k >= i; k--) st.mem = applyDiff(st.mem, st.history[k].diff, true);
    const from = st.history[i].from;
    st.history.splice(i);
    st.lastIndex = from - 1;
    const queue = restoreLostLoot(st.lootQueue, before, st.mem, { room: st.roomKey, hashes: st.hashes, fallback: st.undo?.lootQueue });
    if (st.lootQueue || queue.length) st.lootQueue = queue;
    return true;
}

// ───────── recall ─────────

const STOP = new Set('that this with from have were they them their there what when where which while would could should about into your just like then than been only also some will over back down here very more much even still after before because'.split(' '));
// Content words (4+ letters) and numbers such as scores or times ("1.5", "3-2").
function words(text) {
    const t = norm(text);
    const nums = (t.match(/\d+(?:[.:\-–]\d+)+|\d{2,}/g) || []);
    return uniq([...t.split(/[^a-z0-9']+/).filter(w => w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w)), ...nums]);
}
function sceneText(s) {
    return norm([s.title, s.where, sceneOutlineText(s), ...s.segs.flatMap(g => [g.notes, ...g.points.map(p => p.text)])].join(' '));
}
// ───────── duplicates ─────────

const plainText = t => norm(t).replace(/[^a-z0-9ㄱ-힝\s]/g, ' ').replace(/\s+/g, ' ').trim();
// 'exact': the point is already contained, as written, in its scene's outline.
// 'near': most of its content words are in the outline (shown as a candidate only).
export function dupState(scene, p) {
    const confirmed = { ...scene, segs: scene.segs.filter(g => !g.outlinePending) };
    const outline = plainText(sceneOutlineText(confirmed)), text = plainText(p.text);
    if (!text) return null;
    if (outline.includes(text)) return 'exact';
    const pw = words(p.text);
    if (pw.length < 3) return null;
    const ow = new Set(words(sceneOutlineText(confirmed)));
    return pw.filter(w => ow.has(w)).length / pw.length >= 0.75 ? 'near' : null;
}
// Points that go into the injection with their scene: key points, minus exact duplicates of the
// outline (never a point the user marked ● themselves). Stored choices are not changed.
export const injectedPoints = s => s.segs.flatMap(g => g.points)
    .filter(p => !p.pin && pointInjected(p) && !(p.keyUser !== true && dupState(s, p) === 'exact'));

// ───────── recall units ─────────

// Everything of a scene that the injection did not carry, in small units: points and note sentences
// (and the outline, if only a line or the title went in).
export function recallUnits(s, form) {
    const units = [];
    if (form !== 'full' && form !== 'outline') units.push({ kind: 'outline', text: sceneOutlineText(s) });
    const shown = new Set(form === 'full' ? injectedPoints(s) : []);
    for (const g of s.segs) {
        for (const p of g.points) if (!shown.has(p)) units.push({ kind: 'point', text: p.text, seg: g.id });
        for (const sentence of String(g.notes || '').split(/(?<=[.!?])\s+/).map(x => x.trim()).filter(x => x.length > 12)) units.push({ kind: 'note', text: sentence, seg: g.id });
    }
    return units;
}
// Scenes whose left-out material matches the latest messages, with each unit scored. Recent scenes
// are included: anything not actually injected can be recalled.
export function recallScenes(mem, query, formOf = () => 'none', max = 2, ignoreNames = []) {
    const mentioned = mentionedEntities(mem, query);
    // The character and the persona are in nearly every message; their names point at nothing in particular.
    const ignore = new Set(ignoreNames.map(norm).filter(Boolean));
    for (const id of [...mentioned.keys()]) {
        const ent = mem.entities.find(e => e.id === id);
        if (ent && entityTerms(ent).some(t => ignore.has(t))) mentioned.delete(id);
    }
    // Names present in most scenes (the main pair) say nothing about which scene is relevant.
    const n = mem.scenes.length;
    if (n >= 4) {
        for (const id of [...mentioned.keys()]) {
            const ent = mem.entities.find(e => e.id === id);
            const df = mem.scenes.filter(s => s.who.includes(id) || entityTerms(ent).some(t => termIn(sceneText(s), t))).length;
            if (df / n > 0.5) mentioned.delete(id);
        }
    }
    const ignoreWords = new Set([...ignore].flatMap(t => t.split(/\s+/)));
    const qWords = words(query).filter(w => !ignoreWords.has(w));
    const terms = [...mentioned.entries()].map(([id, term]) => ({ term, ent: mem.entities.find(e => e.id === id) }));
    const scoreText = t => {
        const x = norm(t), hits = [];
        let sc = 0;
        for (const { term, ent } of terms) if (entityTerms(ent).some(tt => termIn(x, tt))) { sc += 2; hits.push(`${term}→${ent.name}`); }
        const overlap = qWords.filter(w => x.includes(w));
        sc += overlap.length * 0.7;
        return { sc, hits, overlap };
    };
    const scored = [];
    for (const s of mem.scenes) {
        const form = formOf(s);
        const units = recallUnits(s, form);
        if (!units.length) continue;
        const all = scoreText([...(form === 'none' ? [s.title, s.where] : []), ...units.map(u => u.text)].join(' '));
        // Three shared content words (or a name plus one) are needed for the scene to qualify.
        if (all.sc < 2 || (!all.hits.length && all.overlap.length < 3)) continue;
        const reasons = [...new Set(all.hits)];
        if (all.overlap.length) reasons.push(`words: ${all.overlap.slice(0, 4).join(', ')}`);
        for (const u of units) u.score = scoreText(u.text).sc;
        scored.push({ scene: s, score: all.sc, reasons, form, units });
    }
    scored.sort((a, b) => b.score - a.score || b.scene.segs[0].from - a.scene.segs[0].from);
    return scored.slice(0, max);
}

// ───────── injection ─────────

const firstSentence = t => (String(t).match(/^.*?[.!?](\s|$)/)?.[0] || String(t)).trim();
// Scene times are written once in the head; parts carry only what changed (see compactSceneTimes).
function sceneHead(s, anchors = {}) { const time = compactSceneTimes(s, anchors).head; return `${s.title}${s.where ? ` (${s.where})` : ''}${s.star ? ' ★' : ''}${time ? ` [${time}]` : ''}`; }
const progress = s => (s.status === 'open' ? ' [in progress]' : '');
const timedOutline = (s, anchors) => {
    if (!s.segs.some(g => g.time)) return sceneOutlineText(s);
    const { labels } = compactSceneTimes(s, anchors);
    return s.segs.map(g => `${labels.has(g.id) ? '[' + labels.get(g.id) + '] ' : ''}${g.outline || ''}`).map(x => x.trim()).filter(Boolean).join(' ');
};
// The short outline: first sentence of the first part, plus that of the last part when it differs.
// Not a new summary; the last part may still be in progress, which the head says.
export function shortOutline(s) {
    const parts = s.segs.filter(g => String(g.outline || '').trim());
    if (!parts.length) return firstSentence(sceneOutlineText(s));
    const a = firstSentence(parts[0].outline), b = parts.length > 1 ? firstSentence(parts[parts.length - 1].outline) : '';
    return b && plainText(b) !== plainText(a) ? `${a} … ${b}` : a;
}
export function sceneFull(s, anchors = {}) {
    const outline = plainText(sceneOutlineText(s));
    const pts = injectedPoints(s).filter(p => !s.segs.some(g => g.outlinePending) || !outline.includes(plainText(p.text))).map(p => `  • ${p.text}`);
    return [`- ${sceneHead(s, anchors)}${progress(s)}: ${timedOutline(s, anchors)}`, ...pts].join('\n');
}
export function sceneOutline(s, anchors = {}) { return `- ${sceneHead(s, anchors)}${progress(s)}: ${timedOutline(s, anchors)}`; }
export function sceneOneLiner(s, anchors = {}) { return `- ${sceneHead(s, anchors)}${progress(s)}: ${shortOutline(s)}`; }

export const INJECT_HEADER = '[SavePoint memory: past records of this story. Do not repeat completed actions; carry forward their results and any ongoing states. Item states are background for continuity: something being left over is no reason to keep bringing it up, using, eating or tidying it. The latest messages always take priority.]';

export function buildInjection(mem, opts = {}) {
    const budget = Math.max(300, opts.budget ?? 6000);
    const titleCap = Math.max(0, opts.titleCap ?? 600);
    const share = opts.share || { state: 0.35, journal: 0.5, recall: 0.15 };
    const recentN = opts.recentScenes ?? 3;
    const query = opts.query || '';
    const empty = { text: '', tokens: 0, recalled: [], omittedScenes: 0, pinOverflow: false, pinMissing: 0, used: { state: 0, journal: 0, recall: 0, titles: 0 } };
    if (!mem.scenes.length && !mem.records.length) return empty;

    const mentioned = mentionedEntities(mem, query);
    const open = openScene(mem);
    const hot = new Set(mentioned.keys());
    for (const id of open?.who || []) hot.add(id);
    const recentScenes = mem.scenes.slice(-recentN);
    for (const sc of recentScenes) for (const id of sc.who) hot.add(id);

    const items = [];
    const recPriority = r => {
        if (r.pin) return 2;
        if (r.type === 'quest' && r.status === 'open') return 1;
        if (recordEntities(r).some(id => hot.has(id))) return 1;
        if (r.type === 'quest') return 8;
        return 6;
    };
    // Items in the 📦 storage box are never given to the roleplay model.
    // v0.6.36: a person on standby gives their relation/condition records only when they take part
    // again (in the open or a recent scene: all of them) or are named in the latest messages (only the
    // newest one); an excluded person gives none. ⚓ pinned records always go in.
    const appear = new Set([...(open?.who || []), ...recentScenes.flatMap(sc => sc.who)]);
    const modeOf = id => mem.entities.find(e => e.id === id)?.standby;
    const newestOf = new Map();
    for (const r of mem.records) if (r.type === 'party' && !newestOf.has(r.entity)) newestOf.set(r.entity, newestParty(mem, r.entity));
    const partyIn = r => {
        const mode = r.type === 'party' && !r.pin ? modeOf(r.entity) : null;
        if (!mode) return true;
        if (mode === 'exclude') return false;
        if (appear.has(r.entity)) return true;
        return mentioned.has(r.entity) && newestOf.get(r.entity) === r;
    };
    // v0.6.39: a quest the user chose not to track is not injected; a found one (pending) still is,
    // as in automatic mode, until the user decides.
    const questIn = r => r.type !== 'quest' || r.track !== 'declined' || r.pin;
    for (const r of mem.records) if (!r.stored && partyIn(r) && questIn(r)) items.push({ tier: 'state', pr: recPriority(r), rec: r, pin: !!r.pin, alts: [recordLine(mem, r, false)] });
    const recentIds = new Set(recentScenes.map(sc => sc.id));
    mem.scenes.forEach((sc, idx) => {
        let pr, alts;
        let forms;
        // Every scene steps down outline → short outline → title (→ left out) before anything is dropped.
        if (recentIds.has(sc.id)) { pr = 4; forms = ['full', 'outline', 'short']; }
        else if (sc.pin) { pr = 2; forms = ['outline', 'short']; }
        else if (sc.star) { pr = 5; forms = ['outline', 'short']; }
        else { pr = 7; forms = ['outline', 'short']; }
        const make = { full: () => sceneFull(sc, mem.timeAnchors), outline: () => sceneOutline(sc, mem.timeAnchors), short: () => sceneOneLiner(sc, mem.timeAnchors) };
        alts = forms.map(f => make[f]());
        // Identical texts (a one-part scene whose outline is one sentence) are tried once.
        forms = forms.filter((f, i) => alts.indexOf(alts[i]) === i); alts = [...new Set(alts)];
        if (sc.pin && pr !== 2) pr = Math.min(pr, 2);
        items.push({ tier: 'journal', pr, scene: sc, idx, pin: !!sc.pin, alts, forms });
        for (const g of sc.segs) for (const p of g.points) {
            if (p.pin === true) items.push({ tier: 'journal', pr: 2, scene: sc, point: p, pin: true,
                alts: [`- From "${sc.title}": ${g.time ? `[${formatSegmentTime(g.time, mem.timeAnchors)}] ` : ''}${p.text}`] });
        }
    });
    // Ordinary and starred scenes (pr >= 5) are "stepped": each first takes its shortest form, newest
    // first, so as many scenes as possible stay in; then the newest are upgraded with what is left.
    // Older scenes are therefore the ones reduced first.
    const stepped = it => it.tier === 'journal' && !it.point && it.pr >= 5;
    const sorted = [...items].sort((a, b) => a.pr - b.pr || (stepped(a) && stepped(b) ? b.idx - a.idx : 0));
    const used = { state: 0, journal: 0, recall: 0, titles: 0 };
    const caps = { state: budget * share.state, journal: budget * share.journal, recall: budget * share.recall };
    const timeContext = storyTimeContext(mem);
    const header = INJECT_HEADER + (timeContext ? `\nLast recorded story time: ${timeContext}. Later unrecorded messages take priority.` : '');
    const headerCost = estTokens(header) + 30 + (items.some(it => it.point) ? estTokens('## Pinned points') + 1 : 0);
    let total = headerCost;
    const chosen = new Map();
    const costOf = alt => estTokens(alt) + 1;
    const tryAdd = (it, respectTier, limit) => {
        if (chosen.has(it)) return;
        for (const alt of stepped(it) ? [it.alts.at(-1)] : it.alts) {
            const cost = costOf(alt);
            if (total + cost > limit) continue;
            if (respectTier && used[it.tier] + cost > caps[it.tier]) continue;
            chosen.set(it, alt); used[it.tier] += cost; total += cost;
            return;
        }
    };
    const upgradePinned = (pinnedItems, limit) => {
        for (const it of pinnedItems) {
            if (!chosen.has(it) || it.pointsAdded) continue;   // points already ride on its outline
            const cur = chosen.get(it), curCost = costOf(cur);
            for (const alt of it.alts) {
                if (alt === cur) break;
                const extra = costOf(alt) - curCost;
                if (total + extra <= limit) { chosen.set(it, alt); used[it.tier] += extra; total += extra; break; }
            }
        }
    };
    // Phase 1: state and journal, keeping the recall share free for now.
    const reserve = opts.recall === false ? 0 : Math.floor(caps.recall);
    const limit1 = budget - reserve;
    const pinned = sorted.filter(it => it.pin);
    for (const it of [...pinned].sort((a, b) => costOf(a.alts.at(-1)) - costOf(b.alts.at(-1)))) {
        const alt = it.alts.at(-1), cost = costOf(alt);
        if (total + cost > budget) continue;
        chosen.set(it, alt); used[it.tier] += cost; total += cost;
    }
    // Raise stepped scenes to a fuller form, newest first, within the limit (and the tier share).
    const upgradeStepped = (limit, respectTier, skip = new Set()) => {
        for (const it of sorted.filter(x => stepped(x) && chosen.has(x) && !skip.has(x.scene) && !x.pointsAdded)) {
            const cur = chosen.get(it), curCost = costOf(cur);
            for (const alt of it.alts) {
                if (alt === cur) break;
                const extra = costOf(alt) - curCost;
                if (total + extra > limit || (respectTier && used[it.tier] + extra > caps[it.tier])) continue;
                chosen.set(it, alt); used[it.tier] += extra; total += extra; break;
            }
        }
    };
    // v0.6.34: an older scene written as its outline can also carry its ● points when budget is left,
    // newest scene first and one point at a time, so a long scene never leaves the rest unused.
    const pointLines = sc => {
        const outline = plainText(sceneOutlineText(sc));
        return injectedPoints(sc).filter(p => !outline.includes(plainText(p.text))).map(p => `  • ${p.text}`);
    };
    // Pinned scenes first (their priority holds), then the rest, newest first. A point too long for
    // what is left is skipped and the shorter ones after it are still tried; the points actually in
    // are tracked one by one and written in their original order.
    const pointsTarget = x => x.tier === 'journal' && !x.point && x.forms?.[0] === 'outline' && (stepped(x) || x.pin);
    const addPoints = (limit, skip = new Set()) => {
        const list = [...sorted].filter(x => pointsTarget(x) && chosen.has(x) && !skip.has(x.scene))
            .sort((a, b) => (b.pin ? 1 : 0) - (a.pin ? 1 : 0) || b.idx - a.idx);
        for (const it of list) {
            if (!it.pointsIn && chosen.get(it) !== it.alts[0]) continue;   // only on top of the outline
            const lines = it.pointLines ||= pointLines(it.scene);
            const inSet = it.pointsIn || new Set();
            let grew = false;
            for (let k = 0; k < lines.length; k++) {
                if (inSet.has(k)) continue;
                const cost = estTokens(lines[k]) + 1;
                if (total + cost > limit) continue;
                inSet.add(k); used.journal += cost; total += cost; grew = true;
            }
            if (!grew) continue;
            it.pointsIn = inSet; it.pointsAdded = inSet.size;
            chosen.set(it, [it.alts[0], ...lines.filter((_, k) => inSet.has(k))].join('\n'));
        }
    };
    for (const it of sorted) tryAdd(it, true, limit1);
    for (const it of sorted) tryAdd(it, false, limit1);
    upgradeStepped(limit1, true);
    upgradeStepped(limit1, false);
    upgradePinned(pinned, limit1);
    addPoints(limit1);

    // Phase 2: recall what the journal did not actually carry (including recent scenes), unit by unit,
    // best match first, never repeating text already in the injection, within the recall share.
    const formOf = sc => {
        const it = items.find(x => x.scene === sc && !x.point);
        const alt = it && chosen.get(it);
        if (!alt) return 'none';
        // With some points added, recall still offers the rest (text already injected is filtered out).
        if (it.pointsAdded) return 'outline';
        const f = it.forms[it.alts.indexOf(alt)];
        return f === 'short' ? 'oneliner' : f;
    };
    const recalled = opts.recall === false ? [] : recallScenes(mem, query, formOf, opts.recallMax ?? 2, opts.ignoreNames || []);
    const injectedSoFar = plainText([...chosen.values()].join(' '));
    const cap = Math.min(Math.floor(caps.recall), budget - total);
    const picked = new Map();
    let recallCost = 0;
    const pool = recalled.flatMap((r, ri) => r.units.map((u, ui) => ({ r, u, ri, ui })))
        .filter(x => x.u.score >= 1.4 && !injectedSoFar.includes(plainText(x.u.text)))
        .sort((a, b) => b.u.score - a.u.score || a.ri - b.ri || a.ui - b.ui);
    const maxUnits = opts.recallUnits ?? 6, perScene = 4;
    let taken = 0;
    for (const x of pool) {
        if (taken >= maxUnits || (picked.get(x.r)?.length || 0) >= perScene) continue;
        const head = picked.has(x.r) ? 0 : estTokens(`- From "${x.r.scene.title}":`) + 1;
        const cost = estTokens(x.u.text) + 4 + head;
        if (recallCost + cost > cap) continue;
        if (!picked.has(x.r)) picked.set(x.r, []);
        picked.get(x.r).push(x);
        recallCost += cost; taken++;
    }
    const recallItems = [];
    for (const [r, list] of picked) {
        list.sort((a, b) => a.ui - b.ui);
        const raw = opts.rawRecall ? opts.rawRecall(r.scene) : '';
        const lines = [`- From "${r.scene.title}":`, ...list.map(x => `  • ${x.u.text}`)];
        if (raw && recallCost + estTokens(raw) + 4 <= cap) { lines.push(`  Original excerpt: ${raw}`); recallCost += estTokens(raw) + 4; }
        const it = { tier: 'recall', pr: 3, recall: { ...r, units: list.map(x => x.u) }, alts: [lines.join('\n')] };
        items.push(it);
        chosen.set(it, it.alts[0]);
        recallItems.push(it);
    }
    used.recall = recallCost; total += recallCost;
    // Phase 3: whatever the recall share did not use goes back to state and journal
    // (a scene that was just recalled is not added again).
    const recalledScenes = new Set(recallItems.map(it => it.recall.scene));
    for (const it of sorted) if (!recalledScenes.has(it.scene)) tryAdd(it, false, budget);
    // A recalled scene keeps the form it had when recall chose what to add; raising it now would
    // put the same outline in the journal and in the recall.
    upgradeStepped(budget, false, recalledScenes);
    upgradePinned(pinned, budget);
    addPoints(budget, recalledScenes);
    // A pinned point is its own item even when its scene is old or reduced to a title.
    // If the selected outline of the same scene already contains it verbatim, show it once.
    const pinnedPointItems = [];
    const pointTexts = new Set();
    for (const it of pinned.filter(it => it.point && chosen.has(it))) {
        const text = plainText(it.point.text), key = `${it.scene.id}|${text}`;
        const sceneItem = items.find(x => x.scene === it.scene && !x.point && x.tier === 'journal');
        if ((sceneItem && chosen.has(sceneItem) && plainText(chosen.get(sceneItem)).includes(text)) || pointTexts.has(key)) {
            const cost = costOf(chosen.get(it)); used.journal -= cost; total -= cost;
        } else { pinnedPointItems.push(it); pointTexts.add(key); }
    }
    const pinMissing = pinned.filter(it => !chosen.has(it)).length;
    const pinOverflow = pinMissing > 0;

    // Titles of scenes that did not fit (and were not recalled), newest first under their own cap.
    const recalledIds = new Set(recallItems.map(it => it.recall.scene.id));
    const left = items.filter(it => it.tier === 'journal' && !it.point && !chosen.has(it) && !recalledIds.has(it.scene.id)).map(it => it.scene);
    const titleList = [];
    let titleCost = 0, omittedBy = '';
    for (const sc of [...left].reverse()) {
        const t = sc.title + (sc.star ? ' ★' : '');
        const c = estTokens(t) + 1;
        if (titleCost + c > titleCap || total + c > budget) { omittedBy = total + c > budget ? 'budget' : 'titleCap'; break; }
        titleList.unshift(t); titleCost += c; total += c;
    }
    used.titles = titleCost;

    const stateItems = items.filter(it => it.tier === 'state' && chosen.has(it));
    const group = (label, pred) => {
        const lines = stateItems.filter(it => pred(it.rec)).map(it => '- ' + chosen.get(it));
        return lines.length ? [`${label}:`, ...lines] : [];
    };
    const stateBlock = [
        ...group('People', r => r.type === 'party'),
        ...group('Items', r => r.type === 'item'),
        ...group('Open threads', r => r.type === 'quest' && r.status === 'open'),
        ...group('Resolved threads', r => r.type === 'quest' && r.status !== 'open'),
        ...group('World', r => r.type === 'world'),
    ];
    const journalItems = items.filter(it => it.tier === 'journal' && !it.point && chosen.has(it)).sort((a, b) => a.idx - b.idx);
    const journalBlock = [
        ...(titleList.length ? [`Earlier scenes (titles only): ${titleList.join('; ')}.`] : []),
        ...journalItems.map(it => chosen.get(it)),
    ];
    const parts = [header];
    if (stateBlock.length) parts.push('## Current state', ...stateBlock);
    if (pinnedPointItems.length) parts.push('## Pinned points', ...pinnedPointItems.map(it => chosen.get(it)));
    if (journalBlock.length) parts.push('## Journal (oldest to newest)', ...journalBlock);
    if (recallItems.length) parts.push('## Recalled details (relevant to the latest messages)', ...recallItems.map(it => chosen.get(it)));
    const text = parts.join('\n');
    return {
        text, tokens: estTokens(text), used, pinOverflow, pinMissing,
        omittedScenes: left.length - titleList.length, omittedBy,
        // How each scene was written: full / points (outline + some ● points) / outline / short / title /
        // omitted / recalled (only). An older scene with all its ● points is 'full'.
        levels: Object.fromEntries(mem.scenes.map(sc => {
            const it = items.find(x => x.scene === sc && x.tier === 'journal' && !x.point), alt = it && chosen.get(it);
            if (alt && it.pointsAdded) return [sc.id, it.pointsAdded >= it.pointLines.length ? 'full' : 'points'];
            return [sc.id, alt ? it.forms[it.alts.indexOf(alt)] : recalledIds.has(sc.id) ? 'recalled' : left.includes(sc) ? (titleList.length && left.indexOf(sc) >= left.length - titleList.length ? 'title' : 'omitted') : 'omitted'];
        })),
        // Scenes whose ● points are not all in (the second "needed budget" counts these).
        pointsLeft: items.filter(it => it.tier === 'journal' && !it.point && (pointsTarget(it) || it.pr === 4)).filter(it => {
            const alt = chosen.get(it), lines = it.pointLines || pointLines(it.scene);
            if (!lines.length) return false;
            if (!alt) return true;
            if (it.pointsAdded) return it.pointsAdded < lines.length;
            const f = it.forms[it.alts.indexOf(alt)];
            return f !== 'full';
        }).length,
        recalled: recallItems.map(it => ({ id: it.recall.scene.id, title: it.recall.scene.title, reasons: it.recall.reasons, form: it.recall.form })),
    };
}

// The smallest injection limit at which every scene is written at least as its outline, found by
// running the real injection again (state, pins, header and recall included). null when even the
// largest allowed limit is not enough. With { points: true }: every scene with all its ● points
// (notes and ○ points are never part of the journal; they can only be recalled).
export function neededBudget(mem, opts = {}, max = 100000, { points = false } = {}) {
    const it = neededBudgetSteps(mem, opts, max, { points });
    for (;;) { const r = it.next(); if (r.done) return r.value; }
}
// v0.6.73: the same search one injection at a time (each `next()` builds one), so the window can do it in
// small pieces and stay responsive; the last `next()` returns the result.
export function* neededBudgetSteps(mem, opts = {}, max = 100000, { points = false } = {}) {
    const fits = b => { const r = buildInjection(mem, { ...opts, budget: b }); return Object.values(r.levels || {}).every(l => l === 'full' || l === 'outline' || l === 'points') && (!points || !r.pointsLeft); };
    let lo = Math.max(300, opts.budget ?? 6000), hi = lo;
    const first = fits(lo); yield;
    if (first) return lo;
    for (;;) { const ok = fits(hi); yield; if (ok) break; if (hi >= max) return null; lo = hi; hi = Math.min(max, hi * 2); }
    while (hi - lo > 100) { const mid = Math.floor((lo + hi) / 2); const ok = fits(mid); yield; if (ok) hi = mid; else lo = mid; }
    return Math.ceil(hi / 500) * 500;
}

// ───────── validation of stored memory (imports, save files) ─────────

export function cleanMem(raw) {
    if (!plain(raw) || !Array.isArray(raw.scenes) || !Array.isArray(raw.entities) || !Array.isArray(raw.records)) throw new Error('SavePoint 기억 형식이 아니에요.');
    const out = emptyMem();
    if (raw.timeAnchors) out.timeAnchors = cleanTimeAnchors(raw.timeAnchors);
    out.evidenceVersion = raw.evidenceVersion === 1 ? 1 : 0;
    const ids = new Set();
    const id = (v, prefix) => {
        const s = str(v);
        if (!new RegExp(`^${prefix}\\d+$`).test(s) || ids.has(s)) throw new Error('기억 항목 ID가 잘못됐거나 중복됐어요.');
        ids.add(s);
        return s;
    };
    for (const e of raw.entities) {
        if (!plain(e) || !str(e.name)) throw new Error('인물·물건 항목이 잘못됐어요.');
        out.entities.push({ id: id(e.id, 'e'), type: ENTITY_TYPES.includes(e.type) ? e.type : 'person', name: str(e.name), aliases: uniq(strList(e.aliases)), ...(['standby', 'exclude'].includes(e.standby) ? { standby: e.standby } : {}) });
    }
    const ent = new Set(out.entities.map(e => e.id));
    const eref = v => (typeof v === 'string' && ent.has(v) ? v : null);
    for (const s of raw.scenes) {
        if (!plain(s) || !str(s.title) || !Array.isArray(s.segs) || !s.segs.length) throw new Error('장면 항목이 잘못됐어요.');
        const scene = { id: id(s.id, 's'), title: str(s.title), where: str(s.where), who: uniq((s.who || []).map(eref).filter(Boolean)),
            status: s.status === 'open' ? 'open' : 'closed', star: !!s.star, pin: !!s.pin, ...(s.titlePending ? { titlePending: true } : {}), ...(s.titleUser ? { titleUser: true } : {}),
            segs: s.segs.map(g => {
                if (!plain(g)) throw new Error('장면 기록이 잘못됐어요.');
                return { ...(g.external ? { external: true } : {}), ...(cleanSource(g.source) ? { source: cleanSource(g.source) } : {}), id: id(g.id, 'g'), from: Number.isInteger(g.from) ? g.from : null, to: Number.isInteger(g.to) ? g.to : null,
                    ...(cleanStoryTime(g.time) ? { time: cleanStoryTime(g.time) } : {}),
                    ...(str(g.outline) ? { outline: str(g.outline) } : {}), ...(g.outlinePending ? { outlinePending: true } : {}),
                    points: (Array.isArray(g.points) ? g.points : []).filter(p => plain(p) && str(p.text)).map(p => ({
                        text: str(p.text), kind: p.kind === 'change' ? 'change' : 'moment',
                        ...(typeof p.key === 'boolean' ? { key: p.key } : {}),
                        ...(cleanPrior(p.oldEvidence).length ? { oldEvidence: cleanPrior(p.oldEvidence) } : {}),
                        msgs: (Array.isArray(p.msgs) ? p.msgs : []).filter(m => Number.isInteger(m) || isSegRef(m)),
                        ...(typeof p.keyUser === 'boolean' ? { keyUser: p.keyUser } : {}),
                        ...(cleanLootSources(p.loot).length ? { loot: cleanLootSources(p.loot) } : {}),
                        ...(p.pin === true ? { pin: true } : {}),
                        ...(str(p.ko) ? { ko: p.ko } : {}) })),
                    notes: str(g.notes), ...(str(g.koNotes) ? { koNotes: g.koNotes } : {}), ...(str(g.koOutline) ? { koOutline: g.koOutline } : {}) };
            }) };
        if (str(s.koTitle)) scene.koTitle = s.koTitle;
        foldLegacyOutline({ scenes: [Object.assign(scene, { legacyOutline: s.legacyOutline, outline: s.outline })] });
        if (s.external) scene.external = true;
        out.scenes.push(scene);
    }
    for (const r of raw.records) {
        if (!plain(r) || !RECORD_TYPES.includes(r.type) || !str(r.text)) throw new Error('상태 항목이 잘못됐어요.');
        const rec = { evidenceVersion: r.evidenceVersion === 1 ? 1 : 0, ...(cleanPrior(r.oldEvidence).length ? { oldEvidence: cleanPrior(r.oldEvidence) } : {}), id: id(r.id, 'r'), type: r.type, text: str(r.text), src: strList(r.src), msgs: (Array.isArray(r.msgs) ? r.msgs : []).filter(m => Number.isInteger(m) || isSegRef(m)), pin: !!r.pin, ...(Number.isInteger(r.seq) && r.seq > 0 ? { seq: r.seq } : {}) };
        if (r.type === 'party') { rec.entity = eref(r.entity); rec.aspect = ASPECTS.includes(r.aspect) ? r.aspect : 'relation'; }
        if (r.type === 'item') {
            rec.entity = eref(r.entity); rec.holder = eref(r.holder);
            if (plain(r.stored) && ['user', 'story'].includes(r.stored.by)) rec.stored = { by: r.stored.by, at: Number(r.stored.at) || 0, ...(r.stored.by === 'user' && r.stored.lock === true ? { lock: true } : {}), ...(r.stored.by === 'story' && r.stored.reason === 'retired' ? { reason: 'retired' } : {}) };
            if (rec.stored?.by === 'user' && plain(r.returnNotice)) rec.returnNotice = { at: Number(r.returnNotice.at) || 0 };
            if (r.gone === true) rec.gone = true;
            if (rec.stored && r.storedUpdated === true) rec.storedUpdated = true;
        }
        if (r.type === 'quest') {
            rec.kind = QUEST_KINDS.includes(r.kind) ? r.kind : 'goal'; rec.status = QUEST_STATUS.includes(r.status) ? r.status : 'open'; rec.who = uniq((r.who || []).map(eref).filter(Boolean));
            if (cleanQuestEvents(r.questEvents)) rec.questEvents = cleanQuestEvents(r.questEvents);
            if (TERMS_KINDS.includes(rec.kind) && r.mutual === true) rec.mutual = true;
            if (TERMS_KINDS.includes(rec.kind)) for (const k of ['by', 'to']) { const l = uniq((Array.isArray(r[k]) ? r[k] : []).map(eref).filter(Boolean)); if (l.length) rec[k] = l; }
            if (['pending', 'declined'].includes(r.track)) rec.track = r.track;
            if (rec.track === 'declined' && typeof r.autoDeclined === 'string') rec.autoDeclined = r.autoDeclined;
            if (cleanDue(r.due)) rec.due = cleanDue(r.due);
            if (plain(r.terms) && (Number.isInteger(r.terms.msg) || cleanSource(r.terms.source)) && str(r.terms.quote)) rec.terms = { msg: Number.isInteger(r.terms.msg) ? r.terms.msg : null, quote: str(r.terms.quote), context: str(r.terms.context) || str(r.terms.quote), ...(cleanSource(r.terms.source) ? { source: cleanSource(r.terms.source) } : {}) };
        }
        if (r.type === 'world') { rec.kind = WORLD_KINDS.includes(r.kind) ? r.kind : 'rule'; rec.knownBy = uniq((r.knownBy || []).map(eref).filter(Boolean)); if (eref(r.entity)) rec.entity = r.entity; }
        if (str(r.ko)) rec.ko = r.ko;
        if (r.manual === true) rec.manual = true;
        out.records.push(rec);
    }
    const max = k => Math.max(0, ...[...ids].filter(x => x[0] === k).map(x => Number(x.slice(1))));
    out.next = { s: max('s') + 1, g: max('g') + 1, e: max('e') + 1, r: max('r') + 1 };
    if (plain(raw.next)) for (const k of ['s', 'g', 'e', 'r']) if (Number.isInteger(raw.next[k]) && raw.next[k] > out.next[k]) out.next[k] = raw.next[k];
    for (let i = 0; i < out.scenes.length - 1; i++) out.scenes[i].status = 'closed';
    normalizeRecordNames(out);
    refreshProvisionalOutlines(out);
    return upgradeEvidence(out);
}
// Preserve the narrative scene; detach only references to the original chat.
export function detachMem(mem, sourceRoom = null) {
    return detachEvidence(mem, sourceRoom);
}

// ───────── summary numbers for save files and status ─────────

export function memStats(mem) {
    const last = mem.scenes[mem.scenes.length - 1];
    return {
        scenes: mem.scenes.length,
        records: mem.records.length,
        openQuests: mem.records.filter(r => r.type === 'quest' && r.status === 'open').length,
        place: last?.where || '',
        lastTitle: last?.title || '',
    };
}

// ───────── re-choosing key points of stored scenes (no re-collection) ─────────

export function rekeyItems(scene) {
    return scene.segs.flatMap(g => g.points.map((p, j) => ({ id: pointId(g, j), text: p.text, kind: p.kind })));
}
export function validateRekey(data, ids) {
    if (!plain(data) || !plain(data.keys)) return ['Return {"keys": {"<point id>": true | false, ...}}.'];
    const errors = [];
    const missing = ids.filter(id => typeof data.keys[id] !== 'boolean');
    if (missing.length) errors.push(`"keys" is missing true/false for: ${missing.slice(0, 12).join(', ')}.`);
    const unknown = Object.keys(data.keys).filter(id => !ids.includes(id));
    if (unknown.length) errors.push(`"keys" has unknown ids: ${unknown.slice(0, 8).join(', ')}.`);
    return errors;
}
export function applyRekey(mem, sceneId, keys) {
    const next = clone(mem);
    const scene = next.scenes.find(s => s.id === sceneId);
    if (!scene) return next;
    for (const [id, v] of Object.entries(keys)) { const p = findPointById(scene, id); if (p && typeof v === 'boolean') p.key = v; }
    return refreshProvisionalOutlines(next);
}

// ───────── record check (warnings only) ─────────

export function validateCheck(data, knownIds) {
    if (!plain(data) || !Array.isArray(data.issues)) return { errors: ['Return {"issues": [...]} (an empty list if nothing is wrong).'], issues: [] };
    const issues = [];
    let dropped = 0;
    for (const it of data.issues) {
        const about = plain(it) ? str(it.about) : '';
        if (!about || !knownIds.has(about) || !str(it.problem)) { dropped++; continue; }
        const also = str(it.also);
        // "misread" names the wrong statement; anything else means the two disagree and nobody is blamed.
        const kind = it.kind === 'misread' ? 'misread' : 'unclear';
        issues.push({ about, kind, basis: it.basis === 'contradicted' ? 'contradicted' : 'unsupported', ...(kind === 'unclear' && also && also !== about && knownIds.has(also) ? { also } : {}), problem: str(it.problem),
            conflict: (Array.isArray(it.conflict) ? it.conflict : []).map(str).filter(Boolean).slice(0, 2),
            msgs: (Array.isArray(it.msgs) ? it.msgs : []).map(m => (typeof m === 'string' ? Number(m.replace('#', '')) : m)).filter(Number.isInteger).slice(0, 8) });
    }
    return { errors: dropped && !issues.length ? [`Every issue must name one id listed above in "about" (${dropped} did not).`] : [], issues };
}
// What a saved batch changed: records added or edited, and the new parts.
export function checkScope(before, after) {
    const old = new Map(before.records.map(r => [r.id, JSON.stringify(r)]));
    const records = after.records.filter(r => old.get(r.id) !== JSON.stringify(r)).map(r => r.id);
    const oldSegs = new Map(before.scenes.flatMap(sc => sc.segs.map(g => [g.id, JSON.stringify(g)])));
    const segs = after.scenes.flatMap(sc => sc.segs.filter(g => oldSegs.get(g.id) !== JSON.stringify(g)).map(g => g.id));
    return { records, segs };
}

const UNKNOWN_REF = /"([^"]+)" is not a known entity id or a ref declared in "entities"\.$/;
// Many identical reference errors become one line per name.
// v0.7.5-a21 (real use: a first save failed twice over names used instead of ids): in a retry request the line also shows,
// with the first name, how to declare one (retry: true); the screen keeps the short line.
export function groupErrors(errors, { retry = false } = {}) {
    const names = new Map(), rest = [];
    for (const e of errors || []) {
        const m = UNKNOWN_REF.exec(e);
        if (m) names.set(m[1], (names.get(m[1]) || 0) + 1); else rest.push(e);
    }
    const first = [...names.keys()][0];
    const how = retry && names.size ? ` These are not declared anywhere. For EACH of them, either use the id of the matching entity listed above, or add it to "entities" as a new one (for example {"ref": "new1", "type": "person", "name": ${JSON.stringify(first)}}) and write that ref in every place the name was used. Never write a bare name where an id or ref is expected.` : '';
    const head = names.size ? [`Names used instead of entity ids (declare them in "entities" or use their ids): ${[...names].map(([n, k]) => `"${n}" ×${k}`).join(', ')}${how}`] : [];
    return [...head, ...rest];
}
export const onlyUnknownNames = errors => Array.isArray(errors) && errors.length > 0 && errors.every(e => UNKNOWN_REF.test(e));

// v0.7.5-a21 (real use: a first save of a room failed because the reply, asked again, still wrote two names instead of ids;
// on a first save nothing is known yet, so normalizeResult cannot link them): on the LAST reply, when names used as ids are
// the only problem left, each such name is declared in "entities" as a new entity and its uses take that ref. The type comes
// from where the name is used (people-only places: person; an item record's entity: item; a holder: person or place -> person;
// anywhere: person). Nothing is done (null) when a name could be an existing entity (its name or alias, or one declared in
// this reply), when it looks like a ref ("new3"), or when its uses need types that do not meet. The caller checks again and
// keeps the reply only when no error is left. Returns [{ name, ref, type }] or null; data is changed only when not null.
export function declareUnknownNames(data, errors, { mem } = {}) {
    if (!plain(data) || !onlyUnknownNames(errors)) return null;
    const names = [...new Set(errors.map(e => UNKNOWN_REF.exec(e)[1]))];
    const ents = Array.isArray(data.entities) ? data.entities : [];
    const taken = new Set([...(mem?.entities || []).flatMap(x => [x.name, ...(x.aliases || [])]),
        ...ents.filter(plain).flatMap(e => [e.name, ...strList(e.aliases)])].filter(n => typeof n === 'string').map(norm));
    const refs = new Set([...(mem?.entities || []).map(x => x.id), ...ents.filter(plain).map(e => str(e.ref)).filter(Boolean)]);
    const ALL = ['person', 'item', 'place'];
    const allow = new Map(names.map(n => [n, new Set(ALL)]));
    const seen = new Set();
    const use = (v, types) => {
        if (typeof v !== 'string' || !allow.has(v.trim())) return;
        const set = allow.get(v.trim());
        for (const t of [...set]) if (!types.includes(t)) set.delete(t);
        seen.add(v.trim());
    };
    for (const sc of Array.isArray(data.scenes) ? data.scenes : []) if (plain(sc) && Array.isArray(sc.who)) sc.who.forEach(v => use(v, ALL));
    for (const c of Array.isArray(data.changes) ? data.changes : []) {
        if (!plain(c)) continue;
        const type = c.op === 'add' ? c.type : mem?.records?.find(r => r.id === c.id)?.type;
        if (c.entity !== undefined) use(c.entity, type === 'party' ? ['person'] : type === 'item' ? ['item'] : ALL);
        if (c.holder !== undefined) use(c.holder, ['person', 'place']);
        for (const k of ['who', 'knownBy', 'by', 'to']) if (Array.isArray(c[k])) c[k].forEach(v => use(v, ['person']));
    }
    const out = [];
    for (const name of names) {
        const set = allow.get(name);
        if (!seen.has(name) || !set.size || taken.has(norm(name)) || /^[a-z]{0,4}\d+$/i.test(name.trim())) return null;
        let k = 1; while (refs.has(`auto${k}`)) k++;
        const ref = `auto${k}`; refs.add(ref);
        out.push({ name, ref, type: set.has('person') ? 'person' : set.has('item') ? 'item' : 'place' });
    }
    const swap = v => { const hit = typeof v === 'string' ? out.find(x => x.name === v.trim()) : null; return hit ? hit.ref : v; };
    const swapList = l => (Array.isArray(l) ? l.map(swap) : l);
    for (const sc of Array.isArray(data.scenes) ? data.scenes : []) if (plain(sc) && sc.who !== undefined) sc.who = swapList(sc.who);
    for (const c of Array.isArray(data.changes) ? data.changes : []) {
        if (!plain(c)) continue;
        if (c.entity !== undefined) c.entity = swap(c.entity);
        if (c.holder !== undefined) c.holder = swap(c.holder);
        for (const k of ['who', 'knownBy', 'by', 'to']) if (c[k] !== undefined) c[k] = swapList(c[k]);
    }
    data.entities = [...ents, ...out.map(x => ({ ref: x.ref, type: x.type, name: x.name.trim() }))];
    return out;
}
// The whole step on a copy: declared, checked again, and given back only when nothing is left wrong.
// v0.7.5-a22 (GPT review of a21, P2): the copy keeps the hidden mark normalizeResult puts on a ref it made from an id-like
// "id" (refFromId, not copied by structuredClone); without it the check again said the ref "looks like an id" and the range failed.
export function declaredCopy(data, errors, { mem, chunk, expectContinue } = {}) {
    if (!plain(data) || !onlyUnknownNames(errors)) return null;
    const copy = structuredClone(data);
    (Array.isArray(data.entities) ? data.entities : []).forEach((e, i) => {
        if (plain(e) && e.refFromId && plain(copy.entities?.[i])) Object.defineProperty(copy.entities[i], 'refFromId', { value: true });
    });
    const made = declareUnknownNames(copy, errors, { mem });
    return made && !validateResult(copy, { mem, chunk, expectContinue }).length ? { data: copy, made } : null;
}


