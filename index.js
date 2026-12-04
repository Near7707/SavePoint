import { questEventTimes, dueStatus, formatDue, setManualDue, upgradeStoryTimes, timelineRows, linkReference, linkConflicts, PERIODS, editStoryTime, dateAt, formatSegmentTime, sceneTimeRange, storyTimeContext } from './temporal.js';
// SavePoint: scene journal + current state memory for SillyTavern, kept per chat room,
// with game-style save files. Summaries run on demand and at periodic checkpoints.
import { foldLegacyOutline,
    emptyMem, cleanMem, detachMem, chunkMessages, promptContext, validateResult, resultLanguageIssues,
    applyResult, closeOpenScene, pushHistory, rollbackFrom, buildInjection, neededBudgetSteps, openScene, memStats,
    pointInjected, pointSymbol, rekeyItems, validateRekey, applyRekey, sceneOutlineText, sceneOutlineParts,
    refreshProvisionalOutlines, normalizeResult, declaredCopy, dayBreaks, splitKeeps, validateCheck, checkScope, dupState, pointId,
    recordLine, normalizeRecordNames, entityName, estTokens, QUEST_KINDS, WORLD_KINDS, ENTITY_TYPES,
    groupErrors, findQuote, mostlyNonEnglish, setQuestStatus, newestParty,
} from './core.js';
import { lootStatus, lootWarning, lootInChunk, lootBlock, attachLoot, settleLoot, failLoot, lootTarget, applyLootSupplement, restoreLostLoot } from './loot.js';
import { Vault, roomHash, quickId } from './vault.js';
import { decideRoom, placeMemory, relinkMemory, memName, tagName, clueName, validMem, validTag, validClue, tagBody, renamedTag, renameId, withCloses, clueWith, nextMem, renameNotice, cleanName, copyHash, hasTraces, readUserFile, checked, pickPrints, holdFacts, validState, sameLink, homeId, startName, validStart, migrateId, movedName, validMoved, strayAutos, SLOT_HOLDS, slotPrint, slotFits, MISSING, OK } from './home.js';
import { memLine, writeMem, serverMemIO, MEM_OK, PENDING, REFUSED, UNREAD, CONFLICT, OVERWRITTEN, READ_ERROR, HELD } from './memfile.js';
import { snapshot, splitFile, covers, writeResult, samePage, canon, PAGE_KEYS } from './guard.js';
import { upgradeEvidence, segmentPrior, evidenceNumbers } from './provenance.js';
import { assertPromptFits, nextMessageChunk, planReviewBatches } from './request-batches.js';
import { DEFAULT_GUIDE, guideHash, OLD_GUIDE_HASHES, buildCheckPrompt, buildRekeyPrompt, buildExtractPrompt, buildExtractPromptParts, PROMPT_PART_LABELS, retryNote, extractionRepairNote, TRANSLATE_PROMPT } from './prompts.js';

const MODULE = 'savePoint';
const PROMPT_KEY = 'savepoint';
const HIDE_KEY = 'savepointHidden';
const VISIBLE_KEY = 'savepointVisible';
// v0.6.51: in the manual range but shown for now only because of "keep the latest N" (or a shorter chat).
const HELD_KEY = 'savepointHeld';
// v0.6.52: 🔖 원문 유지 — this message is never hidden by SavePoint (kept on the message, so it
// follows the message, its swipes and a branch of the chat).
const KEEP_KEY = 'savepointKeep';
// v0.7.0-b2b3 (recheck 3): a SavePoint hide shown on the page only for a changed original that waits for its turn (liveShown) carries
// a value made for that one release. SillyTavern's own save takes it to the file; a later read that finds the same value on the same
// message knows the file's "not hidden" is this release (not another device's), see releasedOf.
const LIVE_KEY = 'savepointLive';
const VERSION = '0.7.7-a3';

const ctx = () => SillyTavern.getContext();
const clone = v => structuredClone(v);

const DEFAULTS = {
    enabled: true, check: true, auto: true, autoEvery: 20, autoReserve: 2, profileId: '', responseLength: 8000, inputChars: 60000, timeoutSec: 300, timeoutTotalMin: 20, sourceChars: 12000, excludeMarks: '', askResume: true, resumeDismissed: {}, boxMode: 'notify', questMode: 'confirm', firstTab: 'main',
    requestStream: true, reasoningEffort: '',
    budget: 6000, titleCap: 600, recentScenes: 3, recall: true, rawRecall: false,
    hideMode: 'auto', keepRecent: 10, position: 1, depth: 4, role: 0,
    theme: 'jrpg', showKo: false, autoKeep: 30, guide: DEFAULT_GUIDE, slotCache: [], localSaves: {}, settingsOpen: {}, interrupted: {},
};
const SETTING_GROUPS = {
    connection: { title: '연결·AI 요청', keys: ['profileId', 'requestStream', 'reasoningEffort', 'responseLength', 'inputChars', 'sourceChars', 'timeoutSec', 'timeoutTotalMin'] },
    recording: { title: '체크포인트·기록 확인', keys: ['check', 'auto', 'autoEvery', 'autoReserve', 'excludeMarks', 'questMode'] },
    injection: { title: '기억 주입', keys: ['budget', 'titleCap', 'recentScenes', 'recall', 'rawRecall', 'position', 'depth', 'role'] },
    storage: { title: '하이드·보관', keys: ['hideMode', 'keepRecent', 'autoKeep', 'boxMode', 'askResume'] },
    appearance: { title: '화면', keys: ['theme', 'firstTab', 'showKo'] },
    // v0.6.39: the recording instructions live under 고급, folded, with what editing them means.
    advanced: { title: '🛠 고급', keys: ['guide'] },
};
const HIDE_MODES = [['auto', '자동 · 세이브할 때마다 기록된 원문 숨기기'], ['manual', '수동 · 👻 하이드 버튼을 누를 때만'], ['off', '끔 · 기존 하이드 유지']];
const QUEST_MODES = [['auto', '자동 수락 · 바로 진행 중 목록에'], ['confirm', '확인 후 수락 · 후보로 모아 수락·거절']];
const THEMES = { jrpg: '클래식 JRPG', neon: '네온 아케이드', glass: '글래스 사이버', archive: '다크 아카이브', pastel: '파스텔 드림', terminal: '터미널', eggpet: '딸기우유', dualwhite: '듀얼 화이트', ink: '먹과 한지', cream: '크림 라테', consolenight: '스토리 콘솔', cranelemon: '레몬 인형뽑기', gingerbread: '진저브레드 하우스', xmasknit: '크리스마스 니트', lilac: '라일락 미드나잇', st: '실리태번 테마 따라가기' };
// Themes that were retired, and the closest one now.
const RETIRED_THEMES = { parchment: 'cream', colorpocket: 'eggpet', joycon: 'dualwhite', vanilla: 'cream' };
// v0.6.37: 💠 메인 (STATUS) first; the loot queue lives in its alert area instead of its own tab.
const TABS = [
    ['main', '💠', '메인'], ['journal', '📜', '저널'], ['timeline', '📅', '타임라인'], ['quests', '❗', '퀘스트'], ['party', '👥', '파티'],
    ['items', '🎒', '인벤토리'], ['world', '🗺', '월드'], ['saves', '💾', '세이브'], ['inject', '🧿', '주입'],
];
const FIRST_TABS = { main: '💠 메인', journal: '📜 저널', timeline: '📅 타임라인', quests: '❗ 퀘스트' };
const KIND_KO = {
    promise: '약속', goal: '목표', debt: '빚', mystery: '수수께끼',
    place: '장소', rule: '규칙', name: '별명·이름', secret: '비밀',
    relation: '관계', condition: '상태', person: '인물', item: '물건',
};
const QUEST_ICON = { promise: '🤝', goal: '🎯', debt: '💰', mystery: '❓' };

const ui = { open: false, tab: 'journal', run: null, progress: '', edit: null, inj: null, lastError: null, found: null, holdOpen: null, savesOpen: new Map(), scrollPositions: new Map() };
let roomEpoch = 0;
let mainGenerating = false;
let persistTimer = null;
let chatSaveTimer = null;
let sourceTimer = null;

// ───────── settings ─────────

function settings() {
    const es = ctx().extensionSettings;
    if (!es[MODULE] || typeof es[MODULE] !== 'object') es[MODULE] = clone(DEFAULTS);
    const s = es[MODULE];
    // v0.6.36: someone already using SavePoint keeps the box working as before (manual); the
    // "notify" default is for a new install.
    // v0.6.55: "직접 관리" is gone; it becomes "알림 받고 결정" (the default).
    if (!('boxMode' in s) || !['notify', 'auto'].includes(s.boxMode)) s.boxMode = 'notify';
    // v0.6.39: likewise, quests keep being listed automatically for someone already using SavePoint.
    if (!('questMode' in s) && 'theme' in s) s.questMode = 'auto';
    // v0.6.49: the old on/off hide setting becomes a mode (off / auto / manual).
    if (!('hideMode' in s)) s.hideMode = s.hide === false ? 'off' : 'auto';
    for (const k of Object.keys(DEFAULTS)) if (!(k in s)) s[k] = clone(DEFAULTS[k]);
    if (OLD_GUIDE_HASHES.includes(guideHash(s.guide))) s.guide = DEFAULT_GUIDE;
    if (RETIRED_THEMES[s.theme]) s.theme = RETIRED_THEMES[s.theme];
    if (!s.settingsOpen || typeof s.settingsOpen !== 'object' || Array.isArray(s.settingsOpen)) s.settingsOpen = {};
    if (!Array.isArray(s.slotCache)) s.slotCache = [];
    if (!s.localSaves || typeof s.localSaves !== 'object' || Array.isArray(s.localSaves)) s.localSaves = {};
    return s;
}
function saveSettings() { ctx().saveSettingsDebounced(); }
function num(key, min, max) {
    const n = Number(settings()[key]);
    return Math.min(max, Math.max(min, Number.isFinite(n) ? Math.floor(n) : DEFAULTS[key]));
}
function profiles() {
    const list = ctx().extensionSettings?.connectionManager?.profiles;
    return Array.isArray(list) ? list : [];
}
function profileLabel() {
    const id = settings().profileId;
    if (!id) return '메인 API';
    return profiles().find(p => p.id === id)?.name || '찾을 수 없는 프로필';
}
function mainBusy() {
    const p = ctx().streamingProcessor;
    return mainGenerating || !!(p && !p.isFinished && !p.isStopped);
}

// ───────── room ─────────

function newId() { return globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2); }
function charInfo() {
    const c = ctx();
    if (c.groupId !== undefined && c.groupId !== null && c.groupId !== '') {
        const g = c.groups?.find(x => String(x.id) === String(c.groupId));
        return { key: 'group:' + c.groupId, name: g?.name || '그룹' };
    }
    const ch = c.characters?.[c.characterId];
    return ch ? { key: ch.avatar, name: ch.name } : null;
}
function chatId() {
    const c = ctx();
    return (typeof c.getCurrentChatId === 'function' ? c.getCurrentChatId() : c.chatId) ?? null;
}
function roomKey() {
    const ci = charInfo(), id = chatId();
    return ci && id !== null && id !== '' ? JSON.stringify([ci.key, String(id)]) : null;
}
function hasChat() { return roomKey() !== null; }
function chat() { return ctx().chat || []; }
// v0.7.0-b1: the room's memory as the page holds it (its store, `home`, filled from the room's memory file): every read
// and change of it goes through these. `pageBox()` is the store of the room open now (its identity tells a room loaded
// anew; a room whose CHAT_CHANGED has not come yet gets an empty one), `pageMem()` its memory.
function pageBox() { return homeHere() ? home : { st: undefined }; }
function boxMem(box) { return box?.st; }
function putBoxMem(box, st) { if (box) box.st = st; }
function pageMem() { return boxMem(pageBox()); }
function setPageMem(st) { putBoxMem(pageBox(), st); }
function state() {
    const st = pageMem();
    if (!st || st.v !== 1) return null;
    // v0.6.59: nothing on the page changes before the room is confirmed. An old-format memory is read
    // through an upgraded copy until then; the other tidy-ups wait.
    // v0.6.60: the copy is a whole copy (not only its memory), so nothing done to it reaches the page.
    if (!gateOpen()) {
        if (st.mem?.evidenceVersion === 1) return st;
        const cached = oldViews.get(st);
        if (cached?.src === st.mem) return cached.view;
        const view = clone(st);
        view.mem = upgradeEvidence(view.mem);
        oldViews.set(st, { src: st.mem, view });
        return view;
    }
    // v0.7.0-a (plan P2-3): the tidy-ups change the memory, so they are made only at a turn of the room's queue
    // (inApply), on the page's memory there. Read anywhere else, a memory that needs one is read through a tidied copy
    // and one queued change (tidyQueued) makes it on the page and saves it; until then nothing is written from the copy.
    if (inApply) { tidyMem(st, true); return st; }
    const story = !ui.run && !storyTimesChecked.has(st.mem);
    if (basicTidied.has(st.mem) && !story) return st;
    const cached = tidyViews.get(st);
    if (cached && cached.src === st.mem && cached.rev === st.rev) return cached.view;
    const view = clone(st);
    if (!tidyMem(view, false)) { basicTidied.add(st.mem); if (story) storyTimesChecked.add(st.mem); return st; }
    tidyViews.set(st, { src: st.mem, rev: st.rev, view });
    // v0.7.0-b3c1: a room just put right by `원문과 기억 맞추기` reads its old memory through the tidied copy; the tidy-up is not queued
    // (the fit writes no memory file) and is made by the next save (pageState, summarize) or any change at its turn (inApply above).
    if (!(homeHere() && home.tidyLater)) tidyQueued();
    return view;
}
// Upgrades an old memory in `st` in place; true when something changed. `mark`: remember this memory object as
// done. The time claims are read again once per memory object with the current rules, not during a run (its own
// results already use them).
function tidyMem(st, mark) {
    let changed = false;
    if (st.mem.evidenceVersion !== 1) { st.mem = upgradeEvidence(st.mem); changed = true; }
    if (foldLegacyOutline(st.mem)) changed = true;
    if (normalizeRecordNames(st.mem)) changed = true;
    if (!storyTimesChecked.has(st.mem) && !ui.run) {
        if (upgradeStoryTimes(st.mem)) changed = true;
        if (mark) storyTimesChecked.add(st.mem);
    }
    if (mark) basicTidied.add(st.mem);
    return changed;
}
const basicTidied = new WeakSet(), tidyViews = new WeakMap();
let tidyAsked = null;
// v0.7.0-a1: the tidy-up as one queued change, waited for (a save needs it written before it starts).
// v0.7.0-b3b2 (review of the b3b2 plan, P2): the tidy-up changes the memory's form only, never the hide flags (`hides: false`): a
// room opened on an old-format memory (state() queues this) writes no chat file for it.
// v0.7.0-b3b2a (review of b3b2, P2): a late save from elsewhere can land between the opening's last H2 read and this turn's read; a hide
// of SavePoint's the memory does not cover would then be released through the common write (releasesOf) — a chat write. So the turn
// checks the chat file it just read (`pre`) against the page's memory and is left out when they differ: nothing written (chat or memory
// file), the room not stopped (`다시 확인` and the opening decide that; the memory file may have changed too).
const TIDY_H2_TEXT = '채팅과 기억이 맞지 않아요. `다시 확인` 후 다시 시도해 주세요.';
function tidyNow() {
    return transact(() => { const st = pageMem(); return st && st.v === 1 && tidyMem(st, true) ? undefined : false; },
        { undoable: false, autosave: false, hides: false, by: 'user', still: pre => !h2Of(pageMem(), pre?.messages) || TIDY_H2_TEXT });
}
function tidyQueued() {
    const id = `${roomKey()}|${roomEpoch}`;
    if (tidyAsked === id) return;
    tidyAsked = id;
    // A memory left untidy by a failed write is tidied again at the next change (state() at its turn).
    const job = () => tidyNow().catch(e => console.warn('[SavePoint] memory tidy-up not saved', e?.message || e));
    Promise.resolve().then(job).finally(() => { if (tidyAsked === id) tidyAsked = null; });
}
// v0.7.0-a2 (review P2-2): the page's own memory, for work that changes it after a wait (an AI request). A memory
// read through a tidied copy gets its tidy-up written first; null when that cannot be done (said with `what`, unless
// the room changed meanwhile).
async function pageState(what) {
    const key = roomKey(), epoch = roomEpoch, own = () => pageMem();
    let st = state();
    if (!st || st === own()) return st;
    let why = '';
    let h2 = false;
    try { await tidyNow(); } catch (e) { h2 = e?.message === TIDY_H2_TEXT; why = ` · ${errorText(e)}`; }
    if (roomKey() !== key || roomEpoch !== epoch) return null;
    // v0.7.0-a3 (review P3): a tidy-up shown but its write unconfirmed blocks SavePoint's writes (the turn may end
    // without an error): no request whose result could not be saved.
    if (!gateOpen()) { toastr.warning(gateMessage(), 'SavePoint', { timeOut: 10000 }); return null; }
    st = state();
    if (st && st !== own()) { toastr.warning(h2 ? TIDY_H2_TEXT : `기억 정리를 저장하지 못해서 ${what} 시작하지 않았어요${why}`, 'SavePoint', { timeOut: 10000 }); return null; }
    return st;
}
const storyTimesChecked = new WeakSet();
const oldViews = new WeakMap();
function freshState(extra = {}) {
    // v0.6.62: `line` is new whenever the room's memory is replaced as a whole (a new state: load, reset).
    // A rewind brings the earlier one back with its own line. Edits pressed on one line never land on another.
    return { v: 1, line: newId(), roomKey: roomKey(), mem: emptyMem(), lastIndex: -1, hashes: [], history: [], floor: -1, linkedSave: null, undo: null, review: null, rev: 0, lootQueue: [], ...extra };
}
function ensureState() {
    let st = state();
    if (st) return st;
    st = freshState();
    setPageMem(st);
    return st;
}
function hasMemory(mem) { return !!(mem && (mem.scenes.length || mem.records.length)); }
// v0.7.0-b1d (review of b1c, P1-1): `guard` is the check of this write only (each write its own). Returns the copy last
// answered with success (P2-1), or undefined without a chat.
// v0.7.0-b3b1b (review of b3b1a, P1): `by` — who the hide check of this write asks for when the file took hides away: 'auto' only from
// a queued change (writeEntry, releaseFirst); every other write (background saves) asks as the user does (a stop stays a stop).
async function persist(fileMeta, guard = null, by = 'user') { if (hasChat()) return writeChatFile(fileMeta, guard, by); }
// v0.6.72: SavePoint writes the chat file itself, for the room open at the moment of the call. SillyTavern's
// saveMetadata()/saveChatConditional() wait at least 0.1 s and then save whatever room is open by then: a
// room switch in that moment sent the next room's name with no messages and metadata without `integrity`
// (the server then skips its check) and the next room's file was left with only its greeting.
// What is sent is taken at one moment (name, messages, metadata with its integrity); a room that is still
// opening (no messages, or metadata without integrity) is not written. The server refuses a file whose
// integrity differs. SillyTavern's own write in progress is waited for first, so an older page never
// lands over a newer one it just sent.
let stScript = null;
try { import('../../../../script.js').then(m => { stScript = m; }, () => {}); } catch { /* not in SillyTavern */ }
// v0.6.101: the chat metadata SavePoint sends. Its own keys (the memory, PAGE_KEYS) as the page has them; every other key as
// the file has it (a key only on the page is left out, one only in the file is kept). Another extension's change on the page
// is saved when SillyTavern saves the page, as without SavePoint, and another device's value in the file is never written
// over by SavePoint. A file without a metadata header (or none given): the page's, as before.
// v0.6.102: `file` is the metadata of the very read that cleared this write (serverCovered before the first request,
// fileAllows before a resend), passed along — not the room's last read, which a read started earlier could set later.
// v0.7.0-b1: the old in-chat memory (MODULE) is no longer SavePoint's to send: the file's value is kept as it is (an older
// version may still read it), like any key SavePoint does not own. Only PAGE_KEYS are sent as the page has them.
const OWN_META = [...PAGE_KEYS];
function sendMeta(page, file) {
    if (!file || typeof file !== 'object' || !page || typeof page !== 'object') return page;
    const out = {};
    for (const k of Object.keys(file)) if (!OWN_META.includes(k)) out[k] = file[k];
    for (const k of OWN_META) if (Object.hasOwn(page, k)) out[k] = page[k];
    return out;
}
// The page as SavePoint would write it now over file metadata `file`.
function sendSnap(file) { return snapshot(sendMeta(ctx().chatMetadata, file), chat(), OWN_KEYS); }
// v0.6.102: does a key SavePoint does not own differ between the page and the file? (snapshots)
function foreignDiff(page, file) {
    if (!file?.meta) return false;
    const a = page?.meta || {}, b = file.meta;
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!OWN_META.includes(k) && a[k] !== b[k]) return true;
    return false;
}
// v0.7.0-b2a3 (review of b2a2, P2): can a copy of the room be made now (messages, the chat's integrity, its id, the character
// or the group)? chatTarget's own conditions, asked without building the copy. { c, list, page, file, group, ch } or null.
function chatReady() {
    const c = ctx(), list = c.chat, page = c.chatMetadata, file = chatId();
    if (!Array.isArray(list) || !list.length || !page || typeof page !== 'object' || !page.integrity) return null;
    if (file === null || file === undefined || file === '') return null;
    const group = c.groupId !== undefined && c.groupId !== null && c.groupId !== '';
    const ch = group ? null : c.characters?.[c.characterId];
    if (!group && !ch) return null;
    return { c, list, page, file, group, ch };
}
function chatTarget(fileMeta) {
    const ready = chatReady();
    if (!ready) return null;
    const { list, page, file, group, ch } = ready;
    const meta = sendMeta(page, fileMeta);
    const head = { chat_metadata: meta, user_name: 'unused', character_name: 'unused' };
    // v0.6.101: `snap` — the copy actually sent (its metadata is not the page's), for `sents` and `gate.seen`.
    const snap = snapshot(meta, list, OWN_KEYS);
    if (group)
        return { url: '/api/chats/group/save', body: JSON.stringify({ id: file, chat: [head, ...list] }), snap };
    return { url: '/api/chats/save', body: JSON.stringify({ ch_name: ch.name, file_name: file, chat: [head, ...list], avatar_url: ch.avatar, force: false }), snap };
}
async function stIdle() {
    // v0.6.76: true when SillyTavern was writing the chat file and this waited for it (at most 10 s).
    let waited = false;
    for (let i = 0; i < 200 && stScript?.isChatSaving; i++) { waited = true; await wait(50); }
    return waited;
}
// The answer of SillyTavern's chat save handler to any error inside it (src/endpoints/chats.js).
const ST_SAVE_500 = 'An error has occurred, see the console logs for more information.';
// v0.7.0-b1c (review of b1b, P1-2): the check a queued change makes on what it sends, for every copy of its chat write.
// v0.7.0-b1d (review of b1c, P1-1): given to the write itself (`guard`), not kept for all rooms: a write of another room
// ending meanwhile can no longer take this one's away.
// v0.7.0-b1d (review of b1c, P2-1): returns the copy last answered with success (`sentSnap`).
async function writeChatFile(fileMeta = null, guard = null, by = 'user') {
    checkQueue('chat file write');
    const key = roomKey(), epoch = roomEpoch;
    // A copy is taken at one moment, so a newer page SillyTavern saves while it is on its way could land
    // first and be overwritten by it. When the page changed meanwhile, the room as it is now is sent again
    // (same room only), so the last write to land is never older than the page.
    // v0.6.76: after a wait for SillyTavern, and before sending again, the file is read and must hold nothing
    // this page lacks (another device, a deletion elsewhere): otherwise nothing more is sent and the room is
    // blocked. An error once something may be in the file (a first write landed, or SillyTavern saved the
    // page with the change while this waited) is marked `landed`: the caller reads the file instead of
    // taking the change back.
    // v0.6.80: a request that got no answer (the connection dropped) may still be on its way into the file:
    // it is `landed` too, and `noAnswer` (a file still as it was proves nothing). `sent`: the copy this page
    // sent last, so the caller can tell its own copy in the file.
    // v0.6.83: every copy sent is kept (`sents`) so the caller can find the very one in the file. The copy of a
    // request answered with success is at once what the file was last seen to be (setSeen): a message in it
    // deleted on another device since is then a deletion, not a new message. A request with no answer (or one
    // whose answer cannot be told from SillyTavern's own) may still land at any time, even after the file shows
    // the same copy (SillyTavern saves the whole page too): the room is `pending` and SavePoint writes nothing
    // more there until it is opened again.
    let sent = null, sentSnap = null, landed = false, adopted = null, own = false;
    const sents = [];
    // v0.6.90: `answered` — a request of this write was answered with success (its copy became `gate.seen`, seenSent).
    // Without one, `gate.seen` is still a file read before any copy of this write was in it (settleWrite, confirmUnsure).
    const fail = e => { if (e && typeof e === 'object') { e.sents = sents; e.answered = sentSnap !== null; e.adopted = adopted; if (landed) { e.landed = true; e.sent = sentSnap; } } return e; };
    const moved = () => roomKey() !== key || roomEpoch !== epoch;
    const lost = (e, snap) => {
        const err = fail(e);
        err.landed = true; err.noAnswer = true; err.sent = snap;
        if (!moved() && gateHere()) { gate.pending = { at: Date.now() }; render(); }
        return err;
    };
    for (let round = 0; round < 4; round++) {
        const waited = await stIdle();
        if (waited) landed = true;
        if (moved()) { if (sent !== null) return sentSnap; throw fail(new RoomBlocked('채팅방이 바뀌어서 저장하지 않았어요.')); }
        if (landed) {
            // v0.7.0-b1f (review of b1e, P1): the check runs before a copy already in the file ends the write too: `다시 확인` may
            // have linked another memory while the request was answered (its hides then go back and are sent again).
            if (guard && sent !== null) guard({ sent: true });
            const t0 = chatTarget(fileMeta);
            if (sent !== null && (!t0 || t0.body === sent)) return sentSnap;
            // v0.7.0-b2b: SillyTavern was waited for here: the memory file is read again before the chat file (another device may have
            // written it meanwhile), for the first request and every copy sent again.
            // v0.7.0-b3c1b (review of b3c1a, P2): a guard marked `memFirst` (the fit) has it read before every copy sent again too.
            if (waited || guard?.memFirst && sent !== null) {
                const hs = await homeStill();
                if (moved()) { if (sent !== null) return sentSnap; throw fail(new RoomBlocked('채팅방이 바뀌어서 저장하지 않았어요.')); }
                if (!hs.ok) { render(); const e = new RoomBlocked(hs.why === 'memRead' ? '기억 파일을 다시 읽지 못해서 채팅 파일을 저장하지 않았어요.' : `채팅 파일은 저장하지 않았어요. ${homeMessage() || '그사이 다른 곳에서 이 방의 기억 파일을 저장했어요.'}`); e.memMoved = hs.why; throw fail(e); }
            }
            const c = await fileAllows(sentSnap, by);
            if (moved()) { if (sent !== null) return sentSnap; throw fail(new RoomBlocked('채팅방이 바뀌어서 저장하지 않았어요.')); }
            // v0.7.0-b2b: the file took away SavePoint hides the page still had (shown now, fileAllows): nothing more is sent.
            if (c.ok && c.released?.length) { setSeen(c.r.snap); const e = new RoomBlocked(RELEASED_HELD); e.released = true; throw fail(e); }
            if (!c.ok) {
                blockRoom(c.why, c.at);
                throw fail(new RoomBlocked(c.why === 'error' || c.why === 'empty'
                    ? '서버의 채팅 파일을 다시 읽지 못해서 더 저장하지 않았어요.'
                    : c.why === 'busy' ? `${BUSY_TEXT} 그래서 더 저장하지 않았어요.`
                    : `서버의 채팅 파일에 이 화면에 없는 내용이 생겨서 더 저장하지 않았어요.${whyDetail(c.why, c.at)}`));
            }
            // v0.6.91: the file just read (and made `gate.seen`) — a base for settleWrite when it holds this write.
            // v0.6.104: made `gate.seen` here, after `moved()` above (no longer in fileAllows).
            if (gateHere()) setSeen(c.r.snap);
            adopted = c.r;
            // v0.7.0-b3d3 (review of b3d2, P2): is the file just read the very copy this write sent last (it landed after SillyTavern saved
            // a newer page)? Compared here on its own, whether covers passed or not: a guard does not read this page's own older copy as a
            // change made elsewhere.
            own = !!sentSnap && ownCopy(sentSnap, c.r.snap);
            fileMeta = c.r.meta ?? null;   // v0.6.102: a resend carries the metadata of the read that cleared it
            // SillyTavern started writing again during the read: wait for it and look again.
            if (stScript?.isChatSaving) continue;
        }
        // From here to the request nothing waits: the room checked is the room whose file is sent.
        // v0.7.0-b1c (review of b1b, P1-2): a queued change's new hides resting on a message changed since go back first.
        // v0.7.0-b1e (review of b1d, P3): nothing of the change is left to send, nothing was sent yet and SillyTavern did not save
        // meanwhile: no write at all. Once a copy went out, or SillyTavern saved the page (it may have carried the new hides),
        // a copy is still sent to take them back.
        // v0.7.0-b2a3 (review of b2a2, P2): before the first request's check (which sets a queued change's held hides) the room must
        // be one a copy can be made of: otherwise nothing is set on the page and no request is made (`noTarget`). No wait from here
        // to chatTarget below, so a room ready here is ready there.
        if (guard && sent === null && !chatReady()) { const e = new RoomBlocked('채팅방이 아직 다 열리지 않아서(메시지나 채팅 파일 고유값이 없음) 저장하지 않았어요.'); e.noTarget = true; throw fail(e); }
        // v0.7.0-b3c1a (review of b3c1, P1): a guard may stop a copy sent again ('stop'): what was sent stays, nothing more goes
        // (`fitHeld`). `file`: the chat file this round read (null when nothing was waited for: the caller's own read is the base).
        const g = guard ? guard({ sent: sent !== null, file: adopted, own: !!adopted && own }) : true;
        if (g === false && sent === null) { const e = new RoomBlocked('nothing to send'); e.nothingSent = true; throw fail(e); }
        if (g === 'stop' && sent !== null) { const e = new RoomBlocked(FIT_TEXT.held); e.fitHeld = true; throw fail(e); }
        const t = chatTarget(fileMeta), tSnap = t ? t.snap : null;
        if (sent !== null && (!t || t.body === sent)) return sentSnap;
        if (!t) throw fail(new RoomBlocked('채팅방이 아직 다 열리지 않아서(메시지나 채팅 파일 고유값이 없음) 저장하지 않았어요.'));
        // v0.6.83: the request is made ready first; an error there sent nothing.
        const headers = serverHeaders();
        let r;
        sents.push(tSnap);
        const tick = delTick;
        try { r = await fetch(t.url, { method: 'POST', cache: 'no-cache', headers, body: t.body }); }
        catch (e) { throw lost(e instanceof Error ? e : new Error(String(e)), tSnap); }
        if (!r.ok) {
            let why = '';
            try { why = (await r.json())?.error || ''; } catch { /* not json */ }
            if (why === 'integrity') {
                // Refused before anything was written (SillyTavern checks the integrity first).
                if (!moved()) blockRoom('integrity');
                throw fail(new RoomBlocked('서버의 채팅 파일이 이 방과 다른 파일이라서(고유값 다름) 저장하지 않았어요. 방을 다시 열거나 새로고침해 주세요.'));
            }
            const text = `서버가 채팅 파일 저장을 거절했어요 (${r.status}${why ? `: ${String(why).slice(0, 120)}` : ''})`;
            // v0.6.83: SillyTavern's own 500 (its save handler's catch-all, by its exact message) ends the request,
            // but alone does not tell whether the file was written: the caller reads it (settleWrite; the copy is in
            // `sents`). A gateway's answer (408, 502–504), or a 500 that is not SillyTavern's, may come while the
            // request is still on its way: as no answer.
            if (r.status === 500 && why === ST_SAVE_500) throw fail(new Error(text));
            if (r.status === 500 || [408, 502, 503, 504].includes(r.status)) throw lost(new Error(text), tSnap);
            throw fail(new Error(text));
        }
        // v0.6.85: success is SillyTavern's own answer ({ ok: true }; a single chat up to 1.14.x: { result: 'ok' }). Anything else
        // with 200 (a login page of a proxy, an empty answer) may not come from SillyTavern: as no answer.
        let body = null;
        try { body = await r.json(); } catch { /* not json */ }
        if (!body || typeof body !== 'object' || !(body.ok === true || body.result === 'ok'))
            throw lost(new Error(`채팅 파일 저장에 실리태번의 성공 응답이 오지 않았어요 (${r.status})`), tSnap);
        sent = t.body; sentSnap = tSnap; landed = true;
        // v0.6.85: messages this page deleted after the request left stay this page's own deletions.
        if (!moved() && gateHere()) seenSent(tSnap, tick);
    }
    if (sent === null) throw fail(new Error('실리태번이 채팅 파일을 계속 저장하고 있어서 저장하지 못했어요.'));
    return sentSnap;
}
// v0.6.76: may this page go on writing over the file as it is now? Yes when the file holds nothing this
// page lacks (serverCovered's rule), or it is the copy this page itself sent last (that copy landed after
// SillyTavern saved a newer page: the file is this page's own, only older). { ok, why }.
// v0.6.80: the very copy sent (every message, mark and metadata key the same), not only something that copy
// covers: a file that lost a message since (deleted on another device) is not this page's copy.
const ownCopy = (sentSnap, file) => samePage(sentSnap, file, null);
// v0.6.102: a read whose keys SavePoint does not own differ from the page's is read once more. SillyTavern may have
// saved the page (with another extension's new value) while the first read was on its way back: that read still has the
// older value, which SavePoint would send (sendMeta) over the newer one. The second read is used when it succeeds.
// An extension that keeps a value on the page only (never saved) costs one more read per write.
// v0.6.103 (review P2): when that second read fails, the read fails (the caller's read error: it reads again or stops);
// the first read's older value is never used. (review P3): a read answered after the room changed is { why: 'moved' },
// and no second read is made for the other room.
const movedSince = (key, epoch) => roomKey() !== key || roomEpoch !== epoch;
async function readSettled(page = pageSnap) {
    const key = roomKey(), epoch = roomEpoch;
    const r = await readServerChat();
    if (movedSince(key, epoch)) return { ok: false, why: 'moved' };
    if (!r.ok || !foreignDiff(page(), r.snap)) return r;
    const again = await readServerChat();
    return movedSince(key, epoch) ? { ok: false, why: 'moved' } : again;
}
async function fileAllows(sentSnap = null, by = 'user') {
    // v0.6.103 (review P3): nothing of a read answered after the room changed reaches the room open now (`gate.seen`).
    const r = await readSettled();
    if (!r.ok) return { ok: false, why: r.why };
    const seen = gateHere() ? gate.seen : null, cut = gateHere() ? gate.cut : null, now = pageSnap();
    let c = covers(now, r.snap, MODULE, seen, cut);
    if (!c.ok && c.why !== 'gone' && sentSnap && ownCopy(sentSnap, r.snap)) c = { ok: true };
    if (c.ok && foreignMemory(r, now, seen)) return { ok: false, why: 'mem' };
    const rel = c.ok && gateHere() ? releasedOf(r, now, seen) : [];
    if (rel.length) freeReleased(rel, by);
    // v0.6.104 (review P3): the caller makes this file the base (`gate.seen`; today only writeChatFile), after its own check that the
    // room is still the one whose file was read: the room can change between readSettled's check and this line.
    if (genBusy(c)) return { ok: false, why: 'busy' };
    return c.ok ? { ok: true, r, released: rel } : { ok: false, why: c.why, at: c.at };
}
// v0.7.0-b2b: messages the page hides with SavePoint's mark whose hide the server file took away since it was last seen there
// (the same message, at the same place, in the last file seen, in this file and on the page): another device reset the room or
// showed them. A chat write sending the page now would hide them again on the server.
// v0.7.0-b2b1 (review of b2b, P1): also the messages the save turn running now is to hide again at its first request (its held
// hides, `heldNow`: shown on the page until then). Their server copy only has to be the same message as in the last file seen
// (the page may show it edited). P2: { m, user } — `user`: the file hides it still, without SavePoint's mark (the user hid it
// there after the release), so the page keeps it hidden and only SavePoint's marks go.
// v0.7.0-b2b2 (review of b2b1, P2-1): and every message the page shows that the file hides without SavePoint's mark now (it had
// SavePoint's hide in the last file seen): shown by a change of this turn (a reset's release) or on the page before it.
let heldNow = null;
function releasedOf(r, now, seen) {
    if (!seen?.hid || !r?.snap?.hid || !now?.plain) return [];
    const list = chat(), out = [], plan = new Set((heldNow?.() || []).map(v => v.m));
    for (let i = 0; i < list.length && i < r.snap.plain.length; i++) {
        const m = list[i];
        if (!m || !seen.hid[i] || r.snap.hid[i] || seen.plain?.[i] !== r.snap.plain[i]) continue;
        const pageHid = !!(m.is_system && m.extra?.[HIDE_KEY]), user = !!r.snap.sys?.[i];
        // v0.7.0-b2b2 (review of b2b1, P2-1): a message the page shows (a reset or rewind here took SavePoint's hide away, the user
        // opened it) that the file now hides without SavePoint's mark: a write sending the page would show it there. Not SavePoint's
        // hide to take away — held back the same way, whoever hid it.
        if (pageHid ? now.plain[i] !== r.snap.plain[i] : m.is_system || !(plan.has(m) || user)) continue;
        // v0.7.0-b2b3 (recheck 3): hidden again here after this tab's own temporary release, which SillyTavern saved: the file carries
        // that release's value, and the memory still covers the message. Not another device's release. Anything else (no value, another
        // tab's or an older one, a hide of the user's there, a memory that no longer covers it) is held back as before.
        const tok = liveTok.get(m), st = state();
        if (pageHid && !user && tok && r.snap.live?.[i] === tok && st && !st.review && st.lastIndex >= i) continue;
        out.push({ m, user });
    }
    return out;
}
// Shown on the page as the file has them, marked "shown by the server" (only a save or 👻 pressed hides them again; an automatic
// record or recount leaves them shown). No chat save is asked for here; the memory of the room is checked again.
// v0.7.0-b2b1 (review of b2b, P2): one the file hides without SavePoint's mark stays (or is made) hidden on the page with no mark
// of SavePoint's, so no later write puts the mark back and no reset or rewind takes the user's hide away.
const RELEASED_NOTE = '다른 곳(다른 기기나 탭)에서 SavePoint의 원문 숨김을 풀어서, 이 화면도 서버의 채팅 파일대로 맞췄어요.';
const RELEASED_HELD = `기억은 저장했어요. 하지만 ${RELEASED_NOTE} 이번 채팅 저장은 보류했어요.`;
// v0.7.0-b2b1: what freeReleased did in this save turn, done again when the turn ends (a change taken back in between restores the
// marks it set: a user's hide made on the page would go, a SavePoint mark taken off would come back).
let freedNow = [];
function fitReleased({ m, user }, all = chat()) {
    const i = all.indexOf(m);
    if (i < 0) return false;
    let n = false;
    const drop = k => { if (m.extra && typeof m.extra === 'object' && Object.hasOwn(m.extra, k)) { delete m.extra[k]; n = true; } };
    if (user) {
        if (!m.is_system) { setHidden(m, i, true); n = true; }
        [HIDE_KEY, HELD_KEY, VISIBLE_KEY].forEach(drop);
        return n;
    }
    if (m.is_system) { if (!m.extra?.[HIDE_KEY]) return false; setHidden(m, i, false); n = true; }
    drop(HIDE_KEY); drop(HELD_KEY);
    if (m.extra?.[VISIBLE_KEY] !== SERVER_SHOWN) { m.extra ||= {}; m.extra[VISIBLE_KEY] = SERVER_SHOWN; n = true; }
    return n;
}
// v0.7.0-b3b1b (review of b3b1a, P1): `by` comes from the caller that read the file; 'auto' only for a queued change's own reads
// and writes. A load's look, a QUICK backup's check, a background save, opening the room and `다시 확인` ask as the user.
function freeReleased(list, by = 'user') {
    const all = chat();
    let n = 0;
    for (const x of list) { if (fitReleased(x, all)) n++; freedNow.push(x); }
    if (!n) return 0;
    if (homeHere()) home.freed = true;
    ctx().swipe?.refresh?.(); refreshView();
    toastr.info(RELEASED_NOTE, 'SavePoint', { timeOut: 8000 });
    // v0.7.0-b3b1a (review of b3b1, P1): asked by the save flow itself (`auto`) only when its caller says so (b3b1b).
    Promise.resolve().then(() => recheckHome(by)).catch(() => {});
    return n;
}
// At the end of a save turn (writeEntry), in the room it ran in: what freeReleased did is done again after anything taken back.
function refitReleased() {
    const list = freedNow; freedNow = [];
    let n = 0;
    for (const x of list) if (fitReleased(x)) n++;
    if (n) { ctx().swipe?.refresh?.(); refreshView(); }
}
function genBusy(c) {
    // v0.6.90: a difference the reply being made explains (see serverCovered).
    return !c.ok && ['more', 'diff', 'meta'].includes(c.why) && mainBusy();
}
// v0.6.76: a write that failed once something may already be in the file (see writeChatFile `landed`) is
// never taken back on the page: the file is read. It holds this write (its receipt and record) and nothing
// the page lacks → done (null). It holds this write and something the page lacks → the room is blocked.
// It cannot be read or does not hold it → the usual "could not confirm" (markUnsure). Returns the error to
// throw, or null.
// v0.6.80: a room without a SavePoint memory has no receipt: there the file holds this write when it has the
// messages and marks sent (writeResult). A request that got no answer is never taken back and never called
// missing while the file is still as it was: it may land later (markUnsure noAnswer).
// v0.6.83: `copies` — the page as it was written and every copy actually sent (one sent after a wait may
// carry more, a translation added meanwhile): the file holds the write when it has any of them.
function holdsWrite(r, { copies, proof, before }) {
    if (!r.ok) return false;
    if (proof !== null && proof !== undefined) return r.proof === proof;
    return (copies || []).some(c => c && writeResult(c, before ?? null, r.snap, MODULE) === 'ok');
}
function writeHeld(x, { copies, proof, before, marks, written, status }) {
    // v0.6.92: does file read `x` hold this write? Its receipt (a write that made one), the copy sent, or in a room without
    // a memory the marks it set (marksInFile) — the same rule for the file after the write and for one read during it.
    // `status`: a save of SavePoint's status marks only (the receipt stays): held when the file has the memory part this
    // save wrote (it differs from the one before it), so SillyTavern saved the page after this change.
    if (holdsWrite(x, { copies, proof, before })) return true;
    // v0.7.0-b2c3: held by the marks alone ('marks', truthy): the file is not a copy sent, so SillyTavern saved the page with
    // these marks — a message the page got after the file read before this write is not proved to be in the file (vagueFrom).
    if ((proof === null || proof === undefined) && marksInFile(marks, written, x) === 'in') return 'marks';
    if (!status || !x?.ok || !before) return false;
    // v0.6.93: 'status' (truthy) — held by the status value alone. That value was on the page before the check that came
    // before this save, so SillyTavern may have saved it then: a message the page got after that check is not proved to
    // have been in the file (see vagueFrom).
    const mod = v => v?.meta?.[MODULE] ?? null, had = mod(before);
    return (copies || []).some(c => c && mod(c) !== had && mod(x.snap) === mod(c)) ? 'status' : false;
}
function vagueFrom(how, before) {
    // v0.6.93: a write held only by its status value (writeHeld 'status') proves nothing of the messages after the file read
    // before it: one of them missing from the file now may be deleted elsewhere or never saved yet. Until a file is the
    // base again (setSeen), every block is told as unclear (gateMessage, vagueWhy; v0.6.94: whatever is found first, not
    // only a 'gone' from this message on), never with "reload" (that would lose a message only this page has).
    // v0.7.0-b2c3: the same for a write held by its marks alone (writeHeld 'marks', the 🔖 writes since b2).
    return (how === 'status' || how === 'marks') && Array.isArray(before?.plain) ? before.plain.length : null;
}
function marksInFile(changes, written, r) {
    // v0.6.85: SavePoint's own marks a change set (changedMarks), looked up in the file: each message must be the
    // same one at the same place (the same message and swipe, SavePoint's parts aside). 'in' — every mark is as
    // the change left it (a mark turned off is in when it is absent); 'out' — every mark is as before; 'unsure'.
    // null: nothing to look at (no marks changed, the file not read).
    if (!changes?.length || !r?.ok || !Array.isArray(r.messages) || !written) return null;
    let now = 0, was = 0;
    for (const c of changes) {
        const f = r.messages[c.i];
        if (!f || typeof f !== 'object' || snapshot(null, [f], OWN_KEYS).plain[0] !== written.plain[c.i]) return 'unsure';
        const flags = ownFlags(f), info = Array.isArray(f.swipe_info) ? f.swipe_info : [];
        const have = [...c.marks.map(x => [flags[x.j], x]), ...c.swipes.map(x => [swipeKeep(info[x.k]), x])];
        for (const [h, x] of have) {
            if (sameMark(h, x.now)) now++;
            else if (sameMark(h, x.was)) was++;
            else return 'unsure';
        }
    }
    return now && !was ? 'in' : was && !now ? 'out' : 'unsure';
}
// v0.6.83: every failed write is settled by reading the file, not only one that may have landed. The change
// is taken back ('revert') only when the file shows it is not there: the file was read, does not hold it,
// and no request of this write can land any more (none sent, or each one answered). SillyTavern's own save
// may have put the change in the file even when every SavePoint request was refused: then it stays.
// Returns null (in the file, nothing foreign), 'revert', or the error to throw (the change stays on the page).
// A request with no answer keeps the room `pending` whatever the file shows (writeChatFile).
// v0.7.0-b2c2a (G): the check of a write cut off by leaving its room. A save or checkpoint run that left the room has said so
// already (noteLeftDuringRun), so it does not say this again in the new room (`away`); a button change says it.
function awayUnsure() { const e = new Unconfirmed('방을 옮겨서 마지막 저장이 채팅 파일에 들어갔는지 확인하지 못했어요. 그 방을 다시 열어 확인해 주세요.'); e.away = true; return e; }
async function settleWrite(e, { written, rev, proof, pre, key, epoch, marks = null, tick = delTick }) {
    const moved = () => roomKey() !== key || roomEpoch !== epoch;
    const away = () => e?.landed ? awayUnsure() : 'revert';
    if (moved()) return away();
    const r = await readServerChat();
    if (moved()) return away();
    const copies = [written, ...(e?.sents || [])].filter(Boolean);
    // v0.6.85: a room without a memory has no receipt. Where the file differs from every copy sent (SillyTavern
    // saved the page with this change and something more), the marks this change set decide: all there → in
    // the file; all as before → not there; anything else (moved, partly there) → cannot tell, nothing taken back.
    // v0.6.91: a receipt proves this write only when this write changed it. A background save of status marks only keeps
    // the file's receipt: there the content decides (the file must hold what was written), never the receipt.
    const own = proof !== null && proof !== undefined && proof !== pre?.proof ? proof : null;
    const status = own === null && proof !== null && proof !== undefined;
    const byMarks = own === null ? marksInFile(marks, written, r) : null;
    const holds = x => writeHeld(x, { copies, proof: own, before: pre?.snap, marks, written, status });
    const how = holds(r);
    if (how) {
        // v0.6.90: judged against writeBase, not a file read before this write reached the file.
        const answered = !!e?.answered, wb = gateHere() ? writeBase(answered, written, tick, e?.adopted, holds) : { base: null, cut: null };
        let c = covers(pageSnap(), r.snap, MODULE, wb.base, wb.cut);
        // The file is a copy this page sent (it landed over a newer save of SillyTavern's): nothing foreign.
        if (!c.ok && c.why !== 'gone' && copies.some(x => ownCopy(x, r.snap))) c = { ok: true };
        // v0.6.87: the change being in the file does not make the file a base for the next write: a memory there that
        // another device wrote (found by the marks, in a room without one) blocks the room instead of becoming `seen`.
        if (c.ok && foreignMemory(r, pageSnap(), wb.base)) c = { ok: false, why: 'mem' };
        if (c.ok && gateHere()) setSeen(r.snap);
        if (c.ok && !(gateHere() && gate.pending)) return null;
        // v0.6.90: blocked, what was written stays the base, so the next check finds the same deletion again.
        if (!c.ok && gateHere() && wb.written) { seenSince(written, tick); gate.vague = vagueFrom(how, pre?.snap); }
        if (!c.ok) blockRoom(genBusy(c) ? 'busy' : c.why, c.at);
        // v0.6.91: a difference the reply being made explains: the change is in the file; checked again after the reply.
        if (gateHere() && gate.status === 'busy' && !gate.pending) return null;
        return new RoomBlocked(`이번 변경은 채팅 파일에 저장했어요. 하지만 ${gateMessage()}`);
    }
    // Not in the file, and nothing of this write can land any more: shown not to be there.
    // v0.6.91: a background save of status marks that is not in the file is only reported: nothing of a memory to confirm.
    if ((!e?.landed || status) && r.ok && byMarks !== 'unsure') return 'revert';
    markUnsure({ rev, prevRev: pre?.rev ?? null, written, copies, marks, before: pre?.snap, proof, prevProof: pre?.proof, noAnswer: !!e?.noAnswer, answered: !!e?.answered, tick, adopted: e?.adopted, status });
    return new Unconfirmed(`저장은 보냈지만 채팅 파일에 들어갔는지 확인하지 못했어요(${e?.message || e}). 확인될 때까지 SavePoint는 새로 저장하지 않아요(자동 저장·QUICK 백업 포함). 잠시 뒤 다시 확인하고, 안 되면 새로고침해서 마지막 기록이 남아 있는지 봐 주세요.`);
}

// Every change to a room's memory goes through here.
// The memory (chat metadata) and the hide flags on messages are stored in the same chat file and
// written by the same request, so both are updated in the page first and then saved once; a file
// never ends up with one half of a change. If the save call throws, the previous state is put back.
// SillyTavern's saveMetadata() handles most server failures itself (it shows "Chat could not be
// saved" and returns normally). That case cannot be detected here: the change stays in the page and
// is written together with the next successful chat save. (v0.6.72: SavePoint now sends the file itself,
// see writeChatFile; a refused write throws. A write the server answered but did not keep is still found
// only by reading the file back: `verify`.)
// The automatic save file lives in the settings file and is only a convenience copy.
// v0.6.55: a change is a ⏪ rewind point only when it says so (`undoable` + `undoKind`): saves, a reset
// and a load. Edits made with buttons no longer take the one rewind step.
// v0.6.58: nothing is changed on the page (and so nothing can reach the file) until the room is
// confirmed against the chat file on the server (roomReady). `verify`: read the file back after the
// write (saves, a load, a reset, a rewind).
// v0.6.59: one room, one line. Each change waits for the ones before it (and for their read-back), then
// the file is checked, the change is applied and written, with nothing else in between. So the page never
// shows a change the file check has not passed, and what was checked is exactly what is written.
// v0.6.61: one rule for every change decided before its turn (after a question, an AI answer or a read):
// `still(pre)` is asked at its turn, after the file check and right before it is applied. Anything but
// true stops it with nothing changed (Stale; a string is the reason shown). The change itself works from
// the room's state at its turn (state()), never from objects taken before the wait.
async function transact(change, { undoable = false, undoKind = '', autosave: doAutosave = true, rehide = false, replay = false, snapshot = false, verify = false, still = null, stale = '', hides = true, grow = false, by = 'auto' } = {}) {
    const key = roomKey(), epoch = roomEpoch;
    const ready = gateOpen() || await roomReady();
    if (roomKey() !== key || roomEpoch !== epoch) throw new RoomBlocked('채팅방이 바뀌어서 이번 변경은 하지 않았어요.');
    if (!ready) throw new RoomBlocked(gateMessage());
    const entry = { change, undoable, undoKind, autosave: doAutosave, rehide, replay, snapshot, verify, still, stale, hides, grow, by, key, epoch };
    const queue = saveQueue(key, epoch);
    queue.pending.push(entry);
    const done = queue.chain.then(() => writeEntry(queue, entry)).finally(() => { const i = queue.pending.indexOf(entry); if (i >= 0) queue.pending.splice(i, 1); });
    queue.chain = done.catch(() => {});
    return done;
}
// v0.7.0-a (plan P2-3): a small change to the room's memory that is no ⏪ point (a status note, a mark), at its turn in
// the room's queue and worked out from the memory there then: `change(st)` gets state() at that turn and returns
// false to change nothing (the run that asked is over, the memory it was about was replaced). Before v0.7.0 these
// were made on the page at once and saved later (persistSoon), so SillyTavern could save them first in its own time.
// A note that cannot be written (the room is blocked, the write failed) is left out (console only): what it noted
// is shown again by the next one, as with a failed write before.
// `hides`: also bring the hide flags in line at that turn (the manual range needs it; a note does not).
// v0.7.0-a1 (review P1): `room` ({ key, epoch }): the room the note is about. Asked after a room change, it is left
// out: the same memory line can be in a branched room, so the line alone does not say the room.
function noteMem(change, why = 'note', { hides = false, room = null } = {}) {
    if (!hasChat()) return Promise.resolve(false);
    if (room && (room.key !== roomKey() || room.epoch !== roomEpoch)) return Promise.resolve(false);
    // v0.7.0-a1: resolves to null when the note could not be written (false: nothing to change; else written).
    return transact(() => { const st = state(); return st ? change(st) : false; }, { undoable: false, autosave: false, hides })
        .catch(e => { console.warn(`[SavePoint] ${why} not saved`, e?.message || e); return null; });
}
// v0.6.44: changes are written in order, one room queue at a time.
// v0.6.59: a change waiting in the queue is applied only at its turn. When a write fails, that change is
// taken back; edits made with buttons (`replay`) that are still waiting run at their turn on top of what
// is there then, and the other waiting changes are cancelled with the same error.
const saveQueues = new Map();
function saveQueue(key, epoch) {
    const id = `${key}|${epoch}`;
    if (!saveQueues.has(id)) saveQueues.set(id, { chain: Promise.resolve(), pending: [] });
    return saveQueues.get(id);
}
// v0.7.0-a (plan P2-3, pass mark 2): every change to the room's memory is made at its turn in the room's queue
// (applyEntry/restoreEntry). In test mode (`globalThis.__spStrict`, set by the browser mock) a memory that changed
// anywhere else is an error: the page's memory is compared with the one the queue last left (`by`, which only says
// which page wrote it, does not count). Checked before each queued change, before each chat file write and every 100 ms.
// A room loaded anew (another metadata object or room) is taken as it is.
const STRICT = !!globalThis.__spStrict;
let qTrust = { box: null, key: null, sig: null };
function memSig(box) {
    const st = boxMem(box);
    if (!st || typeof st !== 'object') return 'none';
    const { by: _by, ...rest } = st;
    return JSON.stringify(rest);
}
function trustQueue() { if (STRICT) { const box = pageBox(); qTrust = { box, key: roomKey(), sig: memSig(box) }; } }
function checkQueue(where) {
    if (!STRICT) return;
    const box = pageBox();
    if (box !== qTrust.box || roomKey() !== qTrust.key) { trustQueue(); return; }
    const sig = memSig(box);
    if (sig === qTrust.sig) return;
    let keys = [];
    try {
        const a = qTrust.sig === 'none' ? {} : JSON.parse(qTrust.sig), b = sig === 'none' ? {} : JSON.parse(sig);
        keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
    } catch { /* below */ }
    qTrust.sig = sig;
    const e = new Error(`[SavePoint strict] memory changed outside the room queue (${where}: ${keys.join(', ') || '?'})`);
    (globalThis.__spStrictErrors ||= []).push(e.message);
    setTimeout(() => { throw e; });
}
if (STRICT) setInterval(() => checkQueue('timer'), 100);
// v0.6.59: which page wrote a memory (see serverCovered: a memory in the file that this page never had).
const SESSION = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
// Applies one change to the page (memory, hide flags, injection, screen). false = nothing changed.
function applyEntry(entry) {
    const box = entry.box = pageBox();   // this room's memory store, even if the room changes later
    entry.prev = boxMem(box) ? clone(boxMem(box)) : undefined;
    // A save-time rescan may retire a previous manual visibility exception.
    // Keep those flags as well as visibility so a failed disk write restores
    // the exact pre-save state, including messages the user had opened.
    // v0.6.51: in manual mode an ordinary sync no longer hides anything new, so a failed write cannot
    // rebuild the old visibility from the memory alone: every change keeps the snapshot there.
    // v0.6.77: the same in every mode. Since v0.6.74 nothing hidden is shown again by the settings (hide off,
    // SavePoint off), so a failed reset, rewind or load could not hide again what it had shown; the next
    // save then wrote that. Every change now puts the exact hide flags back when it is taken back.
    // v0.6.81: only SavePoint's own marks (the hide flag, its four extra keys, the 🔶 mark on each swipe),
    // before the change and right after it (`entry.after`). Taken back are only the ones this change set and
    // nobody changed since; the rest of the message (a translation, a hide made by hand meanwhile) is left.
    entry.visibility = chat().map(m => ({ m, hadExtra: Object.hasOwn(m, 'extra'), flags: ownFlags(m), swipes: swipeMarks(m) }));
    entry.after = null;
    // v0.6.60: the change gets the file check made at its turn ({ snap, count, first, … }).
    // v0.7.0-a: `inApply` — memory tidy-ups (state()) and manual-hide bookkeeping (syncHide) happen only here.
    inApply++;
    try { const r = applyChange(entry); entry.applied = boxMem(box); return r; } finally { inApply--; }
}
let inApply = 0;
function applyChange(entry) {
    if (entry.change(entry.pre) === false) return false;
    const st = state();
    if (st) {
        if (entry.undoable && entry.prev) { const { undo: _u, undoInfo: _i, ...rest } = entry.prev; st.undo = clone(rest); st.undoInfo = { kind: entry.undoKind || 'edit', at: Date.now(), edits: 0 }; }
        // v0.6.55: memory changes made after the rewind point (they go back with it; the question says so).
        else if (st.undo && st.undoInfo && JSON.stringify(entry.prev?.undoInfo ?? null) === JSON.stringify(st.undoInfo) && JSON.stringify(entry.prev?.mem ?? null) !== JSON.stringify(st.mem)) st.undoInfo.edits = (st.undoInfo.edits || 0) + 1;
        st.rev = (entry.prev?.rev || 0) + 1;
        st.by = SESSION;
        // v0.6.61: this write's own receipt. A later read proves the write landed by this id and the record
        // it carried (memory, position), not by the status marks that change after it (see proofOf).
        st.wid = newId();
    }
    // v0.7.0-a: a note (noteMem) leaves the hide flags as they are; it only marks the memory.
    // v0.7.0-b2a (b2 design review P2): only a change that records or hides (a save, 👻) or may bring memory back (a rewind, a
    // load, the original accepted: `grow`) sets new hides; any other memory edit only takes hides away.
    if (entry.hides !== false) syncHide({ rehide: entry.rehide, grow: !!(entry.rehide || entry.grow) });
    entry.after = new Map(chat().map(m => [m, { flags: ownFlags(m), swipes: swipeMarks(m) }]));
    if (roomKey() === entry.key && roomEpoch === entry.epoch) refreshView();
    return true;
}
// [present, value] per mark: `is_system`, then HIDE · VISIBLE · HELD · KEEP in `extra`.
const markKeys = () => [HIDE_KEY, VISIBLE_KEY, HELD_KEY, KEEP_KEY];
function ownFlags(m) {
    const e = m.extra && typeof m.extra === 'object' ? m.extra : null;
    return [[Object.hasOwn(m, 'is_system'), m.is_system], ...markKeys().map(k => [!!e && Object.hasOwn(e, k), e?.[k]])];
}
function swipeMarks(m) {
    return new Map((Array.isArray(m.swipe_info) ? m.swipe_info : []).filter(x => x && typeof x === 'object')
        .map(x => [x, [!!x.extra && typeof x.extra === 'object' && Object.hasOwn(x.extra, KEEP_KEY), x.extra?.[KEEP_KEY], Object.hasOwn(x, 'extra')]]));
}
const sameMark = (a, b) => a[0] === b[0] && (!a[0] || a[1] === b[1]);
const swipeKeep = x => x && typeof x === 'object' ? [!!x.extra && typeof x.extra === 'object' && Object.hasOwn(x.extra, KEEP_KEY), x.extra?.[KEEP_KEY]] : [false, undefined];
// v0.6.85: the marks a change set, by place right after it (the page the write sends): per message its index,
// each changed mark (`j` as in ownFlags) and each changed swipe mark (`k`, the swipe's place), before and after.
function changedMarks(entry) {
    const out = [];
    if (!entry?.visibility || !entry.after) return out;
    const at = new Map(chat().map((m, i) => [m, i]));
    for (const v of entry.visibility) {
        const post = entry.after.get(v.m), i = at.get(v.m);
        if (!post || i === undefined) continue;
        const marks = [], swipes = [], info = Array.isArray(v.m.swipe_info) ? v.m.swipe_info : [];
        // v0.7.0-b1d (review of b1c, P3): only a mark still as the change left it (one taken back since, a stale hide that
        // went back, is not sent).
        const cur = ownFlags(v.m);
        v.flags.forEach((f, j) => { if (!sameMark(f, post.flags[j]) && sameMark(cur[j], post.flags[j])) marks.push({ j, was: f, now: post.flags[j] }); });
        for (const [x, was] of v.swipes) {
            const now = post.swipes.get(x), k = info.indexOf(x);
            if (now && k >= 0 && !sameMark(was, now) && sameMark(swipeKeep(x), now)) swipes.push({ k, was, now });
        }
        if (marks.length || swipes.length) out.push({ i, marks, swipes });
    }
    return out;
}
function putMark(o, k, [has, v]) {
    if (has) { if (!o.extra || typeof o.extra !== 'object') o.extra = {}; o.extra[k] = v; }
    else if (o.extra && typeof o.extra === 'object') delete o.extra[k];
}
// v0.6.62: the prompt and the window are worked out again from the memory any time; an error there is
// reported, but does not decide whether a change happened or was saved.
function refreshView() {
    try { refreshInjection(); } catch (e) { console.error('[SavePoint] prompt refresh failed', e); }
    try { render(); } catch (e) { console.error('[SavePoint] render failed', e); }
}
// Puts the page back to the state before `entry` (memory and, for a rescan, the hide flags).
// v0.6.81: a mark goes back only when it is still what this change left (entry.after); one changed since
// (by hand, by another change) stays. `extra` is never replaced: other keys in it (a translation) stay.
// A change that threw while it ran (no entry.after) is put back as it was.
// v0.7.0-b1d (review of b1c, P2-2): `hideOnly` — only the hide and its own marks (HIDE · VISIBLE · HELD) go back; 🔖 (KEEP,
// on the message and its swipes) stays as the change set it.
function restoreEntry(entry, { hideOnly = false } = {}) {
    // v0.7.0-b1c (review of b1b, P1-1): the memory goes back only while the one this change put there is still the page's
    // (a decision of the room since put its own memory there: that one stays).
    if (!Object.hasOwn(entry, 'applied') || boxMem(entry.box) === entry.applied) putBoxMem(entry.box, entry.prev);
    const here = roomKey() === entry.key && roomEpoch === entry.epoch;
    // v0.6.77: by where the message is now (one deleted meanwhile moves the ones after it).
    const where = here && entry.visibility ? new Map(chat().map((m, i) => [m, i])) : null;
    if (entry.visibility) entry.visibility.forEach(v => {
        const post = entry.after ? entry.after.get(v.m) : null;
        if (entry.after && !post) return;              // not in the room any more when the change ended
        const now = ownFlags(v.m), mine = i => !post || sameMark(now[i], post.flags[i]);
        if (mine(0) && !sameMark(now[0], v.flags[0])) {
            const at = where?.get(v.m) ?? -1;
            if (at >= 0) setHidden(v.m, at, !!v.flags[0][1]);
            if (v.flags[0][0]) v.m.is_system = v.flags[0][1]; else delete v.m.is_system;
        }
        markKeys().forEach((k, j) => { if (mine(j + 1) && !(hideOnly && k === KEEP_KEY)) putMark(v.m, k, v.flags[j + 1]); });
        if (!hideOnly) for (const [x, was] of v.swipes) {
            const left = post ? post.swipes.get(x) : was;
            if (!left) continue;                         // that swipe was replaced by the change
            const cur = [!!x.extra && typeof x.extra === 'object' && Object.hasOwn(x.extra, KEEP_KEY), x.extra?.[KEEP_KEY]];
            if (post && !sameMark(cur, left)) continue;
            putMark(x, KEEP_KEY, was);
            if (!was[2] && x.extra && typeof x.extra === 'object' && !Object.keys(x.extra).length) delete x.extra;
        }
        if (!v.hadExtra && v.m.extra && typeof v.m.extra === 'object' && !Object.keys(v.m.extra).length) delete v.m.extra;
    });
    return here;
}
// v0.7.0-b1: only the marks of `entry` go back; the memory stays as it is now (it is in its memory file).
function restoreMarks(entry, opts) {
    const keep = boxMem(entry.box);
    const here = restoreEntry(entry, opts);
    putBoxMem(entry.box, keep);
    trustQueue();
    return here;
}
// v0.7.0-b1c (review of b1b, P1-2): the new hides of `entry` (a message it hid) that rest on a message changed since the
// change (#0 up to the hidden one: edited, its swipe changed, deleted or moved) go back on the page. True when any did.
// Hides taken away and every other mark are left as the change set them.
// v0.7.0-b1e (review of b1d, P1-1): `all` — every new hide goes back (the memory they rest on is no longer the room's).
function dropStaleHides(entry, { all = false } = {}) {
    if (!entry?.visibility || !entry.after || !entry.order) return false;
    const list = chat(), order = entry.order;
    let first = all ? 0 : order.length;
    if (!all) for (let i = 0; i < order.length; i++) if (list[i] !== order[i] || entry.prints.get(order[i]) !== fingerprint(list[i])) { first = i; break; }
    if (first >= order.length) return false;
    const at = new Map(order.map((m, i) => [m, i]));
    const hid = f => f[0] && f[1] === true;
    const stale = entry.visibility.filter(v => {
        const post = entry.after.get(v.m), i = at.get(v.m);
        return post && i !== undefined && i >= first && hid(post.flags[0]) && !hid(v.flags[0]) && hid(ownFlags(v.m)[0]);
    });
    if (!stale.length) return false;
    // v0.7.0-b1d (review of b1c, P2-2): the hide only; a 🔖 changed by the same change stays.
    restoreMarks({ ...entry, visibility: stale }, { hideOnly: true });
    return true;
}
// ───────── H1 order (v0.7.0-b2a) ─────────
// A change that hides more writes its memory first and its new hides after it; one that hides less writes the release first
// and its memory after it. So the server never holds a hide its memory file does not cover: what is in between shows more.
const hidFlag = f => !!f && f[0] && f[1] === true;
// The new hides of `entry` (a message it hid), taken off the page right after the change (no wait in between). Returns them.
function holdNewHides(entry) {
    if (!entry?.visibility || !entry.after) return [];
    const list = entry.visibility.filter(v => { const post = entry.after.get(v.m); return post && hidFlag(post.flags[0]) && !hidFlag(v.flags[0]) && hidFlag(ownFlags(v.m)[0]); });
    if (list.length) restoreMarks({ ...entry, visibility: list }, { hideOnly: true });
    return list;
}
// Sets the held hides again (the memory is in its file now). Only on a message still as before the change (its hide marks as the
// hold left them, no 🔖 since) and resting on messages unchanged since the change (#0 up to it: dropStaleHides' rule).
// v0.7.0-b2a2 (review of b2a1, P1): returns { n: set, stale: left out because the message or what it rests on changed,
// setting: left out only because the hide setting of now does not ask for it, wait (b3d2): left out for a 🔖 waiting to be put back }.
function putHeldHides(entry, held) {
    const list = chat(), order = entry.order || [], at = new Map(list.map((m, i) => [m, i]));
    // v0.7.0-b2a1 (review of b2a, P2): the hide setting of now (hide off, SavePoint off, a larger "keep the latest N", a manual
    // range that no longer reaches) is asked again; what is hidden already is left as it is.
    const s = settings(), mode = hideModeOf(s), st = state();
    const can = !!(s.enabled && mode !== 'off' && st && !st.review && hasMemory(st.mem));
    let cutoff = can ? hideLimit(st, list) : -1;
    // v0.7.0-b2a2 (review of b2a1, P2): the manual range as syncHide works it out now (manualRange: a range older than the switch
    // to manual is taken again from what is hidden now), not the range kept in the memory.
    if (can && mode === 'manual') cutoff = Math.min(cutoff, manualRange(st, s, list, can).h.to, st.lastIndex);
    let first = order.length;
    for (let k = 0; k < order.length; k++) if (list[k] !== order[k] || entry.prints?.get(order[k]) !== fingerprint(list[k])) { first = k; break; }
    let n = 0, stale = 0, setting = 0, wait = 0;
    for (const v of held) {
        const i = at.get(v.m), post = entry.after?.get(v.m);
        if (i === undefined || i >= first || !post || kept(v.m)) { stale++; continue; }
        const now = ownFlags(v.m);
        if (![0, 1, 2, 3].every(j => sameMark(now[j], v.flags[j]))) { stale++; continue; }
        // v0.7.0-b3d1 (review of b3d, P2): nor on a message whose 🔖 waits to be put back (keepWait), as syncHide.
        // v0.7.0-b3d2 (review of b3d1, P3): counted apart (`wait`): left out as meant, not because anything changed.
        if (keepWait(v.m)) { wait++; continue; }
        if (i > cutoff) { setting++; continue; }
        setHidden(v.m, i, !!post.flags[0][1]);
        if (!post.flags[0][0]) delete v.m.is_system;
        [HIDE_KEY, VISIBLE_KEY, HELD_KEY].forEach((k, j) => putMark(v.m, k, post.flags[j + 1]));
        if (!v.hadExtra && v.m.extra && typeof v.m.extra === 'object' && !Object.keys(v.m.extra).length) delete v.m.extra;
        n++;
    }
    return { n, stale, setting, wait };
}
// Places past what the memory now covers (its last recorded message; none under review or without memory) where a hide of
// SavePoint's goes away: taken away by this change on the page, or (b2 design review P1-1) still in the server file read
// before the change (`pre`) on a message the page shows (an edited original showed it before its turn came).
function releasesOf(entry, pre) {
    const st = state(), floor = st && !st.review && hasMemory(st.mem) ? st.lastIndex : -1;
    const list = chat(), at = new Map(list.map((m, i) => [m, i])), out = new Set();
    for (const v of entry.visibility || []) {
        const post = entry.after?.get(v.m), i = at.get(v.m);
        if (post && i !== undefined && i > floor && hidFlag(v.flags[0]) && !hidFlag(post.flags[0]) && !v.m.is_system) out.add(i);
    }
    const msgs = Array.isArray(pre?.messages) ? pre.messages : [];
    list.forEach((m, i) => { if (i > floor && !m.is_system && msgs[i]?.is_system && msgs[i]?.extra?.[HIDE_KEY]) out.add(i); });
    return [...out];
}
// The page's memory goes back to the one before `entry` (while it is still the one the change put there); marks stay.
function restoreMemOnly(entry) {
    if (!Object.hasOwn(entry, 'applied') || boxMem(entry.box) === entry.applied) putBoxMem(entry.box, entry.prev);
    trustQueue();
    if (roomKey() === entry.key && roomEpoch === entry.epoch) refreshView();
}
// The release goes to the chat file and is read back before the memory is written. Throws when it is not proved there:
// shown not to be there → the whole change goes back; may be there → the memory goes back, the page keeps it shown, and the
// room writes nothing more until the file is read with it (markUnsure). The new hides are off the page all this time.
async function releaseFirst(queue, entry, pre) {
    const moved = () => roomKey() !== entry.key || roomEpoch !== entry.epoch;
    const marks = changedMarks(entry), rev = state()?.rev ?? null, tick = delTick;
    let written = sendSnap(pre.meta);
    const undoAll = e => {
        const here = restoreEntry(entry);
        trustQueue();
        for (const x of queue.pending) if (x !== entry && !x.replay && !x.cancelled) x.cancelled = new Error(`앞선 변경의 원문 숨김 풀기를 채팅 파일에 저장하지 못해서 이 변경도 취소했어요. (${e?.message || e})`);
        if (here) { ctx().swipe?.refresh?.(); refreshView(); }
    };
    const away = () => { restoreMemOnly(entry); return new Unconfirmed('방을 옮겨서 원문 숨김 풀기가 채팅 파일에 들어갔는지 확인하지 못했어요. 그 방을 다시 열어 확인해 주세요.'); };
    // v0.7.0-b2a1 (review of b2a, P1-1): the release sends the whole page, so it is checked like every chat write first:
    // SillyTavern's own write waited for, the memory file still the one this room last saw (another device's reset would make
    // the page's other hides stale), then the chat file read again; the write goes out over that read. Nothing sent otherwise.
    const gone = () => { restoreEntry(entry); trustQueue(); return cancelMoved(queue, entry); };
    await stIdle();
    if (moved()) throw gone();
    const memStill = async () => {
    const still = await homeStill();
    if (moved()) throw gone();
    if (!still.ok) {
        undoAll('memory file');
        throw new RoomBlocked(still.why === 'memRead' ? '기억 파일을 다시 읽지 못해서 이번 변경은 하지 않았어요. 잠시 뒤 다시 해 주세요.' : `이번 변경은 하지 않았어요. ${homeMessage() || '그사이 다른 곳에서 이 방의 기억 파일을 저장했어요. 방을 다시 열거나 새로고침해 주세요.'}`);
    }
    };
    await memStill();
    // v0.7.0-b2b: a wait for SillyTavern after the memory check checks the memory again.
    for (let k = 0; k < 3 && await stIdle(); k++) { if (moved()) throw gone(); await memStill(); }
    if (moved()) throw gone();
    let now;
    try { now = await serverCovered(pageSnap, undefined, { by: 'auto' }); } catch { now = { ok: false, why: 'error' }; }
    if (moved() || now.why === 'moved') throw gone();
    if (now.ok && now.released?.length) { undoAll('released'); throw new RoomBlocked(`이번 변경은 하지 않았어요. ${RELEASED_NOTE}`); }
    if (!now.ok) { undoAll(now.why); blockRoom(now.why, now.at); throw new RoomBlocked(`${gateMessage()} 이번 변경은 취소했어요.`); }
    pre = now;
    written = sendSnap(pre.meta);
    try { const last = await persist(pre.meta, null, 'auto'); if (last) written = last; }
    catch (e) {
        const err = await settleWrite(e, { written, rev, proof: null, pre, key: entry.key, epoch: entry.epoch, marks, tick });
        if (err === 'revert') { undoAll(e); throw new Error(`원문 숨김 풀기를 채팅 파일에 저장하지 못해서 이번 변경을 취소했어요. (${e?.message || e})`); }
        if (err) { restoreMemOnly(entry); throw err; }
        return;
    }
    if (moved()) throw away();
    const post = await readServerChat();
    if (moved()) throw away();
    const result = post?.ok ? writeResult(written, pre.snap, post.snap, MODULE) : 'unsure';
    if (result === 'failed') {
        if (gateHere()) setSeen(post.snap);
        undoAll('file unchanged');
        throw new Error('실리태번은 저장을 마쳤다고 했지만 채팅 파일은 그대로라서, 원문 숨김 풀기와 이번 변경을 취소했어요.');
    }
    if (result !== 'ok') {
        markUnsure({ rev, prevRev: pre.rev, written, before: pre.snap, proof: null, prevProof: pre.proof, answered: true, tick });
        restoreMemOnly(entry);
        throw new Unconfirmed('원문 숨김 풀기는 보냈지만 채팅 파일에 들어갔는지 확인하지 못해서 기억은 바꾸지 않았어요. 확인될 때까지 SavePoint는 새로 저장하지 않아요.');
    }
    if (gateHere()) {
        const c = fileBase(post, gate.seen);
        if (c.ok) setSeen(post.snap);
        else if (c.why === 'gone' || c.why === 'mem') { blockRoom(c.why); restoreMemOnly(entry); throw new RoomBlocked(`원문 숨김 풀기는 채팅 파일에 저장했지만 ${gateMessage()} 그래서 기억은 바꾸지 않았어요.`); }
    }
}
function cancelMoved(queue, entry) {
    const left = queue.pending.slice(Math.max(0, queue.pending.indexOf(entry)));
    const error = new Error(`채팅방을 옮겨서 이전 방의 마지막 변경 ${left.length}개는 저장하지 못했을 수 있어요. 그 방을 다시 열어 확인해 주세요.`);
    for (const x of left) x.cancelled = error;
    return error;
}
async function writeEntry(queue, entry) {
    if (entry.cancelled) throw entry.cancelled;
    const moved = () => roomKey() !== entry.key || roomEpoch !== entry.epoch;
    // v0.6.45: a write saves the room that is open; after a move it would save the other room.
    if (moved()) throw cancelMoved(queue, entry);
    // v0.6.83: a request of this room got no answer and may still land: nothing more is written here.
    if (gateHere() && gate.pending) throw new RoomBlocked(`${gateMessage()} 이번 변경은 하지 않았어요.`);
    // v0.6.58: an earlier write here could not be confirmed. Until the file is read and has it, nothing
    // more is written (a save that went on from an unconfirmed position could skip messages).
    if (gate.unsure) {
        await confirmUnsure();
        if (moved()) throw cancelMoved(queue, entry);
        if (gate.unsure) throw new Unconfirmed(gateMessage());
    }
    // v0.7.0-b1c (review of b1b, P1-1): a decision of this room's memory running now (`다시 확인`, a rename seen) is waited
    // for first (at most 10 s): the gate below then sees what it decided.
    await homeSettled(pageBox());
    if (moved()) throw cancelMoved(queue, entry);
    // An earlier check in this queue found the room blocked: it is checked again first.
    if (!gateOpen()) {
        const ok = await roomReady();
        if (moved()) throw cancelMoved(queue, entry);
        if (!ok) throw new RoomBlocked(`${gateMessage()} 이번 변경은 취소했어요.`);
    }
    // v0.6.58: before writing, the file on the server must hold nothing this page lacks (another device
    // went on, the room is still opening). v0.6.59: checked before the change is applied.
    // v0.6.76: SillyTavern's own write in progress is waited for before the file is checked (not between
    // the check and the write: the file could change while this waits).
    await stIdle();
    if (moved()) throw cancelMoved(queue, entry);
    freedNow = [];
    let pre;
    // v0.7.0-b3b2b (review of b3b2a, P2): `entry.by` — a turn that must not follow a reset elsewhere on its own (the old-memory tidy-up
    // an opening queues) reads with the user's rule: a release seen here stops the room (H2) instead of being followed and written.
    try { pre = await serverCovered(pageSnap, undefined, { by: entry.by }); } catch { pre = { ok: false, why: 'error' }; }
    if (moved()) throw cancelMoved(queue, entry);
    if (entry.cancelled) throw entry.cancelled;
    if (!pre.ok) { blockRoom(pre.why, pre.at); throw new RoomBlocked(`${gateMessage()} 이번 변경은 취소했어요.`); }
    // v0.7.0-b2b: hides the file took away (shown on the page now): nothing of this change is done; the memory is checked again.
    if (pre.released?.length) throw new RoomBlocked(`이번 변경은 하지 않았어요. ${RELEASED_NOTE} 다시 해 주세요.`);
    if (entry.still) {
        const ok = entry.still(pre);
        if (ok !== true) throw new Stale(typeof ok === 'string' ? ok : entry.stale || '기다리는 사이 대화나 기억이 바뀌어서 이 변경은 하지 않았어요. 다시 해 주세요.');
    }
    entry.pre = pre;
    // v0.6.62: an error while the change is applied takes the change back on the page too (otherwise
    // SillyTavern's next own save would write the half-applied state). Only the change and the hide flags
    // count here; refreshing the prompt and the window is kept apart (see applyEntry).
    // v0.7.0-b1c (review of b1b, P1-1): from the change on the page until its memory write is settled (taken back or kept)
    // the room's memory is not decided again: a decision then would put another memory on the page that this write's
    // outcome then takes back or writes over. One started during the checks above stops the change here (nothing applied).
    const hb = pageBox();
    if (!takeHome(hb)) throw new RoomBlocked('이 방의 기억을 다시 확인하는 중이라 이번 변경은 하지 않았어요. 잠시 뒤 다시 해 주세요.');
    // v0.7.0-b2a2 (review of b2a1, P1): no other pass sets a new hide in this room until the turn ends (endHold below).
    if (hb && typeof hb === 'object') holds.set(hb, entry);
    let turnFailed = false, plan = null;
    try {
    let applied, unsure = null, settled = false, written, marks, tick, rev, w, saved, relinked, mine = null, relinkedLate = false, unhidAfter = false;
    let held = [], released = false, heldWhy = null;
    const proof = null;
    // v0.7.0-b2a (H1): after a release went to the chat file first, only the new hides held back are left to send.
    const heldSet = new Set();
    const leftMarks = () => { const all = changedMarks(entry); if (!released) return all; const list = chat(); return all.filter(c => heldSet.has(list[c.i])); };
    // What a failed hide write takes back: every mark of the change, or after a release in the file, the new hides only.
    const takeBack = () => released ? restoreMarks({ ...entry, visibility: held }, { hideOnly: true }) : restoreMarks(entry);
    try {
    checkQueue('before a queued change');
    try { applied = applyEntry(entry); trustQueue(); entry.order = chat().slice(); entry.prints = new Map(entry.order.map(m => [m, fingerprint(m)])); }
    catch (e) {
        const here = entry.box ? restoreEntry(entry) : roomKey() === entry.key && roomEpoch === entry.epoch;
        trustQueue();
        if (here) {
            try { if (!entry.visibility) syncHide(); else ctx().swipe?.refresh?.(); } catch (x) { console.error('[SavePoint] hide after a failed change', x); }
            refreshView();
        }
        // A change that stopped itself on purpose (no longer valid) says so in its own words.
        throw e instanceof Cancelled ? e : new Error(`변경을 적용하다 오류가 나서 이번 변경을 취소했어요. (${e?.message || e})`);
    }
    if (applied === false) return false;
    // v0.7.0-b2a (H1; b1 review P1-5): the new hides of the change are taken off the page in the same moment (nothing waits in
    // between, so no save of SillyTavern's can carry them) and set again only once its memory is proved in its file.
    held = holdNewHides(entry);
    for (const v of held) heldSet.add(v.m);
    // v0.7.0-b2b1 (review of b2b, P1): every later read of the chat file in this turn checks these too (releasedOf).
    plan = () => held;
    heldNow = plan;
    if (held.length && roomKey() === entry.key && roomEpoch === entry.epoch) ctx().swipe?.refresh?.();
    // v0.7.0-b2a (H1; b2 design review P1-1): hides the new memory no longer covers — taken away by this change, or still in the
    // server file only (taken away on the page before, by an edited original) — are written to the chat file and read back
    // before the memory shrinks.
    const releases = releasesOf(entry, pre);
    if (releases.length) {
        await releaseFirst(queue, entry, pre);
        released = true;
        if (moved()) { restoreMemOnly(entry); throw cancelMoved(queue, entry); }
    }
    // v0.7.0-b1: the chat file holds no memory any more: a chat write is proved by the copy sent and the marks it set
    // (the rule of a room without a memory before), never by a memory receipt.
    written = sendSnap(pre.meta); marks = leftMarks(); tick = delTick;
    rev = state()?.rev ?? null;
    // v0.7.0-b1: the memory goes to the room's memory file first. A change of the memory alone (no hide or mark of
    // SavePoint's changed) never writes the chat file. Until b2 (H1 order) a change that also hides writes the chat file
    // after its memory: when that fails the memory stays (it is in its file) and only the marks go back.
    w = await homeWrite(entry);
    // v0.7.0-b1d (review of b1c, P1-2): the memory file this change wrote (its receipt), taken before anything can decide the
    // room again (freeHome): the chat write below checks the file against this one, not against the memory linked by then.
    mine = w.status === MEM_OK && entry.box?.line?.seen ? { box: entry.box, id: entry.box.id, ...entry.box.line.seen } : null;
    // v0.7.0-b1a (review P1-1): a room opened while the memory was on its way is never this change's room.
    // v0.7.0-b1a (review of b1a, P3): an error from here on is after the memory was written (`memSaved`: the notice says so).
    saved = e => { if (w.status === MEM_OK || w.status === UNREAD) e.memSaved = true; return e; };
    // v0.7.0-b1g (review of b1f, P1-1): another memory linked meanwhile: the page follows it, and this change ends with one notice
    // (not "saved").
    relinked = () => { if (roomKey() === entry.key && roomEpoch === entry.epoch) followHome(); return saved(new Relinked()); };
    if (moved() && !MEM_NOT_WRITTEN.has(w.status)) { if (!released) restoreMarks(entry); throw saved(cancelMoved(queue, entry)); }
    if (MEM_NOT_WRITTEN.has(w.status) && released) {
        // v0.7.0-b2a (H1): the release is in the chat file already: only the memory goes back (the messages stay shown, which the
        // old memory still covers: shown more, never hidden without memory).
        restoreMemOnly(entry);
        for (const x of queue.pending) if (x !== entry && !x.replay && !x.cancelled) x.cancelled = new Error(`앞선 변경을 기억 파일에 저장하지 못해서 이 변경도 취소했어요. (${homeWriteError(w)})`);
        if (roomKey() === entry.key && roomEpoch === entry.epoch) { refreshInjection(); render(); }
        throw w.status === 'moved' ? cancelMoved(queue, entry) : memBlocked(w, `원문 숨김은 풀어 저장했지만 ${homeWriteError(w)}`);
    }
    if (MEM_NOT_WRITTEN.has(w.status)) {
        const here = restoreEntry(entry);
        trustQueue();
        for (const x of queue.pending) if (x !== entry && !x.replay && !x.cancelled) x.cancelled = new Error(`앞선 변경을 기억 파일에 저장하지 못해서 이 변경도 취소했어요. (${homeWriteError(w)})`);
        if (here) { if (!entry.visibility) syncHide(); else ctx().swipe?.refresh?.(); refreshInjection(); render(); }
        throw w.status === 'moved' ? cancelMoved(queue, entry) : memBlocked(w, homeWriteError(w));
    }
    if (w.status !== MEM_OK) {
        // No answer (may still land), written but overwritten, or written but not read back: the memory stays as the page
        // has it; no new hide is set on top of a memory not proved to be in its file (P1-1).
        if (marks.length && !released) { restoreMarks(entry); if (roomKey() === entry.key && roomEpoch === entry.epoch) { ctx().swipe?.refresh?.(); refreshView(); } }
        if (w.status === UNREAD) { if (marks.length || held.length) toastr.info('기억은 저장했지만 다시 읽어 확인하지 못해서, 이번에는 원문을 숨기지 않았어요.', 'SavePoint', { timeOut: 8000 }); }
        else {
            for (const x of queue.pending) if (x !== entry && !x.cancelled) x.cancelled = new RoomBlocked(homeWriteError(w));
            render();
            throw new Unconfirmed(homeWriteError(w));
        }
    }
    // v0.7.0-b2a (H1; b2 design review P1-2): the memory is in its file (read back with this change's receipt): the new hides held
    // back are set again, each only where the message is still as the change left it (same room, same memory, no mark of it
    // changed since, #0 up to it unchanged).
    // v0.7.0-b2a1 (review of b2a, P1-2): set at the very moment the copy to send is made (below), after every wait and check:
    // until then nothing of them is on the page, so no edit and no save of SillyTavern's in between can carry them.
    const heldLeft = w.status === MEM_OK && held.length > 0 && !moved() && (mine ? sameHome(mine) : !entry.box?.line);
    if (!heldLeft) held = [];
    if ((!marks.length && !heldLeft) || w.status !== MEM_OK) {
        if (roomKey() === entry.key && roomEpoch === entry.epoch) { if (entry.autosave) autosave(state()); render(); }
        return true;
    }
    } finally { freeHome(hb); }
    // v0.7.0-b1c (review of b1b, P1-3): SillyTavern's own write is waited for before the memory file is read, not between
    // that read and the chat write (the gap another device's reset could fall in). Two files cannot be checked at once:
    // a gap stays (b2 checks it).
    await stIdle();
    if (moved()) { takeBack(); throw saved(cancelMoved(queue, entry)); }
    // P1-1: the memory file is still the one this room last saw, right before the chat file is written.
    // v0.7.0-b2b: and again after every wait for SillyTavern that follows (another device may write the memory in it).
    const onStill = still => {
    // v0.7.0-b1f (review of b1e, P2-2): another memory linked meanwhile — as right before the request (guard): only the new hides
    // go back; the other marks of the change (🔖, a hide taken away) still go out.
    if (!still.ok && still.why === 'relinked') {
        relinkedLate = true;
        held = [];
        if (dropStaleHides(entry, { all: true }) && roomKey() === entry.key && roomEpoch === entry.epoch) { ctx().swipe?.refresh?.(); refreshView(); }
        // v0.7.0-b1g (review of b1f, P1-1): the notice comes once, at the end of the change (Relinked).
        if (!leftMarks().length) throw relinked();
    } else if (!still.ok) {
        takeBack();
        if (roomKey() === entry.key && roomEpoch === entry.epoch) { ctx().swipe?.refresh?.(); refreshView(); }
        throw saved(new RoomBlocked(still.why === 'moved' ? '채팅방이 바뀌어서 원문 숨김은 저장하지 않았어요.' : still.why === 'memRead' ? '기억 파일을 다시 읽지 못해서 원문 숨김은 저장하지 않았어요(기억은 저장했어요).' : still.why === 'relinked' ? '기억은 저장했어요. 하지만 그사이 이 방의 기억을 다시 확인해서, 이번 원문 숨김은 저장하지 않았어요. 다시 세이브하면 맞춰요.' : `기억은 저장했어요. 하지만 ${homeMessage()}`));
    }
    };
    onStill(await homeStill(mine));
    // v0.7.0-b1a (review P1-1): the chat file is checked again right before it is written (the check before the change is
    // older than the memory write: another device may have added a reply since). The write goes out over this read only.
    {
        const away = () => { takeBack(); return saved(cancelMoved(queue, entry)); };
        if (moved()) throw away();
        for (let k = 0; k < 3 && await stIdle(); k++) {
            if (moved()) throw away();
            onStill(await homeStill(mine));
        }
        if (moved()) throw away();
        let now;
        try { now = await serverCovered(pageSnap, undefined, { by: 'auto' }); } catch { now = { ok: false, why: 'error' }; }
        if (moved() || now.why === 'moved') throw away();
        // v0.7.0-b2b: the file took away SavePoint hides the page still shows (another device's reset or unhide): this change's chat
        // write is held back whole (its other hides may rest on a memory being reset). Those messages are shown (serverCovered).
        if (now.ok && now.released?.length) {
            takeBack();
            if (roomKey() === entry.key && roomEpoch === entry.epoch) { ctx().swipe?.refresh?.(); refreshView(); }
            throw saved(new RoomBlocked(RELEASED_HELD));
        }
        if (!now.ok) {
            takeBack();
            blockRoom(now.why, now.at);
            ctx().swipe?.refresh?.(); refreshView();
            throw saved(new RoomBlocked(`기억은 저장했어요. 하지만 ${gateMessage()} 그래서 원문 숨김은 저장하지 않았어요.`));
        }
        pre = now; entry.pre = now;
        // v0.7.0-b2a1 (review of b2a, P1-2): another memory linked during the waits (`다시 확인` read another device's reset): the
        // held hides rest on this change's memory, so none is set, and with nothing else left to send the change ends with the
        // notice of a memory linked meanwhile.
        // v0.7.0-b2a2 (review of b2a1, P1): the held hides go on the page in the write itself, at its first request (guard below),
        // not here: writeChatFile still waits for SillyTavern and may read the file before that request.
        if (mine && !sameHome(mine)) { held = []; relinkedLate = true; }
        written = sendSnap(pre.meta); marks = leftMarks(); tick = delTick;
        if (!marks.length && !held.length) {
            if (relinkedLate) throw relinked();
            throw saved(new RoomBlocked('기억은 저장했어요. 하지만 그사이 원문이나 하이드 설정이 바뀌어서 원문 숨김은 저장하지 않았어요. 다시 세이브하면 맞춰요.'));
        }
        // v0.7.0-b1a (review of b1a, P1-4): a message edited since the change (on this page, maybe saved by SillyTavern
        // already): its new text is not what the memory recorded, so no hide goes out.
        // v0.7.0-b1c (review of b1b, P1-2): a new hide rests on every message from #0 to it (an edit before it rewinds the
        // memory from there), so the whole range is checked, not only the messages whose marks changed; the active swipe is
        // part of the fingerprint. Only new hides go back: a hide taken away (an edited message shown again) still goes out.
        if (dropStaleHides(entry)) {
            ctx().swipe?.refresh?.(); refreshView();
            written = sendSnap(pre.meta); marks = leftMarks();
            if (!marks.length && !held.length) throw saved(new RoomBlocked('기억은 저장했어요. 하지만 그사이 원문이 바뀌어서 원문 숨김은 저장하지 않았어요. 다시 세이브하면 맞춰요.'));
            toastr.info('그사이 원문이 바뀌어서 새로 숨기려던 원문은 숨기지 않았어요. 다시 세이브하면 맞춰요.', 'SavePoint', { timeOut: 8000 });
        }
    }
    try {
        // v0.6.76: a failure after the change may already be in the file is not taken back (settleWrite).
        // v0.7.0-b1c (review of b1b, P1-2): a copy sent again (SillyTavern saved meanwhile) is checked the same way right
        // before its request (writeChatFile).
        // v0.7.0-b1d (review of b1c, P1-1): given to this write only. A hide that goes back here also leaves the marks this write
        // is judged by (P3).
        // v0.7.0-b1e (review of b1d, P1-1): the memory this room is linked to right before each request must still be the one
        // this change wrote (`mine`): `다시 확인` may link another (a reset read on another device) while the chat file is read
        // here. Then every new hide goes back (the other marks still go out). True while anything of the change is left to send.
        // P2: a hide taken back after a copy went out (`unhidAfter`): the copy sent again carries the unhide.
        // v0.7.0-b2a2 (review of b2a1, P1): the held hides go on the page at the first call only — right before the first request,
        // with no wait left before it — and what is sent and checked (`marks`, `written`) is taken from there. A copy sent again
        // never sets them (it only takes back what went stale); a memory linked meanwhile sets none.
        let heldDone = false;
        const guard = ({ sent = false } = {}) => {
            // v0.7.0-b2a2: a change of a room with no memory line (no receipt: `heldLeft`'s rule) has nothing to compare with.
            const l = mine ? home.line : null, again = !mine ? !!entry.box?.line : home !== mine.box || home.id !== mine.id || !l?.seen || !!l.pending || !!l.stop || l.seen.rev !== mine.rev || l.seen.wid !== mine.wid || !!l.seen.missing !== !!mine.missing;
            if (again) relinkedLate = true;
            if (!heldDone) {
                heldDone = true;
                if (held.length && !again && !sent) {
                    heldWhy = putHeldHides(entry, held);
                    if (heldWhy.n) { ctx().swipe?.refresh?.(); refreshView(); }
                }
                written = sendSnap(pre.meta); marks = leftMarks(); tick = delTick;
            }
            if (dropStaleHides(entry, { all: again })) { marks = leftMarks(); if (sent) unhidAfter = true; ctx().swipe?.refresh?.(); refreshView(); }
            return marks.length > 0;
        };
        // v0.7.0-b1d (review of b1c, P2-1): the copy last answered with success is what the read back is compared with (a copy
        // sent again differs from the first: an old hide went back, or SillyTavern saved the page meanwhile).
        try { const last = await persist(pre.meta, guard, 'auto'); if (last) written = last; }
        catch (e) {
            // v0.7.0-b2a4 (review of b2a3, P2): no copy could be made before the first request, so the first check (which takes what is
            // sent and checked) never ran: what is read back is compared with the page after the last wait (SillyTavern may have saved
            // an edited message with its 🔖 meanwhile), never the one before it. The held hides stay unset.
            // v0.7.0-b2b: the same for a write held back before its first request (hides the file took away, the memory file changed).
            const stopped = e?.noTarget || e?.released || e?.memMoved;
            if (stopped && !heldDone) { written = sendSnap(pre.meta); marks = leftMarks(); tick = delTick; }
            if (e?.nothingSent) {
                if (relinkedLate && !sameHome(mine)) throw relinked();
                // v0.7.0-b2a2 (review of b2a1, P1): the held hides were left out only because the hide setting of now no longer asks
                // for them (hide off, a larger "keep the latest N", a smaller manual range) and nothing else of the change was left:
                // nothing to send, and the memory proved in its file is not reported as a failure.
                // v0.7.0-b3d2 (review of b3d1, P3): or only for a 🔖 waiting to be put back (its own turn writes it): the same.
                if (!relinkedLate && heldWhy && !heldWhy.n && !heldWhy.stale && (heldWhy.setting || heldWhy.wait)) settled = true;
                else {
                const err = new RoomBlocked(relinkedLate ? '기억은 저장했어요. 하지만 그사이 이 방의 기억을 다시 확인해서, 이번 원문 숨김은 저장하지 않았어요. 다시 세이브하면 맞춰요.' : '기억은 저장했어요. 하지만 그사이 원문이 바뀌어서 원문 숨김은 저장하지 않았어요. 다시 세이브하면 맞춰요.');
                err.kept = true; throw err;
                }
            } else if ((e?.released || e?.memMoved) && !e.sents?.length && !marks.length) {
                // v0.7.0-b2b: nothing but the held hides (never set) was left: nothing of the change is in the file.
                const err = new RoomBlocked(e.released ? `기억은 저장했어요. 하지만 ${RELEASED_NOTE} 이번 채팅 저장은 보류했어요.` : `기억은 저장했어요. 하지만 ${e.message}`);
                err.kept = true; throw err;
            } else if (e?.noTarget && !e.sents?.length && !marks.length) {
                // v0.7.0-b2a3 (review of b2a2, P2): no copy could be made before the first request, and the change had nothing but its
                // held hides to send (not set: the page shows them still). Nothing of it can be in the file, so nothing is read back
                // and the room is not locked as unconfirmed.
                const err = new RoomBlocked('기억은 저장했고, 채팅 요청은 만들지 못했어요(채팅방이 아직 다 열리지 않았어요). 다시 세이브하면 맞춰요.');
                err.kept = true; throw err;
            } else {
            const err = await settleWrite(e, { written, rev, proof, pre, key: entry.key, epoch: entry.epoch, marks, tick });
            if (err === 'revert') throw e;
            if (err) { err.kept = true; throw err; }
            // v0.7.0-b1e (review of b1d, P2): a copy that went out first is in the file, but the copy sent again to take its stale
            // hides back failed: the file may still hide them. Reported, not a success.
            if (unhidAfter) {
                const err2 = new RoomBlocked(`기억은 저장했어요. 그런데 그사이 원문이 바뀌어서 새로 숨긴 원문을 다시 풀어 저장하려 했는데 실패했어요(${e?.message || e}). 서버 채팅 파일에는 그 숨김이 남아 있을 수 있어요. 다음에 채팅이 저장되면(메시지를 보내면) 화면대로 맞춰져요.`);
                err2.kept = true; throw err2;
            }
            settled = true;
            }
        }
        if (entry.verify && !settled) {
            // SillyTavern reports most failed saves on screen and returns normally: read the file back.
            const post = moved() ? null : await readServerChat();
            const result = !post || moved() ? 'moved' : post.ok ? writeResult(written, pre.snap, post.snap, MODULE) : 'unsure';
            // v0.6.83: the copy answered with success never got in (the file is exactly as before): what the file
            // was last seen to be goes back to the file itself (that copy is not a base for deletions).
            // v0.6.89 (kept after review): a file exactly as before this write was written by someone who never saw it —
            // every write here changes the memory's rev or a message's marks, so a copy that saw it cannot equal the
            // file before. Messages this page has beyond it (sent with the write) were not deleted by anyone: the next
            // write puts them back. Blocking would leave them out of the file with the room stopped.
            // v0.6.90 (raised again in review, kept): another tab may also have seen such a message through SillyTavern's own
            // save and deleted it, leaving the file exactly as before. From here the two cannot be told apart; putting a
            // deleted message back is the smaller harm than losing one only this page has (README, known limits).
            if (result === 'failed') { if (gateHere()) setSeen(post.snap); throw new Error('실리태번은 저장을 마쳤다고 했지만 채팅 파일은 그대로예요'); }
            if (result === 'moved') unsure = { moved: true };
            else if (result === 'unsure') unsure = { rev, prevRev: pre.rev, written, before: pre.snap, proof, prevProof: pre.proof, answered: true, tick };
            else if (gateHere()) {
                // v0.6.87: the file read back becomes the base only when the page covers it against the base so far (the copy
                // last answered with success): a message deleted elsewhere since, or another device's memory, blocks the room
                // (the change itself is in the file). Anything that may still settle (SillyTavern not done saving the page)
                // leaves the base as it is.
                const c = fileBase(post, gate.seen);
                if (c.ok) setSeen(post.snap);
                else if (c.why === 'gone' || c.why === 'mem') { blockRoom(c.why); const err = new RoomBlocked(`이번 변경은 채팅 파일에 저장했어요. 하지만 ${gateMessage()}`); err.kept = true; throw err; }
            }
        }
    } catch (e) {
        // v0.7.0-b1c (review of b1b, P3): the memory is in its file whatever happened to the chat file (`memSaved`).
        if (e?.kept) throw saved(e);
        // v0.7.0-b1h (review of b1g, P2): another memory linked during the change (Relinked) goes on as it is: not a failed chat
        // write (no mark taken back, nothing waiting cancelled, no failure kept on the memory linked now).
        if (e?.name === 'Relinked') throw e;
        // v0.7.0-b1: the memory is in its file already: only the marks this change set go back.
        // v0.7.0-b2c2a (C): said for any mark (🔖, 🔶, a hide or its release), not only hides.
        const error = new Error(`기억은 저장했어요. 채팅 파일에 남은 변경을 저장하지 못해서 그 부분만 되돌렸어요. (${e?.message || e})`);
        const here = takeBack();
        trustQueue();
        // Waiting changes: button edits run at their turn on what is there then; the rest are cancelled.
        for (const x of queue.pending) if (x !== entry && !x.replay && !x.cancelled)
            x.cancelled = new Error(`앞선 변경을 채팅 파일에 저장하지 못해서 이 변경도 취소했어요. (${e?.message || e})`);
        if (here) {
            if (!entry.visibility) syncHide(); else ctx().swipe?.refresh?.();
            refreshInjection(); render();
        }
        throw saved(error);
    }
    if (unsure) {
        // v0.6.58: not taken back automatically: the file may have it.
        const error = unsure.moved ? awayUnsure() : new Unconfirmed('저장은 보냈지만 채팅 파일에 들어갔는지 확인하지 못했어요. 확인될 때까지 SavePoint는 새로 저장하지 않아요(자동 저장·QUICK 백업 포함). 잠시 뒤 다시 확인하고, 안 되면 새로고침해서 마지막 기록이 남아 있는지 봐 주세요.');
        if (!unsure.moved) markUnsure(unsure);
        throw saved(error);
    }
    // v0.7.0-b1g (review of b1f, P1-1): `다시 확인` linked another memory while this write was ending (the chat file read back):
    // the hides and the briefing follow that memory; the change is not reported as saved.
    if (mine && !sameHome(mine)) throw relinked();
    if (roomKey() === entry.key && roomEpoch === entry.epoch) { if (entry.autosave) autosave(state()); render(); }
    return true;
    } catch (e) {
        // Another memory linked meanwhile (Relinked) is not a failure: the page follows it (followHome), and what that skipped is
        // worked out at the end.
        if (e?.name !== 'Relinked') turnFailed = true;
        throw e;
    } finally {
        if (heldNow === plan) heldNow = null;
        // v0.7.0-b2b1: a turn held back over released hides ends in a failure (what it took back is fitted to the file again).
        if (turnFailed && roomKey() === entry.key && roomEpoch === entry.epoch) refitReleased(); else freedNow = [];
        endHold(hb, entry, !turnFailed);
    }
}
// v0.7.0-b1g (review of b1f, P1-1): the room is still on the memory a change wrote (`mine`: its box, id and receipt).
function sameHome(mine) {
    const l = home.line?.seen;
    return !!mine && home === mine.box && home.id === mine.id && !!l && l.rev === mine.rev && l.wid === mine.wid && !!l.missing === !!mine.missing;
}
// v0.6.46: what a button edit changed, as steps a replay can repeat safely.
// v0.6.59: a button edit is worked out on a copy of the memory shown when it was pressed, and these
// steps (its final values) are applied at its turn in the room's queue. Items in lists that have
// ids (scenes, parts, entities, records) are addressed by id, never by position: { id } in a path,
// { add, after } to insert, { remove } to delete. Lists without ids (points) are addressed by
// position only while their length and the item there are the ones the edit saw ({ i, len, sig }); a list that changed
// length there cannot be replayed. Anything that cannot be found makes the replay stop.
// v0.6.47: what an item without an id is (a point: its text and evidence), so a same-length list with
// other items in it is never taken for the one the edit saw.
const itemSig = x => JSON.stringify(x && typeof x === 'object' && 'text' in x ? [x.text, x.msgs ?? null, x.kind ?? null] : x);
const hasIds = l => Array.isArray(l) && l.length > 0 && l.every(x => x && typeof x === 'object' && typeof x.id === 'string');
function diffPaths(a, b, path = [], out = []) {
    if (JSON.stringify(a) === JSON.stringify(b)) return out;
    const obj = v => v && typeof v === 'object' && !Array.isArray(v);
    if (obj(a) && obj(b)) {
        for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
            if (!(k in b)) out.push({ path: [...path, k], del: true });
            else diffPaths(a[k], b[k], [...path, k], out);
        }
    } else if (Array.isArray(a) && Array.isArray(b) && (hasIds(a) || hasIds(b)) && [...a, ...b].every(x => x && typeof x.id === 'string')) {
        const ida = new Map(a.map(x => [x.id, x])), idb = new Set(b.map(x => x.id));
        for (const x of a) if (!idb.has(x.id)) out.push({ path, remove: x.id });
        b.forEach((x, i) => {
            if (ida.has(x.id)) diffPaths(ida.get(x.id), x, [...path, { id: x.id }], out);
            else out.push({ path, add: clone(x), after: i ? b[i - 1].id : null });
        });
    } else if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
        a.forEach((x, i) => diffPaths(x, b[i], [...path, { i, len: a.length, sig: itemSig(x) }], out));
    } else if (Array.isArray(a) || Array.isArray(b)) out.push({ path, unsafe: true });
    else if (path.length && typeof path.at(-1) === 'string') out.push({ path, value: clone(b) });
    else out.push({ path, unsafe: true });
    return out;
}
// Repeats those steps on `target`. Returns 'changed', 'same' (already so) or 'stop' (a target is
// gone, a list changed under it, or a step is not repeatable) — then nothing should be kept.
function applyPaths(target, patch) {
    let changed = false;
    const walk = path => {
        let o = target;
        for (const seg of path) {
            if (o === null || typeof o !== 'object') return null;
            if (typeof seg === 'string') o = o[seg];
            else if ('id' in seg) o = Array.isArray(o) ? o.find(x => x?.id === seg.id) : undefined;
            else o = Array.isArray(o) && o.length === seg.len && itemSig(o[seg.i]) === seg.sig ? o[seg.i] : undefined;
            if (o === undefined) return null;
        }
        return o;
    };
    for (const step of patch) {
        if (step.unsafe) return 'stop';
        if ('remove' in step || 'add' in step) {
            const list = walk(step.path);
            if (!Array.isArray(list)) return 'stop';
            if ('remove' in step) { const i = list.findIndex(x => x?.id === step.remove); if (i >= 0) { list.splice(i, 1); changed = true; } continue; }
            if (list.some(x => x?.id === step.add.id)) return 'stop';
            const at = step.after === null ? 0 : list.findIndex(x => x?.id === step.after) + 1;
            if (step.after !== null && at === 0) return 'stop';
            list.splice(at, 0, clone(step.add)); changed = true; continue;
        }
        const parent = walk(step.path.slice(0, -1)), k = step.path.at(-1);
        if (parent === null || typeof parent !== 'object' || typeof k !== 'string') return 'stop';
        if (step.del) { if (k in parent) { delete parent[k]; changed = true; } }
        else if (JSON.stringify(parent[k]) !== JSON.stringify(step.value)) { parent[k] = clone(step.value); changed = true; }
    }
    return changed ? 'changed' : 'same';
}
// v0.6.59: work that reads the memory now and writes its result later (a save, a translation, a rekey)
// starts only after the changes already asked for in this room are applied and written: a button edit
// still waiting its turn would otherwise be overwritten by a result worked out without it.
async function queueIdle() {
    const key = roomKey(), epoch = roomEpoch, q = saveQueues.get(`${key}|${epoch}`);
    for (let i = 0; q && q.pending.length && i < 50; i++) await q.chain;
    return roomKey() === key && roomEpoch === epoch;
}
function persistSoon() {
    clearTimeout(persistTimer);
    // v0.7.0-b3b2 (review of b3b1, P2-2): a stopped room (H2) gets no save timer: none is set, and one set before it stopped neither
    // runs nor is set again while a reply is made (checked before mainBusy). The same in saveChatSoon.
    if (h2Here()) return;
    const key = roomKey(), epoch = roomEpoch;
    // v0.6.59: the memory on this page changed outside the queue (notes, repairs): this page wrote it
    // (marked now, so a SillyTavern save of the page before our write still shows it as this page's).
    // v0.6.60: never on a room that is not confirmed yet: its first check compares the page's memory with
    // the file's (see foreignMemory).
    const mark = () => { const st = pageMem(); if (gateOpen() && st && typeof st === 'object') st.by = SESSION; };
    mark();
    persistTimer = setTimeout(function save() {
        if (roomKey() !== key || roomEpoch !== epoch || h2Here()) return;
        if (mainBusy()) { persistTimer = setTimeout(save, 1500); return; }
        guardedSave(pre => { mark(); return persist(pre.meta); });
    }, 300);
}
function saveChatSoon() {
    clearTimeout(chatSaveTimer);
    if (h2Here()) return;
    const key = roomKey(), epoch = roomEpoch;
    chatSaveTimer = setTimeout(function save() {
        if (roomKey() !== key || roomEpoch !== epoch || h2Here()) return;
        if (mainBusy()) { chatSaveTimer = setTimeout(save, 1500); return; }
        guardedSave(pre => persist(pre.meta));
    }, 500);
}
// v0.6.58: the small saves outside the queue (status notes, 🔖 repairs) follow the same rule: only a
// confirmed room, and only when the file holds nothing the page lacks.
// v0.6.59: they take their turn in the room's queue too, so they never run while a write before them is
// still being read back, and nothing else runs between their check and their write.
function guardedSave(write) {
    if (!gateOpen()) return Promise.resolve();
    const key = roomKey(), epoch = roomEpoch;
    const here = () => roomKey() === key && roomEpoch === epoch && gateOpen();
    const queue = saveQueue(key, epoch);
    const job = queue.chain.then(async () => {
        if (!here()) return;
        // v0.6.76: SillyTavern's write in progress first, then the file check (see writeEntry).
        await stIdle();
        if (!here()) return;
        // v0.7.0-b1 (P1-1): the memory file is still the one this room last saw; a chat write carries no memory receipt.
        // v0.7.0-b1a (review of b1a, P1-3): before the chat file is read, so the write goes out right over that read.
        // v0.7.0-b1c (review of b1b, P1-3): after SillyTavern's own write was waited for (above), not before it.
        const memStill = async () => {
            const still = await homeStill();
            if (!here()) return false;
            if (!still.ok) { console.warn('[SavePoint] chat save held: the memory file changed or could not be read'); render(); return false; }
            return true;
        };
        if (!(await memStill())) return;
        // v0.7.0-b2b: a wait for SillyTavern after the memory check checks the memory again.
        for (let k = 0; k < 3 && await stIdle(); k++) { if (!here() || !(await memStill())) return; }
        if (!here()) return;
        const pre = await serverCovered();
        if (!here()) return;
        // v0.7.0-b2b: hides the file took away (shown on the page now): nothing is written; the memory is checked again.
        if (pre.ok && pre.released?.length) { render(); return; }
        if (!pre.ok) {
            blockRoom(pre.why, pre.at);
            // v0.6.90: held back by a reply being made: no warning; saved again once the room is checked after it.
            if (pre.why === 'busy') gate.held = true; else warnBlocked();
            return;
        }
        const written = sendSnap(pre.meta), rev = state()?.rev ?? null, proof = null, tick = delTick;
        // v0.6.72: a save stopped because the room moved meanwhile is not an error of the new room.
        try { await write(pre); } catch (e) {
            // v0.7.0-b2b: held back before its first request (hides the file took away, the memory file changed): nothing sent.
            if ((e?.released || e?.memMoved) && !e.sents?.length) { render(); return; }
            let err = await settleWrite(e, { written, rev, proof, pre, key, epoch, tick });
            if (err === 'revert') err = e;
            if (err && roomKey() === key && roomEpoch === epoch) reportError(err);
        }
    });
    queue.chain = job.catch(() => {});
    return job;
}

// ───────── room gate (v0.6.58) ─────────
//
// SillyTavern saves a room by writing the whole chat file from the page. While a room is opening the
// page can already carry the new room's id with no messages; a phone and a PC can show the same room
// at different points; and some failed saves are only reported on screen. So:
// - CHAT_CHANGED only starts a check. The room counts as open when the chat file read from the server
//   is covered by the page (guard.js). Until then nothing in it is changed or written.
// - Every write first reads the file again and stops when it holds something the page does not.
//   Waiting is only for another read; time passing never allows a write.
// - Saves, loads, resets and rewinds read the file back after writing: 'ok', 'failed' (the file is as it
//   was: the change is taken back) or 'unsure' (the room stops saving until a later read confirms it).
// What remains open: another device may save in the moment between the read and the write; only the
// SillyTavern server could close that gap.
const OWN_KEYS = [HIDE_KEY, VISIBLE_KEY, HELD_KEY, KEEP_KEY, LIVE_KEY];
class RoomBlocked extends Error { constructor(m) { super(m); this.name = 'RoomBlocked'; } }
class Unconfirmed extends Error { constructor(m) { super(m); this.name = 'Unconfirmed'; } }
// v0.6.59: `seen` is the chat file as it was last confirmed (see covers: messages deleted elsewhere,
// and serverCovered: a memory written elsewhere); `why` is what blocked the room.
// v0.6.60: `cut` is the lowest message count this page went down to by deleting messages itself since
// `seen` was read (null: none); see covers.
// v0.6.83: `pending` — a write request of this room that got no answer (it may land at any time): no more
// SavePoint writes until the room is opened again.
const gate = { key: null, epoch: -1, status: 'idle', check: null, unsure: null, pending: null, warned: false, readied: false, changedAt: 0, seen: null, cut: null, cuts: [], why: '', at: null, held: false, vague: null };
function setSeen(snap) { gate.seen = snap; gate.cut = null; gate.cuts = []; gate.vague = null; }
// SillyTavern tells extensions after it deleted messages here (the count left). A deletion made on this
// page is not one made elsewhere.
// v0.6.85: each deletion is kept with its turn (`delTick`), so a copy answered with success becomes the base
// (seenSent) without forgetting the deletions made here after that copy was taken.
// v0.6.90: `delLog` keeps them for the room apart from `gate.cuts` (which a file read clears), so a copy taken
// before such a read still keeps the deletions made here after it (seenSince).
let delTick = 0, delLog = [];
function onMessagesDeleted() {
    if (!gateHere()) return;
    const n = chat().length;
    gate.cut = gate.cut === null ? n : Math.min(gate.cut, n);
    const d = { tick: ++delTick, n, key: gate.key, epoch: gate.epoch };
    (gate.cuts ||= []).push(d);
    delLog = [...delLog.filter(x => x.key === gate.key && x.epoch === gate.epoch), d].slice(-100);
}
function seenSince(snap, tick) {
    // The page as it was at `tick` becomes the base: deletions made here after it stay this page's own.
    const later = delLog.filter(x => x.tick > tick && x.key === gate.key && x.epoch === gate.epoch);
    setSeen(snap);
    gate.cuts = later;
    gate.cut = later.length ? Math.min(...later.map(x => x.n)) : null;
}
const seenSent = seenSince;
// v0.6.90: the base to judge a file that holds this write by. After a request answered with success it is `gate.seen`
// (that copy, or a file read since and checked against it). Without one, `gate.seen` is a file read before the write
// reached the file (even a read during the write, while SillyTavern saved): what was written is the base then, with
// the deletions made here after it. { base, cut }.
function writeBase(answered, written, tick, adopted = null, holds = () => false) {
    if (answered || !written) return { base: gate.seen, cut: gate.cut };
    // v0.6.91: a file read during this write that holds it (SillyTavern saved the page after the change: everything the
    // page had then) is newer than what was written; it stays the base while nothing replaced it.
    if (adopted && gate.seen === adopted.snap && holds(adopted)) return { base: gate.seen, cut: gate.cut };
    const later = delLog.filter(x => x.tick > tick && x.key === gate.key && x.epoch === gate.epoch);
    return { base: written, cut: later.length ? Math.min(...later.map(x => x.n)) : null, written: true };
}
const wait = ms => new Promise(r => setTimeout(r, ms));
function gateHere() { return hasChat() && gate.key === roomKey() && gate.epoch === roomEpoch; }
function gateOpen() { return gateHere() && gate.status === 'ready' && !gate.unsure && !gate.pending && homeOpen(); }
// v0.7.0-b1: the chat file side alone (what a chat file write needs; the memory file has its own line).
function chatOpen() { return gateHere() && gate.status === 'ready' && !gate.unsure && !gate.pending; }
function pageSnap() { return snapshot(ctx().chatMetadata, chat(), OWN_KEYS); }
function gateMessage() {
    if (!hasChat()) return '채팅방을 먼저 열어 주세요.';
    if (chatOpen() && !homeOpen()) return homeMessage();
    if (gateHere() && gate.pending) return `응답을 받지 못한 SavePoint 저장이 아직 채팅 파일에 도착할 수 있어요. 그 저장이 새 내용을 덮지 않도록, 이 방은 방을 다시 열거나 새로고침할 때까지 SavePoint가 저장하지 않아요.${vagueCopy()}`;
    if (gate.unsure) return gate.unsure.missing
        ? '직전 저장이 채팅 파일에 들어가지 않았어요. 새로고침하면 그 저장 전 상태로 돌아가요. 그때까지 SavePoint는 저장하지 않아요.'
        : '직전 저장이 채팅 파일에 들어갔는지 아직 확인하지 못했어요. 확인될 때까지 SavePoint는 저장하지 않아요. 잠시 뒤 다시 눌러 보고, 계속되면 새로고침해 주세요.';
    if (!gateHere() || gate.status === 'checking') return '방이 아직 다 열리지 않았어요. 잠시 뒤 다시 눌러 주세요.';
    if (gate.status === 'unknown') return `서버에서 이 방의 채팅 파일을 찾지 못해서(새 방인지 읽기 실패인지 알 수 없어요) 저장하지 않았어요. 방을 다시 열어 주세요.${vagueCopy()}`;
    if (gate.status === 'unread') return `서버에서 이 방의 채팅 파일을 읽지 못해서 저장하지 않았어요. 잠시 뒤 다시 하거나 방을 다시 열어 주세요.${vagueCopy()}`;
    if (gate.status === 'bad' && gate.vague !== null) return `채팅 파일과 이 화면이 맞지 않아서 SavePoint는 저장하지 않았어요.${vagueWhy()} 다른 곳에서 지운 메시지가 있을 수도 있고, 이 화면의 최근 메시지가 아직 채팅 파일에 저장되기 전일 수도 있어요. 새로고침하거나 방을 다시 열면 이 화면에만 있는 메시지가 사라질 수 있으니, 그 전에 최근 메시지를 복사해 두세요. 다시 누르면 채팅 파일을 다시 확인해요.`;
    if (gate.why === 'gone') return '다른 곳에서 지운 메시지가 이 화면에는 남아 있어서 저장하지 않았어요(저장하면 그 메시지가 되살아나요). 방을 다시 열거나 새로고침해 주세요.';
    if (gate.why === 'integrity') return '서버의 채팅 파일이 이 방과 다른 파일이라서(고유값 다름) 저장하지 않았어요. 방을 다시 열거나 새로고침해 주세요.';
    if (gate.why === 'mem') return '다른 기기에서 이 방의 SavePoint 기억을 저장해서 이 화면의 기억이 오래됐어요. 덮어쓰지 않도록 저장하지 않았어요. 방을 다시 열거나 새로고침해 주세요.';
    if (gate.status === 'busy') return `${BUSY_TEXT} 그동안은 저장하지 않고, 답변이 끝나면 다시 확인해요. 답변이 끝난 뒤 다시 해 주세요.`;
    return `서버의 채팅 파일에 이 화면에 없는 내용이 있어서 저장하지 않았어요.${whyDetail(gate.why, gate.at)} 다른 기기에서 이어졌거나 방이 덜 열렸을 수 있어요. 방을 다시 열거나 새로고침해 주세요.`;
}
function vagueCopy() {
    // v0.6.95: while gate.vague stands, a message that ends in "reopen or reload" for another reason (no answer, the file not
    // read or empty) still warns that a message only this page has may be lost: copy it first.
    return gateHere() && gate.vague !== null ? ' 이 화면의 최근 메시지가 아직 채팅 파일에 저장되기 전일 수 있어요. 새로고침하거나 방을 다시 열기 전에 최근 메시지를 복사해 두세요.' : '';
}
function vagueWhy() {
    // v0.6.94: while gate.vague stands (a status-only save left messages that may never have been saved), every block that
    // would say "reopen or reload" says this instead, whatever was found first: a reload loses what only this page has.
    // v0.6.95: the message never asks to send or edit: the difference may be another device's (a message, a memory, another
    // file), and SillyTavern's own save of this page would write over it.
    if (gate.why === 'gone') return Number.isInteger(gate.at) ? ` (채팅 파일에 없는 메시지: #${gate.at})` : '';
    if (gate.why === 'mem') return ' (다른 기기에서 이 방의 SavePoint 기억을 저장했어요)';
    if (gate.why === 'integrity') return ' (채팅 파일의 고유값이 이 방과 달라요)';
    return whyDetail(gate.why, gate.at);
}
function blockRoom(why, at = null) {
    if (why === 'moved' || !gateHere()) return;
    gate.status = why === 'empty' ? 'unknown' : why === 'error' ? 'unread' : why === 'busy' ? 'busy' : 'bad';
    gate.why = why;
    gate.at = at ?? null;
    if (why === 'busy') recheckAfterReply();
    render();
}
// v0.6.90: a room held back only by a reply being made is checked again once the reply is done and saved.
function recheckAfterReply() {
    const key = gate.key, epoch = gate.epoch;
    setTimeout(async function again() {
        if (gate.key !== key || gate.epoch !== epoch || gate.status !== 'busy' || !gateHere()) return;
        if (mainBusy()) { setTimeout(again, 1500); return; }
        await stIdle();
        if (gate.key !== key || gate.epoch !== epoch || gate.status !== 'busy' || !gateHere()) return;
        gate.check = verifyRoom();
        if (!(await gate.check) || gate.key !== key || gate.epoch !== epoch) return;
        render();
    }, 1500);
}
const BUSY_TEXT = '실리태번이 답변을 만드는 중이라 채팅 파일과 화면이 잠깐 달라요.';
// v0.6.90: which difference stopped the write, for the message (and the copied result).
function whyDetail(why, at) {
    if (why === 'more') return Number.isInteger(at) ? ` (파일에 메시지가 더 있어요: #${at}부터)` : ' (파일에 메시지가 더 있어요)';
    if (why === 'diff') return Number.isInteger(at) ? ` (메시지 #${at}의 내용이 화면과 달라요)` : ' (메시지 내용이 화면과 달라요)';
    if (why === 'meta') return at ? ` (채팅 정보 "${String(at).slice(0, 40)}"가 화면과 달라요)` : ' (채팅 정보가 화면과 달라요)';
    return '';
}
function warnBlocked() {
    if (gate.warned) return;
    gate.warned = true;
    toastr.warning(gateMessage(), 'SavePoint', { timeOut: 12000 });
}
// The room's chat file as the server has it. { ok, snap, count, rev } or { ok: false, why: 'empty' | 'error' }.
async function readServerChat() {
    try {
        const c = ctx(), file = typeof c.getCurrentChatId === 'function' ? c.getCurrentChatId() : c.chatId;
        if (file === null || file === undefined || file === '') return { ok: false, why: 'error' };
        let url, body;
        if (c.groupId !== undefined && c.groupId !== null && c.groupId !== '') { url = '/api/chats/group/get'; body = { id: file }; }
        else {
            const ch = c.characters?.[c.characterId];
            if (!ch) return { ok: false, why: 'error' };
            url = '/api/chats/get'; body = { ch_name: ch.name, file_name: file, avatar_url: ch.avatar };
        }
        const r = await fetch(url, { method: 'POST', headers: serverHeaders(), body: JSON.stringify(body) });
        if (!r.ok) return { ok: false, why: 'error' };
        const parts = splitFile(await r.json());
        if (!parts) return { ok: false, why: 'empty' };
        const mod = parts.meta?.[MODULE];
        return { ok: true, meta: parts.meta, snap: snapshot(parts.meta, parts.messages, OWN_KEYS), count: parts.messages.length, first: parts.messages[0], messages: parts.messages, rev: mod?.rev ?? null, by: mod?.by ?? null,
            proof: parts.meta ? proofOf(mod) : undefined };
    } catch { return { ok: false, why: 'error' }; }
}
// Reads the file until the page covers it, a few times while SillyTavern may still be saving.
// v0.6.59: compared with the file as last confirmed too (`gate.seen`): a message the file had then and
// lacks now was deleted elsewhere ('gone'), and a SavePoint memory in the file that is neither the one
// last confirmed nor this page's, and that this page did not write, was saved by another device ('mem').
// Neither goes away by waiting.
async function serverCovered(page = pageSnap, tries = [0, 500, 1500], { adopt = true, by = 'user' } = {}) {
    const key = roomKey(), epoch = roomEpoch;
    const moved = () => roomKey() !== key || roomEpoch !== epoch;
    let last = { ok: false, why: 'error' }, busy = false;
    for (const ms of tries) {
        if (ms) await wait(ms);
        if (moved()) return { ok: false, why: 'moved' };
        const r = await readSettled(page);
        if (moved()) return { ok: false, why: 'moved' };
        if (!r.ok) { last = r; continue; }
        const seen = gateHere() ? gate.seen : null, now = page();
        const c = covers(now, r.snap, MODULE, seen, gateHere() ? gate.cut : null);
        if (c.ok && foreignMemory(r, now, seen)) return { ok: false, why: 'mem' };
        // v0.7.0-b2b: hides the file took away since it was last seen are shown on the page now, before the file becomes the base.
        if (c.ok && gateHere()) { const rel = releasedOf(r, now, seen); if (rel.length) { r.released = rel; freeReleased(rel, by); } }
        // v0.6.87: `adopt: false` — a look before a change takes its turn (a load's questions): a write of this room may
        // be on its way, so the file is not made the base (its turn checks again).
        if (c.ok) { if (adopt && gateHere()) setSeen(r.snap); return r; }
        last = { ok: false, why: c.why, at: c.at };
        if (c.why === 'gone') return last;
        if (genBusy(c)) busy = true;
    }
    // v0.6.90: while SillyTavern is making a reply the page runs ahead of the file (a continued or swiped message grows
    // on the page only, a regenerated one is gone from it for a moment). That is not something foreign in the file:
    // 'busy' writes nothing and blocks nothing; the room is checked again once the reply is done (blockRoom).
    if (busy && ['more', 'diff', 'meta'].includes(last.why)) return { ok: false, why: 'busy', at: last.why === 'meta' ? last.at : undefined, was: last.why };
    return last;
}
// v0.6.60: on the first read of a room (nothing confirmed yet) the memory in the file must be the one the
// page loaded: nothing on this page changes it before the room is confirmed, so another memory there was
// saved after the page read the file (by another device), and a later write would put the older one back.
// v0.6.61: what proves a write landed: its receipt (wid, new for every write) and the record it carried.
// Status marks written later (the last checkpoint result, the check status) are left out, so SillyTavern
// saving the page afterwards does not hide a write that is there.
function proofOf(mod) {
    if (!mod || typeof mod !== 'object') return null;
    return hashString(canon([mod.wid ?? null, mod.mem ?? null, mod.lastIndex ?? null, mod.hashes ?? null, mod.floor ?? null]));
}
function foreignMemory(r, page, seen) {
    const mod = r.snap.meta?.[MODULE] ?? null;
    if (!seen) return gateHere() && !!r.snap.meta && mod !== (page.meta?.[MODULE] ?? null);
    if (mod === (seen.meta?.[MODULE] ?? null) || mod === (page.meta?.[MODULE] ?? null)) return false;
    return r.by !== SESSION;
}
function fileBase(r, base, cut = gateHere() ? gate.cut : null) {
    // v0.6.87: may a file read after a write become what the file was last seen to be? Only when the page covers it
    // against `base` (the base so far: the copy last answered with success, or the file last confirmed) and its
    // memory is not another device's. { ok } or { ok: false, why }.
    const now = pageSnap();
    const c = covers(now, r.snap, MODULE, base, cut);
    if (!c.ok) return c;
    return foreignMemory(r, now, base) ? { ok: false, why: 'mem' } : { ok: true };
}
function startRoomCheck() {
    clearTimeout(unsureTimer);
    Object.assign(gate, { key: roomKey(), epoch: roomEpoch, status: hasChat() ? 'checking' : 'idle', check: null, unsure: null, pending: null, warned: false, readied: false, changedAt: Date.now(), seen: null, cut: null, cuts: [], why: '', at: null, held: false, vague: null });
    if (hasChat()) gate.check = verifyRoom();
}
async function verifyRoom() {
    const key = gate.key, epoch = gate.epoch, before = gate.status;
    gate.status = 'checking';
    const r = await serverCovered();
    if (gate.key !== key || gate.epoch !== epoch || r.why === 'moved' || !gateHere()) return false;
    // v0.6.91: a background save held back by a reply goes through once the room is open, whatever opened it.
    if (r.ok) { if (before === 'bad' || before === 'unread' || before === 'unknown') resumed(); gate.status = 'ready'; gate.why = ''; gate.at = null; if (gate.held) { gate.held = false; persistSoon(); } } else blockRoom(r.why, r.at);
    // v0.7.0-b1 (P2-3): the memory is linked on the chat file just checked, before anything else is done in the room.
    if (r.ok && !gate.readied) { gate.readied = true; await linkHome(r); if (gate.key !== key || gate.epoch !== epoch || !gateHere()) return false; roomOpened(); }
    paintRoomLine();
    return r.ok;
}
// true when this room is confirmed and nothing is unconfirmed (checks again when needed).
// v0.6.59: the answer is for the room that was open when it was asked. If another room opens during the
// wait it is false, even when that other room is ready (a caller would otherwise change the wrong room).
async function roomReady() {
    if (!gateHere()) return false;             // opening: CHAT_CHANGED has not come for this room yet
    const key = roomKey(), epoch = roomEpoch;
    const same = () => roomKey() === key && roomEpoch === epoch && gateHere();
    if (gate.status === 'checking' && gate.check) await gate.check;
    else if (gate.status !== 'ready') { gate.check = verifyRoom(); await gate.check; }
    if (!same()) return false;
    if (gate.unsure) await confirmUnsure();
    return same() && gateOpen();
}
let unsureTimer = null;
function markUnsure(info) {
    clearTimeout(unsureTimer);
    gate.unsure = { ...info, at: Date.now(), tries: 0 };
    paintRoomLine();
    scheduleUnsureCheck();
    render();
}
function scheduleUnsureCheck() {
    const u = gate.unsure, delays = [3000, 10000, 30000];
    if (!u || u.missing || u.tries >= delays.length) return;
    const key = gate.key, epoch = gate.epoch;
    unsureTimer = setTimeout(async () => {
        if (gate.unsure !== u || gate.key !== key || gate.epoch !== epoch) return;
        u.tries++;
        if (!(await confirmUnsure()) && gate.unsure === u) scheduleUnsureCheck();
    }, delays[u.tries]);
}
// Reads the file for the unconfirmed write.
// v0.6.59: it landed only when the file holds the very memory that was written (its whole content, not
// only its revision number: another device can reach the same number with other content). The memory
// is written with the messages in one request, so finding it means the write went in.
async function confirmUnsure() {
    const u = gate.unsure;
    if (!u) return true;
    const r = await readServerChat();
    if (gate.unsure !== u || !gateHere()) return !gate.unsure;
    if (!r.ok) return false;
    // v0.6.61: by the write's receipt and record (proofOf), not by the whole memory: status marks the page
    // gets after the write (the "unconfirmed" note itself) may be saved over it by SillyTavern.
    // v0.6.80: a room without a memory (no receipt) by the messages and marks written (holdsWrite).
    const wrote = u.proof, had = u.prevProof, now = r.proof, byContent = wrote === null || wrote === undefined;
    // v0.6.92: one rule with settleWrite (writeHeld). A save of status marks only is never proved by the receipt it kept.
    const held = x => writeHeld(x, { copies: u.copies || [u.written], proof: u.status ? null : wrote, before: u.before, marks: u.marks, written: u.written, status: u.status });
    const landed = held(r);
    if (landed) {
        gate.unsure = null; clearTimeout(unsureTimer); resumed();
        // v0.6.60: finding the write confirms it, but that file becomes the base for the next writes only
        // when the page still covers it. What was written is the file as last confirmed: a message it had
        // that the file has lost since was deleted elsewhere (even when it was edited here meanwhile).
        // v0.6.87: never over another device's memory. v0.6.89: against one base — the newest copy known to be meant
        // for the file: a copy answered with success during this write (or a file read since) when there is one
        // (`gate.seen` moved on from the file read before the write), else what was written. A deletion this page made
        // before a later copy was sent is in that copy, so it is not taken for a deletion elsewhere.
        // v0.6.90: "newer" is told by a request answered with success (u.answered), not by `gate.seen` being another
        // object: a file read during the write (the same content as before it) is not a copy of this write.
        const wb = writeBase(u.answered, u.written, u.tick ?? delTick, u.adopted, held);
        const c = fileBase(r, wb.base, wb.cut);
        if (c.ok) {
            setSeen(r.snap);
            if (gate.pending) { toastr.warning(`직전 저장은 채팅 파일에 들어가 있어요. 하지만 ${gateMessage()}`, 'SavePoint', { timeOut: 15000 }); render(); return false; }
            toastr.success('직전 저장이 채팅 파일에 들어가 있는 걸 확인했어요. 다시 평소처럼 저장해요.', 'SavePoint');
            render(); scheduleAuto();
            return gateOpen();
        }
        // v0.6.87: what was written replaces only the file read before it (a newer base, a copy answered later, stays).
        if (wb.written) { seenSince(u.written, u.tick ?? delTick); gate.vague = vagueFrom(landed, u.before); }
        blockRoom(genBusy(c) ? 'busy' : c.why, c.at);
        if (c.why === 'gone' || c.why === 'mem') toastr.warning(`직전 저장은 채팅 파일에 들어가 있어요. 하지만 ${gateMessage()}`, 'SavePoint', { timeOut: 15000 });
        else toastr.success('직전 저장이 채팅 파일에 들어가 있는 걸 확인했어요. 다음 저장 때 채팅 파일을 한 번 더 확인해요.', 'SavePoint');
        return false;
    }
    // v0.6.92: a save of status marks only whose memory part is not in the file (still the one before it): nothing of a
    // memory to confirm, as when it is settled at once (settleWrite 'revert'). The room goes on as before.
    if (u.status && !u.noAnswer && u.before && (r.snap.meta?.[MODULE] ?? null) === (u.before.meta?.[MODULE] ?? null)) {
        gate.unsure = null; clearTimeout(unsureTimer); resumed();
        toastr.info('직전 저장(기록 상태 표시만 바뀐 저장)은 채팅 파일에 들어가지 않았어요. 기억은 바뀌지 않아서 다시 평소처럼 저장해요.', 'SavePoint');
        render(); scheduleAuto();
        return gateOpen();
    }
    // v0.6.93: a request that was answered (not one that may still land) and a file that is exactly this page: nothing on the
    // page is missing from the file and nothing in it is foreign, whatever happened to the write (SillyTavern saved a newer
    // status with the same messages). The file is the base; the room goes on.
    if (!u.noAnswer && samePage(sendSnap(r.meta), r.snap, null)) {
        gate.unsure = null; clearTimeout(unsureTimer); resumed();
        setSeen(r.snap);
        if (gate.pending) { toastr.warning(gateMessage(), 'SavePoint', { timeOut: 15000 }); render(); return false; }
        toastr.success('채팅 파일이 지금 화면과 같아져서 다시 평소처럼 저장해요.', 'SavePoint');
        render(); scheduleAuto();
        return gateOpen();
    }
    // A file still as it was: the write did not go in. v0.6.80: not for a request that got no answer (it may
    // still be on its way); that one stays unconfirmed.
    const asBefore = byContent ? !!u.written && !!u.before && writeResult(u.written, u.before, r.snap, MODULE) === 'failed'
        : now !== undefined && had !== undefined && now === had && wrote !== had;
    if (asBefore && !u.noAnswer && !u.missing) {
        u.missing = true; clearTimeout(unsureTimer);
        toastr.warning(gateMessage(), 'SavePoint', { timeOut: 15000 });
        render();
    }
    return false;
}
// What was put off until the room was confirmed (formerly done straight on CHAT_CHANGED).
function roomOpened() {
    if (!hasChat()) return;
    resumed();
    // v0.7.0-b1: a branch's memory is decided when the room is linked (linkHome); nothing of another room's is fixed up here.
    if (!homeOpen()) {
        // v0.7.0-b3b1 (H2): told once as the room opens (the window shows it with `다시 확인`).
        if (homeHere() && home.h2) toastr.warning(h2Text(home.h2), 'SavePoint', { timeOut: 12000 });
        refreshInjection(); render(true); return;
    }
    reconcile();
    // v0.7.0-b3b2 (b3 design): opening writes no chat file. Only what must be taken away is fitted on the page (as when following a
    // memory: no new hide, no save scheduled, no manual range queued); a user's own hide is kept. What the page tidied rides the next
    // save; new hides wait for the next save, checkpoint or 👻.
    syncHide({ release: true });
    const it = interruptedNote(state());
    if (it) toastr.info(`이 방의 지난 저장이 방을 옮기면서 중간에 멈췄어요 (#${it.from}부터 미저장). SavePoint에서 퀵세이브로 이어서 기록할 수 있어요.`, 'SavePoint', { timeOut: 10000 });
    refreshInjection(); render(true);
    // The "continue?" offer only for a confirmed room (it used to run on a timer that could fire while
    // the next room was still opening).
    clearTimeout(resumeTimer);
    const epoch = roomEpoch;
    resumeTimer = setTimeout(() => { if (epoch === roomEpoch && gateOpen()) offerResume(); }, Math.max(0, 700 - (Date.now() - gate.changedAt)));
}

// ───────── room home: the memory file (v0.7.0-b1) ─────────
//
// From v0.7.0 a room's memory lives in its own file in the user files folder (home.js, memfile.js), never in the chat file.
// The page keeps it in `home` (pageBox), for the room open now only. Opening a room (P2-3 order): the briefing of the
// room left is taken away (onChatChanged), the chat file is checked (verifyRoom), then the memory is linked here
// (decideRoom on that chat file, the chat file read again to see the decision still holds), and only then the source
// check, the hides and the briefing (roomOpened). Until it is linked nothing is written: a room held or not read shows
// why with `다시 확인`. The old memory in the chat file (chat metadata `savePoint`) is left as it is (an older version
// can still open the room) and is never written by SavePoint again (sendMeta sends the file's value).
// `status`: opening · linked · new (no memory file yet: made at the first change) · held · readFail · pending (a write
// of the memory got no answer: nothing more until the room is opened again) · stopped (a placement stopped).
let home = newHome();
function newHome() { return { key: roomKey(), epoch: roomEpoch, status: hasChat() ? 'opening' : 'idle', st: undefined, line: null, id: null, from: null, integrity: null, was: [], why: '', d: null, at: Date.now(), again: false, run: null }; }
// v0.7.0-b1 (P2-4): this room, or an earlier name of it (its AUTO and QUICK saves were made under that name).
function sameRoom(r) { return r === roomKey() || (homeHere() && home.was.includes(r)); }
function homeHere() { return hasChat() && home.key === roomKey() && home.epoch === roomEpoch; }
// May SavePoint change this room's memory now (as far as its memory file goes)?
function homeOpen() {
    if (!homeHere()) return false;
    // v0.7.0-b3b1 (b3 design, H2): linked, but the chat file and the memory disagree (h2Of): nothing is written until they agree.
    // v0.7.0-b3c1b (review of b3c1a, P1): a fit that saw the chat file's hides or 🔖 changed elsewhere stops the room until it is opened again.
    if (home.status === 'linked') return !!home.line && !home.line.pending && !home.line.stop && !home.h2 && !home.fitReopen && !home.fitCheck && !home.rescueCheck;
    return home.status === 'new' && !!home.id;
}
function homeMessage() {
    if (!hasChat()) return '채팅방을 먼저 열어 주세요.';
    if (!homeHere() || home.status === 'opening' || home.status === 'idle') return '이 방의 기억 파일을 아직 찾는 중이에요. 잠시 뒤 다시 해 주세요.';
    // v0.7.0-c4a: a rescue copy written, its chat file not read back yet.
    if (home.rescueCheck) return '기억 사본을 만든 뒤 채팅 파일을 다시 확인하는 중이에요. 잠시 뒤 다시 해 주세요.';
    if (home.status === 'pending' || home.line?.pending) return '응답을 받지 못한 기억 저장이 아직 기억 파일에 도착할 수 있어요. 그 저장이 새 기억을 덮지 않도록, 이 방은 다시 열거나 새로고침할 때까지 기억을 저장하지 않아요.';
    if (home.line?.stop === FIRST_UNSURE) return FIRST_UNSURE_TEXT;
    if (home.line?.stop === LINK_PART) return home.linkLate ? LINK_LATE_TEXT : LINK_PART_TEXT;
    if (home.line?.stop === MF_OVERWRITTEN && home.line.quiet) return QUIET_TEXT;
    if (home.line?.stop === MF_CONFLICT || home.line?.stop === MF_OVERWRITTEN) return '다른 곳(다른 기기나 창)에서 이 방의 기억 파일을 저장해서, 이 화면의 기억이 오래됐어요. 덮어쓰지 않도록 저장하지 않아요. 방을 다시 열거나 새로고침해 주세요.';
    if (home.status === 'new' && !home.id) return '이 방의 채팅 파일에 아직 고유값이 없어서 기억 파일을 만들 수 없어요. 메시지를 하나 보내거나 방을 다시 열어 주세요.';
    if (home.status === 'readFail') return '이 방의 기억 파일을 읽지 못했어요. 그래서 아무것도 저장하지 않고 자동 기록도 멈췄어요. 잠시 뒤 `다시 확인`을 눌러 주세요.';
    if (home.status === 'stopped') return `이 방의 기억 파일을 만드는 중에 멈췄어요(${home.why}). 그래서 아무것도 저장하지 않았어요. \`다시 확인\`을 눌러 이어서 해 주세요.`;
    if (home.status === 'held') return `이 방의 기억을 정하지 못해서 보류했어요: ${HOLD_TEXT[home.why] || home.why}. 그동안 아무것도 저장하지 않고 자동 기록도 멈춰요.${home.carry ? ' 채팅 목록에서 이름만 바꾼 같은 채팅이면 `이름 변경 이어서 연결`로 이어서 연결할 수 있어요.' : ''}${home.rescue && home.why === 'sameIntegrity' ? ' 다른 방의 기억이 기록한 원문이 이 방과 모두 같아요. 같은 이야기의 복제본이면 `이 방에 기억 복사해 복구`로 이 방에서 따로 쓰는 사본을 만들 수 있어요(다른 방의 기억은 그대로 둬요).' : ''}`;
    if (home.status === 'linked' && home.fitReopen) return FIT_TEXT.reopen + (chat().length > home.fitReopen.n ? FIT_TEXT.copy : '');
    // v0.7.0-b3c2: a changed original's fit wrote the memory file and could not read it back: the old H2 note would be out of date.
    if (home.status === 'linked' && home.fitCheck?.mem && home.h2?.why === 'source') return FIT_TEXT.checkMem + (chat().length > home.fitCheck.n ? FIT_TEXT.copy : '');
    if (home.status === 'linked' && home.h2) return h2Text(home.h2);
    if (home.status === 'linked' && home.fitCheck) return (home.fitCheck.mem ? FIT_TEXT.checkMem : FIT_TEXT.check) + (chat().length > home.fitCheck.n ? FIT_TEXT.copy : '');
    return '';
}
// v0.7.0-b3b1 (b3 design, H2): what the room's chat file (read by the link, server side) shows against the memory linked: a recorded
// original changed or gone (`source`, even with no hide), or a hide of SavePoint's the memory does not cover (`hides`). The memory is
// read as it is (not through state(): that can queue a tidy-up). A user's own hide (no mark), a shown original and a covered hide are
// left alone; `savepointLive` is no proof of anything. Read and worked out only: nothing is written.
function h2Of(st, msgs) {
    if (!st || st.v !== 1 || !Array.isArray(msgs)) return null;
    if (!st.review && st.lastIndex >= 0 && Array.isArray(st.hashes)) {
        for (let i = 0; i < st.hashes.length; i++) if (i >= msgs.length || st.hashes[i] !== fingerprint(msgs[i])) return { why: 'source', at: i };
    }
    const floor = !st.review && hasMemory(st.mem) ? st.lastIndex : -1;
    for (let i = floor + 1; i < msgs.length; i++) { const m = msgs[i]; if (m?.is_system && m.extra?.[HIDE_KEY]) return { why: 'hides', at: i }; }
    return null;
}
function h2Text(x) {
    return x.why === 'source'
        ? `기록한 원문 #${x.at}이(가) 이 방의 기억과 달라졌어요(다른 곳에서 고쳤거나 지웠을 수 있어요). 기억을 잘못 되감지 않도록 이 방은 저장과 자동 기록을 멈췄어요. \`원문과 기억 맞추기\`로 바뀐 곳부터 기억을 되감거나(되감을 수 없으면 검토로 바꿔요) 맞출 수 있어요. 원문을 되돌렸다면 \`다시 확인\`을 눌러 주세요.`
        : `기억이 기록하지 않은 메시지 #${x.at}이(가) SavePoint 숨김으로 남아 있어요(다른 곳에서 기억을 되돌렸거나 숨김이 복사됐을 수 있어요). 이 방은 저장과 자동 기록을 멈췄어요. \`원문과 기억 맞추기\`로 그 숨김을 풀거나, 다른 곳에서 정리한 뒤 \`다시 확인\`을 눌러 주세요.`;
}
const FIRST_UNSURE_TEXT = '서버가 저장을 수락했지만, 기억 파일을 다시 읽어 확인하지 못했어요. 다시 확인해 주세요. 확인될 때까지 이 방은 새로 저장하지 않아요.';
const LINK_PART_TEXT = '기억은 기억 파일에 저장했지만, 이 방과 기억 파일을 잇는 표시(이름표)를 저장하지 못했어요. `다시 확인`을 눌러 이어 주세요. 이어질 때까지 이 방은 새로 저장하지 않아요.';
const LINK_LATE_TEXT = '기억은 기억 파일에 저장했지만, 이 방과 기억 파일을 잇는 표시(이름표)를 저장하는 요청에 응답이 오지 않았어요. 그 요청이 늦게 도착할 수 있어서 다시 보내지 않아요. `다시 확인`으로 들어갔는지 볼 수 있고, 안 들어갔으면 방을 다시 열거나 새로고침해 주세요. 이어질 때까지 이 방은 새로 저장하지 않아요.';
const QUIET_TEXT = '서버는 기억 파일을 저장했다고 답했지만, 다시 읽어 보니 파일이 그대로라서 이번 변경은 저장하지 않았어요. 화면의 기억이 파일보다 앞서 있어서, 이 방은 다시 열거나 새로고침할 때까지 기억을 저장하지 않아요.';
const HOLD_TEXT = {
    integrity: '기억 이름표와 채팅 파일의 고유값이 달라요', copyChanged: '채팅 파일 속 예전 기억이 기억 파일을 만든 뒤에 바뀌었어요(예전 버전에서 저장했을 수 있어요)',
    integrityGone: '채팅 파일에 고유값이 없어서 같은 방인지 확인할 수 없어요', unproven: '같은 방이라는 증거가 없어요', memGone: '기억 이름표는 있는데 기억 파일이 없어요',
    homeDiff: '기억 파일이 다른 방의 것이에요', renamedAway: '이 이름의 방은 다른 이름으로 바뀌었어요', copyMoved: '이 방의 예전 기억이 이미 다른 방으로 옮겨졌어요',
    movedNoBody: '옮긴 기억 파일을 찾을 수 없어요', moveStarted: '기억을 옮기다 멈춘 흔적이 있는데 채팅 파일에 예전 기억이 없어요', sameIntegrity: '같은 고유값의 다른 방에 이미 기억이 있어요(가져온 사본일 수 있어요)',
    parentGone: '갈래 원래 방의 기억 파일이 없어요', branchUnproven: '갈래가 갈라진 곳까지 기억을 되돌릴 수 없어요', traces: '이 방에 SavePoint 흔적은 있는데 기억을 찾을 수 없어요',
    tagChanged: '기억 이름표가 그사이 바뀌었어요', otherOrigin: '같은 이름의 기억 파일이 다른 곳에서 만들어졌어요', unsure: '기억 파일을 쓴 뒤 다시 읽어 확인하지 못했어요', changing: '채팅 파일이 계속 바뀌고 있어요',
    linkLate: '이 방의 이름표 저장에 응답이 오지 않아서, 이름 바뀐 방의 기억을 옮기지 않았어요. 방을 다시 열거나 새로고침해 주세요',
    renameUnproven: '이름을 바꾸기 전 이 방의 기억이 맞는지 확인할 수 없어서 옮기지 않았어요(채팅 목록에서 이름을 바꿨거나, 그사이 다른 곳에서 저장했을 수 있어요). 기억 파일은 그대로 있어요',
    carryChanged: '이름 변경을 이어서 연결하려던 사이 기억이 이미 옮겨지는 중이어서 연결하지 않았어요. 기억 파일은 그대로 있어요',
    carryList: '이름 변경을 이어서 연결하기 직전에 채팅 목록을 읽지 못해서 연결하지 않았어요. 기억 파일은 그대로 있어요',
    carryGone: '채팅 목록에서 예전 이름의 채팅이 아직 보이거나 지금 이름의 채팅이 보이지 않아서 연결하지 않았어요. 기억 파일은 그대로 있어요',
    // v0.7.0-b4a3 (review of b4a2, P1): an agreed move cut off, picked up again: the chat list right before its links are written.
    carryResumeList: '이름 변경을 이어서 연결하던 기억을 마저 연결하기 전에 채팅 목록을 읽지 못해서 멈췄어요. 기억 파일은 지금 이름 쪽에 그대로 있어요. 잠시 뒤 `다시 확인`을 눌러 주세요',
    carryResumeGone: '이름 변경을 이어서 연결하던 기억을 마저 연결하려는데, 채팅 목록에 예전 이름의 채팅이 다시 보이거나 지금 이름의 채팅이 보이지 않아서 멈췄어요. 기억 파일은 지금 이름 쪽에 그대로 있어요. 채팅 목록을 확인한 뒤 `다시 확인`을 눌러 주세요',
    // v0.7.0-b4a3 (review of b4a2, P2): the links finished, the memory read again right before it is put on the page did not match.
    carryResumeChanged: '이름 변경을 이어서 연결하던 기억을 마저 연결하려는데, 그사이 기억 파일이나 연결 기록이 바뀌어서 아무것도 쓰지 않고 멈췄어요. 기억 파일은 그대로 있어요. `다시 확인`을 눌러 주세요',
    carryResumeDiff: '이름 변경을 이어서 연결한 뒤 기억 파일을 다시 읽어 보니 이 방의 기억이 아니었어요. `다시 확인`을 눌러 주세요',
    closesUnknown: '예전 버전에서 만든 기억이라, 이 이름을 떠난 다른 방의 기록과 섞이지 않았는지 확인할 수 없어요. 기억 파일은 그대로 있어요',
};
const MF_CONFLICT = CONFLICT, MF_OVERWRITTEN = OVERWRITTEN, MF_HELD = HELD;
function memIO() { return serverMemIO(fetch, serverHeaders); }
// What the decision reads from the chat file on the server (readServerChat): its identity, the old in-chat copy and the
// fingerprints of its messages.
function homeInput(r) {
    const meta = r.meta && typeof r.meta === 'object' ? r.meta : {}, old = meta[MODULE];
    const copy = old !== undefined && old !== null ? { hash: copyHash(old), ok: validState(old) } : null;
    // v0.7.0-b1c (review of b1b, P1-4): a rename made by a room that had taken over a name another room left is no proof for
    // that name's tag (`foreign`); a room seen leaving this name (and not back) means a chat here now is another (`left`).
    // v0.7.0-b1g (review of b1f, P1-2): a rename away from a name where a new room's own first write has started (`closed`) is no
    // proof for that name's tag any more (it may be the new room's).
    const addr = roomKey(), seen = renamesSeen(), list = seen.filter(x => x.to === addr && !x.foreign && !x.closed);
    // v0.7.0-b4a (b4 design): a rename the user may carry on by hand is the only record to this name (any kind) and a direct one (made
    // as A → B in one notice, its `to` never changed by a later rename, not taking over a name another room left).
    const only = seen.filter(x => x.to === addr).length === 1;
    // v0.7.0-b1d (review of b1c, P1-3): also from the rooms kept as having left a name (`leftSeen`), which a deleted chat or
    // the 20-record limit never takes away.
    const left = seen.find(x => x.from === addr && x.to !== addr && !x.foreign && !x.settled)?.to ?? leftSeen().find(x => x.from === addr && !x.foreign)?.to ?? null;
    // v0.7.0-b1i (review of b1h, P1): what was seen away from this name when the room was decided (`was`, closed ones too: the
    // settings may go back). A tag this opening writes here names those renames (`closes`), and once its memory is confirmed on
    // the server they are settled (clearLeft) — nothing seen later (this room's own A → C) is touched.
    const was = leftNow(addr);
    return { addr, was, closes: was.from.map(renameId), integrity: typeof meta.integrity === 'string' && meta.integrity ? meta.integrity : null, mainChat: typeof meta.main_chat === 'string' && meta.main_chat ? meta.main_chat : null,
        copy, traces: hasTraces(meta, r.messages || []), prints: (r.messages || []).map(fingerprint), renames: list.map(x => ({ from: x.from, to: x.to, id: renameId(x), mem: x.mem ?? null, direct: only && x.direct === true && !x.took })), left, old };
}
// The decision still holds for the chat file read again: the same identity and old copy, the same messages (more may follow).
function sameInput(a, b) {
    return a.addr === b.addr && a.integrity === b.integrity && a.mainChat === b.mainChat && canon(a.copy) === canon(b.copy) && a.traces === b.traces
        && b.prints.length >= a.prints.length && a.prints.every((h, i) => b.prints[i] === h);
}
// Renames seen on this device (SillyTavern tells only the device that renamed), kept in the settings.
function renamesSeen() { const s = settings(); if (!Array.isArray(s.renames)) s.renames = []; return s.renames; }
// v0.7.0-b1d (review of b1c, P1-3): rooms seen leaving a name on this device ({ from, to }, `to` following the room's later
// renames). Only the room coming back to the name (`to` is `from` again) or a new room of that name put in place here
// (firstWrite, `clearLeft`) takes one away; a deletion of the room's new name only stops `to` following (`gone`). Up to 200.
function leftSeen() { const s = settings(); if (!Array.isArray(s.leftNames)) s.leftNames = []; return s.leftNames; }
// v0.7.0-b1f (review of b1e, P2-1): a rename seen away from `addr` stays (it may still link the room under its new name) but is
// no reason any more to hold this name's own tag (`settled`).
// v0.7.0-b1g (review of b1f, P1-2 · P2): a new room's first write at `addr` (firstWrite) works only on what was there when it
// started (a rename seen while it waits, `addr → C` of this very room, is never touched). Before its tag can be written, the
// renames away from `addr` are closed (`closed`: decideRoom row 5 no longer reads this name's tag for them — it may be this
// room's soon). The write confirmed as this room's: they are settled, the takeover marks of renames to `addr` (`took`) and the
// rooms kept as having left `addr` go. Nothing of this room's written (a read failed, held before the tag): reopened. No
// answer or not proved either way: they stay closed.
function leftNow(addr) {
    const renames = renamesSeen();
    return { addr, from: renames.filter(x => x.from === addr && x.to !== addr), took: renames.filter(x => x.to === addr && x.took === addr), left: leftSeen().filter(x => x.from === addr) };
}
function closeLeft(addr) {
    const was = leftNow(addr), closed = was.from.filter(x => !x.closed);
    for (const x of closed) x.closed = true;
    if (closed.length) saveSettings();
    return { ...was, closed };
}
function reopenLeft(was) {
    for (const x of was.closed) delete x.closed;
    if (was.closed.length) saveSettings();
}
function clearLeft(was) {
    const list = leftSeen(), keep = list.filter(x => !was.left.includes(x));
    let touched = keep.length !== list.length;
    list.splice(0, list.length, ...keep);
    for (const x of was.from) if (!x.settled) { x.settled = true; touched = true; }
    for (const x of was.took) if (x.took === was.addr) { delete x.took; touched = true; }
    if (touched) saveSettings();
}
let leftRoom = null;
function onChatRenamed(data) {
    const n = renameNotice(data);
    const prev = leftRoom; leftRoom = null;
    if (!n) return;
    // v0.7.0-b3a2b (b3 design): this rename is of the room just left (its old name) to the room open now (the new name, as typed or
    // as the server cleaned it), the switch made right before the notice: its records keep that room's memory (`mem`). Any
    // other rename (one made in the chat list) has none, and decideRoom row 5 holds it.
    let mem = null;
    try {
        const addr = roomKey();
        if (prev && prev.addr === n.from && Date.now() - prev.at < 10000 && homeHere() && Date.now() - home.at < 10000 && addr !== n.from) {
            const [scope, name] = JSON.parse(addr), [toScope, typed] = JSON.parse(n.to);
            if (addr === n.to || scope === toScope && name === cleanName(typed)) mem = { id: prev.id, rev: prev.rev, wid: prev.wid };
        }
    } catch { /* not an address */ }
    const list = renamesSeen();
    // v0.7.0-b1c (review of b1b, P1-4): the room at `n.from` took that name over from another room that left it (`took`):
    // the tag of that name is the other room's, so this rename proves nothing for it (`foreign`).
    // v0.7.0-b1e (review of b1d, P1-2): also when a room seen leaving `n.from` is kept (leftSeen) — the rename that took the name
    // may be gone from the last 20. (A room coming back to its name has no record left at it.)
    const foreign = list.some(x => x.to === n.from && x.took === n.from) || leftSeen().some(x => x.from === n.from && !x.foreign);
    // v0.7.0-b1a (review of b1a, P1-5): a rename seen before names the room by its address then. That room has now left
    // `n.from`: its record follows it (A → B, then B → C is A → C), so another chat taking the name later (a copy renamed
    // to B) is never taken for it.
    // v0.7.0-b3a2b1 (review of b3a2b, P1-3): the memory kept for the earlier rename (`mem`) is dropped: this rename may be of another
    // chat under that name by now (renamed in the list). The room open now gets this notice's own record with its proof.
    // v0.7.0-b4a (b4 design): nor is it a direct record of a rename to its new `to` any more (`direct`: carried on by hand only then).
    for (const x of list) if (x.to === n.from) { x.to = n.to; delete x.mem; delete x.direct; }
    const left = leftSeen();
    for (const x of left) if (!x.gone && x.to === n.from) x.to = n.to;
    left.splice(0, left.length, ...left.filter(x => x.to !== x.from));
    if (n.from !== n.to) left.push({ from: n.from, to: n.to, at: Date.now(), ...(foreign ? { foreign: true } : {}) });
    // A room seen leaving `n.to` before and still elsewhere: this one takes over its name (A → B, a copy → A). A room coming
    // back to its own name (A → B → A) has its record at `n.to` again by now, so it is not taken for a copy.
    const took = list.some(x => x.from === n.to && x.to !== n.to && !x.foreign);
    list.push({ ...n, at: Date.now(), direct: true, ...(foreign ? { foreign: true } : {}), ...(took ? { took: n.to } : {}), ...(mem ? { mem } : {}) });
    // P2-4: the server may clean the typed name; the room reopened just before the notice is the renamed one when its
    // scope is the same (decideRoom row 5 still needs the old tag's integrity to be this room's).
    // v0.7.0-b1a (review P1-4): only when its name is the typed one as the server cleans it (cleanName). Another room open
    // then (a copy with the same integrity, opened just before another room was renamed in the list) is never taken.
    const addr = roomKey();
    if (addr && addr !== n.to && homeHere() && Date.now() - home.at < 10000) {
        try {
            const [scope, name] = JSON.parse(addr), [toScope, typed] = JSON.parse(n.to);
            if (scope === toScope && name === cleanName(typed)) {
                list.push({ from: n.from, to: addr, at: Date.now(), direct: true, ...(foreign ? { foreign: true } : {}), ...(mem ? { mem } : {}) });
                // v0.7.0-b1d: the room is at the name as the server cleaned it: its left record follows it from there.
                const mineLeft = left[left.length - 1];
                if (mineLeft && mineLeft.from === n.from && mineLeft.to === n.to) { mineLeft.to = addr; if (addr === n.from) left.pop(); }
            }
        } catch { /* not an address */ }
    }
    renamesSeen().splice(0, Math.max(0, list.length - 20));
    left.splice(0, Math.max(0, left.length - 200));
    saveSettings();
    if (!homeHere()) return;
    if (home.status === 'opening') home.again = true;
    else if (['held', 'new', 'readFail'].includes(home.status)) recheckHome();
}
// v0.7.0-b1a (review of b1a, P1-5): a chat deleted leaves its name free: a rename seen to it is no proof for a chat made
// under that name later. SillyTavern's notice names the file only (no character), so every scope's record goes.
// v0.7.0-b1c (review of b1b, P1-4): SillyTavern names the chat without ".jsonl" already (a chat named "x.jsonl" is sent as
// that): the name is taken as given.
function onChatDeleted(name) {
    const bare = String(name ?? '');
    if (!bare) return;
    const named = x => { try { return JSON.parse(x.to)[1] === bare; } catch { return false; } };
    // v0.7.0-b1d (review of b1c, P1-3): the room that left a name still left it; its record only stops following.
    let touched = false;
    for (const x of leftSeen()) if (!x.gone && named(x)) { x.gone = true; touched = true; }
    const list = renamesSeen(), keep = list.filter(x => !named(x));
    if (keep.length === list.length) { if (touched) saveSettings(); return; }
    list.splice(0, list.length, ...keep);
    saveSettings();
}
// A room's AUTO and QUICK saves (for a branch's memory): records with their memory and recorded position.
async function slotsOf(addr) {
    const rooms = new Set([addr, ...(home.wasOf?.get(addr) || [])]);
    const out = [];
    for (const e of listSaves().filter(x => rooms.has(x.room) && (x.auto || x.quick))) {
        try { const r = await readSave(e); if (r?.mem && r.pos) out.push({ id: e.id, mem: r.mem, pos: r.pos, updated: e.updated }); } catch { /* left out */ }
    }
    return out;
}
// Links the memory of the room open now. `r`: the chat file read that opened it.
// v0.7.0-b1a (review P1-2): one linking at a time per page of a room (`h.linking`, taken before the first wait; `owned`:
// the caller, recheckHome, took it). One asked meanwhile runs again in the same linking (h.again). A write of the memory
// that got no answer (h.line.pending) ends it: that room is decided again only when it is opened again.
async function linkHome(r0, owned = false) {
    const h = home, mine = () => homeHere() && home === h;
    if (!mine()) return;
    if (h.writing) return;
    if (h.linking && !owned) { h.again = true; return; }
    h.linking = true;
    try { await linkRounds(h, r0, owned); } finally { if (!owned) h.linking = false; }
}
async function linkRounds(h, r0, owned) {
    const mine = () => homeHere() && home === h;
    if (h.line?.pending) { setHome(h, 'pending'); return; }
    h.status = 'opening'; h.why = ''; if (!owned) h.again = false; h.wasOf = new Map(); h.h2 = null;
    // v0.7.0-b4a (b4 design): the user's consent to carry a rename on (carryRoom) is for this one decision only; the offer is made again
    // only by a decision that holds the room for it.
    const agreed = h.agree || null; h.agree = null; h.carry = null;
    // v0.7.0-c4 (c4 design): the same for the consent to a rescue copy (rescueRoom), given in this opening of the room only.
    const rescued = h.rescueAgree?.epoch === roomEpoch ? h.rescueAgree : null; h.rescueAgree = null; h.rescue = null;
    // v0.7.4-a1 (step ②): the same for the consent to link a save slot (slotLinkRoom); its body is read again for every decision.
    const slotPick = h.slotAgree?.epoch === roomEpoch ? h.slotAgree : null; h.slotAgree = null;
    let r = r0;
    for (let round = 0; round < 3; round++) {
        if (h.line?.pending) { setHome(h, 'pending'); return; }
        if (!r?.ok) { r = await readServerChat(); if (!mine()) return; if (!r.ok) { setHome(h, 'readFail'); return; } }
        // v0.7.4-a1 (GPT): never what the question was shown from — the slot read again now; decideRoom compares it with the copy agreed to.
        const slotted = slotPick ? await slotFresh(slotPick) : null;
        if (!mine()) return;
        const input = { ...homeInput(r), agreed, rescued, slotted }, files = new Map();
        const read = async name => {
            if (files.has(name)) return files.get(name);
            const res = await readUserFile(fetch, name, { headers: serverHeaders() });
            files.set(name, res);
            if (res?.kind === OK && res.data?.format === 'savepoint-mem' && res.data.home?.addr) h.wasOf.set(res.data.home.addr, res.data.home.was || []);
            return res;
        };
        let d;
        try { d = await decideRoom(input, read, { slotsOf }); } catch (e) { console.warn('[SavePoint] room decision', e); d = { verdict: 'readFail', row: -1 }; }
        if (!mine()) return;
        // P2-3: the chat file the decision was made on is still the one on the server (identity, old copy, messages).
        const again = await readServerChat();
        if (!mine()) return;
        if (!again.ok) { setHome(h, 'readFail'); return; }
        if (!sameInput(input, homeInput(again))) { r = again; continue; }
        h.d = d; h.integrity = input.integrity; h.prints = input.prints;
        // v0.7.4-a2 (GPT P2): the old in-chat copy this decision was made on (a slot consent is bound to it).
        h.copyHash = input.copy?.hash ?? null;
        // v0.7.0-c4a (review of c4, P2): a rescue copy is checked against the chat file read after it was written (below); until then the
        // room stays shut (`rescueCheck`: homeOpen false), so nothing resumes on the copy before that check.
        // v0.7.4-a1: a memory made from a picked slot is checked the same way.
        h.rescueCheck = d.rescued === true || d.slotted === true; h.rescueLost = false;
        try { await actHome(h, d, input, files); }
        catch (e) { console.warn('[SavePoint] room link', e); if (mine()) setHome(h, 'readFail'); }
        if (!mine()) { h.rescueCheck = false; return; }
        if (h.status !== 'linked' || !h.line || h.line.pending || h.line.stop) h.rescueCheck = false;
        if (h.line?.pending) { if (h.status !== 'pending') setHome(h, 'pending'); return; }
        if (h.again && h.status !== 'linked') { r = null; h.again = false; continue; }
        // v0.7.0-b4a: a room held for a rename made in the chat list that may be carried on: the chat list is read (reads only) to see the old
        // name gone and this one there before the offer is shown.
        if (h.status === 'held' && h.why === 'renameUnproven' && d.carry) carryLook(h, d);
        // v0.7.0-c4: a room held for another room of its integrity whose memory may be copied here: the offer (bound to this opening).
        if (h.status === 'held' && h.why === 'sameIntegrity' && d.rescue) { h.rescue = { ...d.rescue, epoch: roomEpoch }; refreshView(); }
        // v0.7.0-b3b1 (b3 design, H2): a link confirmed (no stop of its own: those notices come first) is checked against the chat file
        // read last (`again`: the first read can miss a hide changed in between, sameInput compares originals only), before anything
        // may be written in the room. `다시 확인` comes through here every time, so a room put right goes on.
        // v0.7.0-c4a (review of c4, P2): `again` was read before a rescue copy was written; the copy is checked against the chat file read
        // after it (`last`): originals or hides changed elsewhere while it was saved stop the room (H2). That read failing, or the file no
        // longer this room's (address, integrity, main chat): readFail — the copy stays, `다시 확인` links this room's own copy (row 3/6),
        // the other room's memory is never copied again. Branches and moves out keep `again` (the same gap: held over, PLAN c4a).
        let last = again;
        const rescue = h.rescueCheck;
        if (rescue) {
            if (h.status === 'linked' && h.line && !h.line.pending && !h.line.stop) {
                try { last = await readServerChat(); } catch { last = { ok: false }; }
                if (!mine()) { h.rescueCheck = false; return; }
                const now = last.ok ? homeInput(last) : null;
                if (!now || now.addr !== input.addr || now.integrity !== input.integrity || now.mainChat !== input.mainChat
                    // v0.7.0-c4b (review of c4a, P2): the old in-chat copy bound to the consent (an old SavePoint elsewhere may rewrite it).
                    || (now.copy?.hash ?? null) !== (input.copy?.hash ?? null)) {
                    h.rescueCheck = false; h.rescueLost = true;
                    console.warn('[SavePoint] rescue copy not checked: chat file', last.ok ? 'changed' : 'unread');
                    setHome(h, 'readFail'); return;
                }
            }
            h.rescueCheck = false;
        }
        if (h.status === 'linked' && h.line && !h.line.pending && !h.line.stop) {
            h.h2 = h2Of(h.st, last.messages || []);
            if (h.h2) { console.warn('[SavePoint] room stopped (H2)', h.h2); trustQueue(); refreshView(); }
            // v0.7.0-b3c1c (review of b3c1b, P1): a fit that sent its chat write and did not finish checking it (fitCheck) goes on only
            // when this read (`again`) is this room's file, the page covers it, and its hides and 🔖 are the page's.
            else if (h.fitCheck) fitChecked(h, last);
        }
        if (rescue) { trustQueue(); refreshView(); }
        return;
    }
    if (mine()) setHome(h, 'held', 'changing');
}
function setHome(h, status, why = '') {
    h.status = status; h.why = why;
    if (status !== 'linked') h.st = undefined;
    if (homeHere() && home === h) { trustQueue(); refreshView(); }
}
// The memory file read: its state becomes the page's memory, and what the line last saw.
function attachHome(h, data) {
    h.st = clone(data.state);
    h.id = data.id; h.from = data.from; h.was = Array.isArray(data.home?.was) ? data.home.was : [];
    lineFor(h, { rev: data.rev, wid: data.wid });
    h.status = 'linked'; h.why = '';
    // v0.7.3-a1 (v0.7.1 step 5): the memory file as first read here, for the AUTO check (strayCheck); kept for this opening.
    if (h.opened?.id !== data.id) { h.opened = { id: data.id, rev: data.rev, wid: data.wid, recent: clone(data.recent || []) }; h.strayDone = false; h.stray = []; }
    trustQueue();
    strayCheck();
}
// v0.7.0-b1a (review P1-2): a new line for the room's memory keeps a write that got no answer (it may still land): such a
// room writes nothing more and is never decided again on this page, whatever reopens its line.
function lineFor(h, seen) {
    const l = memLine(seen), p = h.line?.pending;
    if (p) { l.pending = p; l.stop = PENDING; }
    h.line = l;
    return l;
}
// io for placeMemory/relinkMemory: a memory body write that got no answer stops the room's memory line (P1-2).
function placeIO(h) {
    const io = memIO();
    return {
        read: name => readUserFile(fetch, name, { headers: serverHeaders() }),
        async write(name, body) {
            if (h.linkLate) throw new Error(`upload ${name}: an earlier write got no answer`);
            const up = await io.upload(name, JSON.stringify(body));
            if (up.kind === MEM_OK) return;
            if (up.kind === PENDING && name.startsWith('savepoint-mem-') && h.line) { h.line.pending = { rev: body.rev, wid: body.wid, at: Date.now() }; h.line.stop = PENDING; }
            // v0.7.0-b3a1a (review of b3a1, P2-3): a hint or tag write with no answer may still land: until the room is opened again
            // nothing more is written by this opening (`다시 확인` only reads; a later write could be undone by the late one).
            else if (up.kind === PENDING) h.linkLate = true;
            throw new Error(`upload ${name}: ${up.kind} ${up.status ?? ''}`);
        },
    };
}
async function readMemFile(id) {
    const res = await readUserFile(fetch, memName(id), { headers: serverHeaders() });
    return checked(res, validMem(id));
}
// After a placement: the file as it is now becomes the page's memory (it must be the one placed).
async function placed(h, res) {
    const mine = () => homeHere() && home === h;
    if (res.done) {
        const m = await readMemFile(res.mem);
        if (!mine()) return;
        if (m.kind !== OK || m.data.rev !== res.seen.rev || m.data.wid !== res.seen.wid) { setHome(h, 'readFail'); return; }
        attachHome(h, m.data);
        return true;
    }
    if (h.line?.pending) { setHome(h, 'pending'); return; }
    if (res.hold) { setHome(h, 'held', res.hold); return; }
    setHome(h, res.stop === 'read' ? 'readFail' : 'stopped', res.stop || '');
}
// The old in-chat memory as a memory file's state: this room's own from now on.
function movedState(old) {
    const st = clone(old);
    delete st.by;
    if (st.roomKey !== roomKey()) { st.roomKey = roomKey(); st.linkedSave = null; }
    return st;
}
async function actHome(h, d, input, files) {
    const { addr, integrity } = input;
    const mine = () => homeHere() && home === h;
    const memOf = id => { const r = checked(files.get(memName(id)), validMem(id)); return r?.kind === OK ? r.data : null; };
    if (d.verdict === 'link') {
        const data = memOf(d.mem);
        if (!data) { setHome(h, 'readFail'); return; }
        attachHome(h, data);
        // The tag was written before the chat file had an integrity: the integrity is added to it (best effort).
        if (d.fill?.integrity) {
            const t = checked(files.get(tagName(addr)), validTag(addr));
            if (t?.kind === OK && t.data.state === 'linked' && t.data.mem === d.mem && !t.data.integrity)
                placeIO(h).write(tagName(addr), { ...t.data, integrity: d.fill.integrity, at: Date.now() }).catch(() => {});
        }
        return;
    }
    if (d.verdict === 'rename') { await renameHome(h, d, input, files); return; }
    if (d.verdict === 'hold') { setHome(h, 'held', d.why); return; }
    if (d.verdict === 'readFail') { setHome(h, 'readFail'); return; }
    if (d.verdict === 'new') {
        h.id = d.mem; h.from = { kind: 'new', addr, integrity }; lineFor(h, { missing: true });
        setHome(h, 'new');
        return;
    }
    if (h.line?.pending) { setHome(h, 'pending'); return; }
    lineFor(h, { missing: true });
    let res;
    if (d.verdict === 'relink') {
        // v0.7.0-b3a2b (b3 design): the tag made again names the renames its memory keeps. A memory without that list (made before
        // b3a2b) gets an empty one only when no room was ever seen leaving this name here (settled ones too); otherwise held.
        // The body is never written for it.
        const closes = Array.isArray(d.closes) ? d.closes : input.was.from.length || input.was.left.length ? null : [];
        if (!closes) { setHome(h, 'held', 'closesUnknown'); return; }
        res = await relinkMemory(placeIO(h), d, { addr, integrity, wid: newId(), closes });
    }
    // v0.7.0-b1i (review of b1h, P1): a move out or a branch puts a new tag at this name: it names the renames seen away from it
    // (`closes`), which are settled once the memory read back is the one placed. (relink: b3, with the tag's own `closes`.)
    else if (d.verdict === 'migrate') res = await placeMemory(placeIO(h), { id: d.mem, from: { kind: 'migrate', addr, copy: input.copy.hash }, addr, integrity, copy: input.copy.hash, state: movedState(input.old), wid: newId(), closes: input.closes });
    // v0.7.4-a1 (step ②, GPT P2-2): a memory made from a picked slot says which saved copy it came from (the slot id and its slotPrint):
    // two devices that agreed to different copies of the same slot are told apart (checkMem: otherOrigin), never taken as one.
    else if (d.verdict === 'branch') res = await placeMemory(placeIO(h), { id: d.mem, from: d.via === 'slotPick' ? { kind: 'branch', addr, integrity, slot: d.slot.id, print: d.slot.print } : { kind: 'branch', addr, integrity, parent: d.parent }, addr, integrity, copy: input.copy?.hash ?? null, state: d.state, wid: newId(), closes: input.closes });
    else { setHome(h, 'held', d.why || d.verdict); return; }
    if (!mine()) return;
    // v0.7.0-b3a1a (review of b3a1, P2-1): the link finished again on the body seen (relinkMemory checked it) and only a hint or the
    // tag failed: that memory stays the page's, the room still waits for its link (LINK_PART), never emptied by the try.
    if (d.verdict === 'relink' && res.stop && res.placed) {
        const m = await readMemFile(d.mem);
        if (!mine()) return;
        if (m.kind === OK && m.data.rev === res.placed.rev && m.data.wid === res.placed.wid) {
            attachHome(h, m.data); h.line.stop = LINK_PART;
            trustQueue(); refreshView();
            return;
        }
    }
    if (await placed(h, res) && d.verdict !== 'relink' && mine()) clearLeft(input.was);
}
// P2-4, a rename seen here (decideRoom row 5): the memory's home moves to the new address first (its old one kept in
// `was`), then the new tag, the integrity hint, and last the old tag is marked renamed. Stopped anywhere, the next
// opening finds the same rename and goes on from there (each step checks what is there first).
async function renameHome(h, d, input, files) {
    const { addr, integrity } = input;
    const mine = () => homeHere() && home === h;
    const io = placeIO(h);
    let data = checked(files.get(memName(d.mem)), validMem(d.mem));
    if (data?.kind !== OK) { setHome(h, 'readFail'); return; }
    data = data.data;
    // v0.7.0-b3a2a (review of b3a1a, P2-2): this opening sent a hint or a tag that got no answer (`linkLate`, it may still land): the
    // memory's home is never moved to this name by it (the tag after it could not be written, the move would be left half done).
    // Held until the room is opened again; a memory already at home here goes on as before (its tag steps are reads, then refused).
    if (h.linkLate && data.home.addr !== addr) { setHome(h, 'held', 'linkLate'); return; }
    lineFor(h, { rev: data.rev, wid: data.wid });
    if (h.line.pending) { setHome(h, 'pending'); return; }
    // v0.7.0-b1i (review of b1h, P1): the renames seen away from this name are settled only over a memory seen on the server at
    // home here (read so, or written and read back: not UNREAD).
    let sure = data.home.addr === addr;
    const moving = data.home.addr !== addr;
    let finished = false;
    // v0.7.0-b3a2b2 (review of b3a2b1, P2): a memory already moved here without its list (made before b3a2b) gets the tag an empty
    // one only when no room was ever seen leaving this name here — the same rule as row 6; otherwise held before any write.
    if (!moving && !Array.isArray(data.closes) && (input.was.from.length || input.was.left.length)) { setHome(h, 'held', 'closesUnknown'); return; }
    // v0.7.0-b4a (b4 design): a move the user agreed to (carryRoom) is made only when the chat list read right before it still has no chat
    // under the old name and has this one. Anything else: nothing written, held (the offer comes back with the next decision).
    // v0.7.0-b4a3 (review of b4a2, P1): an agreed move cut off and picked up again (`carried`, decideRoom row 5): the same chat list check
    // as the move itself (the old name gone, this one there) before any link is written. Otherwise nothing written, held (`다시 확인`
    // picks it up again once the list is right); the memory stays at home here.
    if (d.carried) {
        const names = await chatNames(carryScope(d.from, addr));
        if (!mine()) return;
        if (!carrySees(names, d.from, addr)) { setHome(h, 'held', names ? 'carryResumeGone' : 'carryResumeList'); return; }
        // v0.7.0-b4a4 (review of b4a3, P1): the files the decision read may have changed while the list was awaited. Read again right
        // before the first link is written: the move still waits for its links (its body marked, no tag here) → on; another tab finished
        // this very move (both tags say so, the body is here) → that body as it is now, nothing written; anything else → held, nothing
        // written (the mark read for the decision is not used). A failed read: readFail.
        const again = await carryResume(io, d, addr, integrity);
        if (!mine()) return;
        if (again === 'read') { setHome(h, 'readFail'); return; }
        if (!again) { setHome(h, 'held', 'carryResumeChanged'); return; }
        if (again === 'done') finished = true;
    }
    if (d.agreed) {
        if (!moving) { setHome(h, 'held', 'carryChanged'); return; }
        const names = await chatNames(carryScope(d.from, addr));
        if (!mine()) return;
        if (!carrySees(names, d.from, addr)) { setHome(h, 'held', names ? 'carryGone' : 'carryList'); return; }
        // v0.7.0-b4a1 (review of b4a, P1): after that last list read, right before the body is written, the links at both names are read
        // again: the old name's tag still links this memory, and this name still has no tag, start mark, clue entry or memory of its own.
        // Anything else (another tab linked something here meanwhile): nothing written, held.
        const clear = await carryClear(io, d, addr, integrity);
        if (!mine()) return;
        if (clear !== true) { setHome(h, clear === 'read' ? 'readFail' : 'held', clear === 'read' ? '' : 'carryChanged'); return; }
    }
    if (moving) {
        const wid = newId();
        // v0.7.0-b3a2b: at its new home the memory keeps the renames seen away from the new name (`closes`, the same as its tag).
        // v0.7.0-b4a1 (review of b4a, P2): a move the user agreed to is uploaded only while this page is still on the room it opened (asked
        // right before the upload, after the body is read again: no read of its own). The automatic move of an open room is as before.
        const epoch = roomEpoch;
        const w = await writeMem(memIO(), h.line, { name: memName(d.mem), valid: validMem(d.mem), make: f => ({ ...nextMem(f, { ...f.state, roomKey: addr }, wid),
            home: { addr, integrity: f.home.integrity ?? null, was: [...new Set([...(f.home.was || []), f.home.addr])].filter(a => a !== addr) }, closes: [...input.closes],
            // v0.7.0-b4a2 (review of b4a1, P1): the agreed move says so in the body it uploads (the record, the old name, this receipt), so an
            // opening after a cut (the room left after the upload, no answer, the tab closed, a tag not written) finishes it (decideRoom row 5).
            ...(d.agreed ? { carried: { id: d.rid, from: d.from, wid } } : {}) }),
            ...(d.agreed ? { ready: () => mine() && roomEpoch === epoch } : {}) });
        if (!mine()) return;
        if (w.status === PENDING) { setHome(h, 'pending'); return; }
        if (w.status !== MEM_OK && w.status !== UNREAD) { setHome(h, w.status === READ_ERROR ? 'readFail' : 'stopped', w.status); return; }
        data = w.body; sure = w.status === MEM_OK;
    }
    const step = async (name, valid, make) => {
        const cur = checked(await io.read(name), valid);
        if (cur.kind !== OK && cur.kind !== MISSING) return 'read';
        const body = make(cur.kind === OK ? cur.data : null);
        if (body === true) return null;
        if (!body) return 'tagChanged';
        try { await io.write(name, body); return null; } catch { return 'write'; }
    };
    const fromTag = checked(files.get(tagName(d.from)), validTag(d.from));
    const copy = fromTag?.kind === OK ? fromTag.data.copy ?? null : null;
    const closes = Array.isArray(data.closes) ? data.closes : [];
    let why = finished ? null : await step(tagName(addr), validTag(addr), t => !t ? tagBody({ addr, integrity, mem: d.mem, copy, prints: pickPrints(data.state.hashes), closes }) : sameLink(t, { id: d.mem, integrity, copy }) ? withCloses(t, closes) || true : null);
    if (!why && !finished && integrity) why = await step(clueName(integrity), validClue(integrity), c => c?.rooms.some(x => x.addr === addr && x.mem === d.mem) ? true : clueWith(c, integrity, addr, d.mem));
    if (!why && !finished) why = await step(tagName(d.from), validTag(d.from), t => !t ? true : t.state === 'renamed' ? true : t.mem === d.mem ? renamedTag(t, addr) : null);
    if (!mine()) return;
    if (why) { setHome(h, why === 'read' ? 'readFail' : why === 'tagChanged' ? 'held' : 'stopped', why); return; }
    // v0.7.0-b4a3 (review of b4a2, P2): a picked-up move put on the page as the memory is now (another tab may have finished it first and
    // saved since: a newer receipt is fine), read again right before: the same memory at home here with this integrity. A failed read
    // or anything else: the copy read for the decision is not put on the page.
    // v0.7.0-b4a5 (review of b4a4, P2): a move found finished by another tab (no link written here) reads its body again here too: the
    // tags read after the body may show a save that tab made after that read.
    if (d.carried) {
        const now = await readMemFile(d.mem);
        if (!mine()) return;
        if (now.kind !== OK) { setHome(h, 'readFail'); return; }
        if (now.data.home.addr !== addr || (now.data.home.integrity ?? null) !== (integrity ?? null)) { setHome(h, 'held', 'carryResumeDiff'); return; }
        data = now.data;
    }
    attachHome(h, data);
    // v0.7.0-b3a2b1 (review of b3a2b, P2): only the renames the memory itself names (`closes`, the list its tag got) are settled.
    // A memory without the list (made before b3a2b) settles nothing.
    // v0.7.0-b3a2b2 (review of b3a2b1, P2): moved by this very run (body and tag confirmed): what was seen when it started
    // (`input.was`) goes. A memory found already moved (picking up a move): only the renames its list names are settled; the rooms
    // kept as having left this name and the takeover marks stay (nothing here pairs them with this move; b4 lifts what they hold).
    if (sure && Array.isArray(data.closes)) {
        if (moving) clearLeft(input.was);
        else clearLeft({ ...input.was, from: input.was.from.filter(x => data.closes.includes(renameId(x))), took: [], left: [] });
    }
}
// ───────── carrying on a rename made in the chat list (v0.7.0-b4a) ─────────
//
// A personal chat renamed A → B in the chat list leaves no proof of its memory (the room was not open: decideRoom row 5 holds it,
// renameUnproven). When that rename is the one direct record to B, A's tag still links a memory at home at A with the same integrity,
// nothing links B yet, and the chat list shows A gone and B there, the hold offers `이름 변경 이어서 연결`: after the user agrees (the
// old and new names, the recorded range and the last record time shown), the room is decided again with that consent (`h.agree`), bound
// to the record and the memory's id, rev and receipt; the chat list is read again right before the move. The move itself is renameHome
// (writeMem's checks). Group chats have no such list here: never offered. Nothing here writes a chat file.
const CARRY_TEXT = {
    gone: '채팅 목록에서 예전 이름의 채팅이 아직 보이거나 지금 이름의 채팅이 보이지 않아서 연결하지 않았어요. 기억 파일은 그대로 있어요.',
    list: '채팅 목록을 읽지 못해서 연결하지 않았어요. 잠시 뒤 다시 시도해 주세요. 기억 파일은 그대로 있어요.',
    moved: '확인하는 사이 다른 방으로 옮겨서 연결하지 않았어요.',
    changed: '확인하는 사이 이름 변경 기록이나 기억이 바뀌어서 연결하지 않았어요. 다시 확인해 주세요. 기억 파일은 그대로 있어요.',
    done: '이름 변경을 이어서 이 방에 기억을 연결했어요.',
    other: '확인하는 사이 이 방에 다른 기억이 이미 연결돼 있어서, 예전 이름의 기억은 옮기지 않았어요. 지금 연결된 기억을 확인해 주세요.',
};
// The scope (character avatar) of a personal chat renamed within it, or null (a group chat, another scope, not an address).
function carryScope(from, to) {
    try {
        const [a] = JSON.parse(from), [b] = JSON.parse(to);
        return typeof a === 'string' && a && a === b && !a.startsWith('group:') ? a : null;
    } catch { return null; }
}
const carryName = addr => { try { return String(JSON.parse(addr)[1]); } catch { return ''; } };
// The names of a character's chats on the server (simple list: file names only, no chat read). null when it cannot be told: no scope, a
// failed request, an error answer, anything but a list of file names, or an empty list.
async function chatNames(scope) {
    if (!scope) return null;
    try {
        const r = await fetch('/api/characters/chats', { method: 'POST', headers: serverHeaders(), body: JSON.stringify({ avatar_url: scope, simple: true }) });
        if (!r.ok) return null;
        const list = await r.json();
        if (!Array.isArray(list) || !list.length) return null;
        const names = new Set();
        for (const x of list) {
            if (!x || typeof x.file_name !== 'string' || !x.file_name) return null;
            names.add(x.file_name.replace(/\.jsonl$/i, ''));
        }
        return names;
    } catch { return null; }
}
// v0.7.0-b4a1 (review of b4a, P1): the links decideRoom saw for the offer, read again right before the move: true, 'read' (a read failed)
// or false (changed).
async function carryClear(io, d, addr, integrity) {
    const get = async (name, valid) => { try { return checked(await io.read(name), valid); } catch { return { kind: 'error' }; } };
    const bad = r => r.kind !== OK && r.kind !== MISSING;
    const tagA = await get(tagName(d.from), validTag(d.from));
    if (bad(tagA)) return 'read';
    if (tagA.kind !== OK || tagA.data.state !== 'linked' || tagA.data.mem !== d.mem) return false;
    const tagB = await get(tagName(addr), validTag(addr));
    if (bad(tagB)) return 'read';
    if (tagB.kind !== MISSING) return false;
    const start = await get(startName(addr), validStart(addr));
    if (bad(start)) return 'read';
    if (start.kind !== MISSING) return false;
    if (!integrity) return false;
    const clue = await get(clueName(integrity), validClue(integrity));
    if (bad(clue)) return 'read';
    if (clue.kind === OK && clue.data.rooms.some(x => x.addr === addr)) return false;
    const own = homeId(addr, integrity);
    if (own !== d.mem) {
        const m = await get(memName(own), validMem(own));
        if (bad(m)) return 'read';
        if (m.kind !== MISSING) return false;
    }
    return true;
}
// v0.7.0-b4a4 (review of b4a3, P1): an agreed move picked up again, read again after the chat list and right before its first link is
// written. `true`: it still waits for its links — the body at home here with this integrity still names this record, its old name and its
// own receipt (`carried`), the old name's tag still links it, and this name has no tag, no start mark, no clue entry of another memory and
// no memory of its own (the checks of decideRoom row 5). `'done'`: another tab finished this very move — the old name's tag says it was
// renamed here, this name's tag links the same memory with this integrity, and the body is at home here (a newer receipt, its mark gone
// with a save since: fine). `false`: anything else (nothing is written). `'read'`: a read failed.
async function carryResume(io, d, addr, integrity) {
    const get = async (name, valid) => { try { return checked(await io.read(name), valid); } catch { return { kind: 'error' }; } };
    const bad = r => r.kind !== OK && r.kind !== MISSING;
    if (!integrity) return false;
    const body = await get(memName(d.mem), validMem(d.mem));
    if (bad(body)) return 'read';
    if (body.kind !== OK || body.data.home.addr !== addr || (body.data.home.integrity ?? null) !== integrity) return false;
    const tagA = await get(tagName(d.from), validTag(d.from));
    if (bad(tagA)) return 'read';
    const tagB = await get(tagName(addr), validTag(addr));
    if (bad(tagB)) return 'read';
    if (tagA.kind === OK && tagA.data.mem === d.mem && tagA.data.state === 'renamed' && tagA.data.to === addr
        && tagB.kind === OK && tagB.data.state === 'linked' && tagB.data.mem === d.mem && (tagB.data.integrity ?? null) === integrity) return 'done';
    const c = body.data.carried;
    if (!c || typeof c !== 'object' || c.id !== d.rid || c.from !== d.from || c.wid !== body.data.wid) return false;
    if (tagA.kind !== OK || tagA.data.state !== 'linked' || tagA.data.mem !== d.mem) return false;
    if (tagB.kind !== MISSING) return false;
    const start = await get(startName(addr), validStart(addr));
    if (bad(start)) return 'read';
    if (start.kind !== MISSING) return false;
    const clue = await get(clueName(integrity), validClue(integrity));
    if (bad(clue)) return 'read';
    if (clue.kind === OK && clue.data.rooms.some(x => x.addr === addr && x.mem !== d.mem)) return false;
    const own = homeId(addr, integrity);
    if (own !== d.mem) {
        const m = await get(memName(own), validMem(own));
        if (bad(m)) return 'read';
        if (m.kind !== MISSING) return false;
    }
    return true;
}
const carrySees = (names, from, to) => !!names && !names.has(carryName(from)) && names.has(carryName(to));
// After a decision held the room for a rename that may be carried on: the chat list decides whether the offer is shown (h.carry).
async function carryLook(h, d) {
    const scope = carryScope(d.carry.from, d.carry.to);
    if (!scope) return;
    const names = await chatNames(scope);
    if (!homeHere() || home !== h || h.d !== d || h.status !== 'held' || h.why !== 'renameUnproven') return;
    if (!carrySees(names, d.carry.from, d.carry.to)) return;
    h.carry = { ...d.carry, scope };
    refreshView();
}
const carryReady = h => homeHere() && home === h && h.status === 'held' && h.why === 'renameUnproven' && !!h.carry && h.d?.carry?.id === h.carry.id
    && !h.linking && !h.writing && !h.fitReopen && !h.line?.pending;
function carryAskText(c) {
    const range = c.last >= 0 ? `#0–#${c.last}` : '아직 기록 없음';
    return ['이름 변경을 이어서 연결할까요?', '',
        `예전 방 이름: ${carryName(c.from)}`, `지금 방 이름: ${carryName(c.to)}`, `기록된 범위: ${range}`,
        ...(c.at ? [`마지막 대화 기록: ${fmtDate(c.at)}`] : []), '',
        '이 기억을 현재 방에 연결합니다. 채팅 목록에서 이름을 바꾼 같은 채팅이 맞을 때만 확인을 눌러 주세요.'].join('\n');
}
let carryJob = false;
async function carryRoom() {
    const h = home;
    if (carryJob || !carryReady(h)) return;
    carryJob = true;
    try {
        const c = h.carry, epoch = roomEpoch;
        const here = () => homeHere() && home === h && roomEpoch === epoch;
        const still = () => here() && h.carry === c && carryReady(h);
        const ok = await confirmBox(carryAskText(c));
        if (!ok) return;
        if (!here()) { toastr.warning(CARRY_TEXT.moved, 'SavePoint'); return; }
        if (!still()) { toastr.warning(CARRY_TEXT.changed, 'SavePoint', { timeOut: 10000 }); return; }
        const names = await chatNames(c.scope);
        if (!here()) { toastr.warning(CARRY_TEXT.moved, 'SavePoint'); return; }
        if (!still()) { toastr.warning(CARRY_TEXT.changed, 'SavePoint', { timeOut: 10000 }); return; }
        if (!carrySees(names, c.from, c.to)) {
            h.carry = null; refreshView();
            toastr.warning(names ? CARRY_TEXT.gone : CARRY_TEXT.list, 'SavePoint', { timeOut: 10000 });
            return;
        }
        h.agree = { id: c.id, from: c.from, mem: c.mem, rev: c.rev, wid: c.wid };
        await recheckHome('user');
        if (!here()) return;
        h.agree = null;
        // v0.7.0-b4a1 (review of b4a, P3): carried on only when the memory linked is the one agreed to; another memory linked here meanwhile
        // (read by the decision made again) is told as such.
        if (h.status === 'linked' && h.id === c.mem) toastr.success(CARRY_TEXT.done, 'SavePoint');
        else if (h.status === 'linked') toastr.warning(CARRY_TEXT.other, 'SavePoint', { timeOut: 10000 });
        else if (h.status === 'held' && h.why === 'renameUnproven') toastr.warning(CARRY_TEXT.changed, 'SavePoint', { timeOut: 10000 });
        else toastr.warning(homeMessage() || CARRY_TEXT.changed, 'SavePoint', { timeOut: 10000 });
    } finally { carryJob = false; }
}
// ───────── a copy of another room's memory, made by hand (v0.7.0-c4) ─────────
// c4 design (GPT 1·2차 + 사용자): a room held because another room of its integrity holds the memory (that room deleted, or renamed
// elsewhere: not told apart, no chat list read) may get its own copy of it, asked here. The other room's memory and tag are never touched;
// the copy is a branch (row 7's writes and their resume: a body written and its links cut off is found as this room's own memory, row 6,
// and only its links are written again — the original is never copied again). The offer (decideRoom row 8, `rescueOf`) and the consent
// (`sameRescue`) are bound to the other room, its memory's id, rev, receipt and the fingerprints of all it recorded, and to this room's
// address, integrity, old in-chat copy and opening (`epoch`). The decision made again after the consent reads both files and this room's
// chat file again: every recorded original must still be this room's, or nothing is written.
const RESCUE_TEXT = {
    moved: '확인하는 사이 다른 방으로 옮겨서 기억 사본을 만들지 않았어요.',
    changed: '확인하는 사이 이 방이나 원래 기억이 바뀌어서 기억 사본을 만들지 않았어요. 기억 파일은 그대로 있어요. `다시 확인`을 눌러 주세요.',
    done: '이 방에 기억 사본을 만들어 연결했어요. 원래 기억 파일은 그대로 있고, 이제부터 두 방의 기억은 따로 저장돼요.',
    hides: '이 방에 기억 사본을 만들어 연결했지만, 기억이 기록하지 않은 메시지에 SavePoint 숨김이 남아 있어서 저장과 자동 기록을 멈췄어요. `원문과 기억 맞추기`로 숨김을 정리해 주세요.',
    other: '확인하는 사이 이 방에 다른 기억이 이미 연결돼 있어서 기억 사본을 만들지 않았어요. 지금 연결된 기억을 확인해 주세요.',
    // v0.7.0-c4a (review of c4, P2)
    lost: '이 방에 기억 사본을 만들었지만, 만든 뒤 채팅 파일을 다시 확인하지 못해서 저장과 자동 기록을 멈췄어요. 사본과 원래 기억 파일은 그대로 있어요. 잠시 뒤 `다시 확인`을 눌러 주세요.',
};
const rescueReady = h => homeHere() && home === h && h.status === 'held' && h.why === 'sameIntegrity' && !!h.rescue && h.rescue.epoch === roomEpoch
    && h.d?.rescue?.mem === h.rescue.mem && !h.linking && !h.writing && !h.fitReopen && !h.line?.pending;
function rescueAskText(c) {
    return ['이 방에 기억 사본을 만들어 복구할까요?', '',
        `기억을 가진 다른 방: ${carryName(c.from)}`, `지금 방: ${carryName(c.to)}`, `기록된 범위: #0–#${c.last}`,
        ...(c.at ? [`마지막 대화 기록: ${fmtDate(c.at)}`] : []), '',
        '다른 방의 기억은 그대로 두고, 이 방에서 따로 쓰는 사본을 만들어요. 그 뒤로 두 방의 기억은 각자 저장돼요. 다른 방은 지운 방일 수도, 다른 곳에서 이름을 바꾼 방일 수도 있어요. 같은 이야기의 복제본이 맞을 때만 확인을 눌러 주세요.'].join('\n');
}
let rescueJob = false;
async function rescueRoom() {
    const h = home;
    if (rescueJob || !rescueReady(h)) return;
    rescueJob = true;
    try {
        const c = h.rescue, epoch = roomEpoch;
        const here = () => homeHere() && home === h && roomEpoch === epoch;
        const ok = await confirmBox(rescueAskText(c));
        if (!ok) return;
        if (!here()) { toastr.warning(RESCUE_TEXT.moved, 'SavePoint'); return; }
        if (h.rescue !== c || !rescueReady(h)) { toastr.warning(RESCUE_TEXT.changed, 'SavePoint', { timeOut: 10000 }); return; }
        h.rescueAgree = { ...c, epoch };
        await recheckHome('user');
        if (!here()) return;
        h.rescueAgree = null;
        if (h.status === 'linked' && h.id === homeId(c.to, c.integrity)) {
            if (h.h2?.why === 'hides') toastr.warning(RESCUE_TEXT.hides, 'SavePoint', { timeOut: 15000 });
            else if (h.h2 || h.line?.stop) toastr.warning(homeMessage() || RESCUE_TEXT.changed, 'SavePoint', { timeOut: 15000 });
            else toastr.success(RESCUE_TEXT.done, 'SavePoint');
        }
        else if (h.status === 'linked') toastr.warning(RESCUE_TEXT.other, 'SavePoint', { timeOut: 10000 });
        else if (h.status === 'readFail' && h.rescueLost) toastr.warning(RESCUE_TEXT.lost, 'SavePoint', { timeOut: 15000 });
        else if (h.status === 'held' && h.why === 'sameIntegrity') toastr.warning(RESCUE_TEXT.changed, 'SavePoint', { timeOut: 10000 });
        else toastr.warning(homeMessage() || RESCUE_TEXT.changed, 'SavePoint', { timeOut: 10000 });
    } finally { rescueJob = false; }
}
// ───────── a held room linked to a save slot (v0.7.4-a1, step ②) ─────────
// Design (Claude draft + GPT): a room held for SLOT_HOLDS, with no tag, no memory of its own and an integrity (decideRoom: `slotOk`), may get
// its own memory from a save slot whose recorded originals are exactly this room's first messages (slotFits: at least one). The user picks
// the slot and agrees; the consent is bound to the slot id, its saved copy (slotPrint over the body read for the question), the reason
// held and this opening. The decision made again reads the slot again and links only that very copy, as a branch of this room alone
// (placeMemory: nothing written over; the chat file read again after it, as a rescue copy). No other room's memory, tag or slot is touched.
const SLOT_TEXT = {
    moved: '확인하는 사이 다른 방으로 옮겨서 슬롯을 연결하지 않았어요.',
    changed: '확인하는 사이 이 방이나 슬롯이 바뀌어서 연결하지 않았어요. 슬롯은 그대로 있어요. 세이브 탭에서 다시 해 주세요.',
    gone: '이 슬롯을 읽지 못했거나 이 방의 원문과 기록이 맞지 않아서 연결하지 않았어요.',
    done: '이 슬롯의 기억으로 이 방의 새 기억을 만들어 연결했어요. 슬롯과 다른 방의 기억은 그대로 있어요.',
    hides: '이 슬롯의 기억으로 이 방의 새 기억을 만들어 연결했지만, 슬롯이 기록하지 않은 메시지에 SavePoint 숨김이 남아 있어서 저장과 자동 기록을 멈췄어요. `원문과 기억 맞추기`로 숨김을 정리해 주세요.',
    // GPT P2-3: every slot of this room makes the same memory id: linked to another copy means someone else linked first.
    other: '다른 곳에서 먼저 이 방에 기억을 연결했어요. 고른 슬롯은 연결하지 않았어요. 지금 연결된 기억을 확인해 주세요.',
    lost: '이 슬롯으로 기억을 만들었지만, 만든 뒤 채팅 파일을 다시 확인하지 못해서 저장과 자동 기록을 멈췄어요. 만든 기억과 슬롯은 그대로 있어요. 잠시 뒤 `다시 확인`을 눌러 주세요.',
};
const slotReady = h => homeHere() && home === h && h.status === 'held' && SLOT_HOLDS.includes(h.why) && h.d?.verdict === 'hold' && h.d.why === h.why
    && h.d.slotOk === true && Array.isArray(h.prints) && !!h.integrity && !h.linking && !h.writing && !h.fitReopen && !h.line?.pending;
// The slots listed whose recorded place fits this room's originals (from the list: no file is read). Shown only; the decision checks the body.
function slotMatches() {
    if (!slotReady(home)) return [];
    return listSaves().filter(sv => slotFits(sv.pos, home.prints));
}
const slotLinkable = sv => slotReady(home) && slotFits(sv.pos, home.prints);
// The slot body read again (for a decision): its place and memory, or null (gone, unreadable).
async function slotFresh(p) {
    try {
        const sv = findSave(p.id);
        if (!sv) return null;
        const body = await readSave(sv);
        const mem = cleanMem(body?.mem);
        if (!mem || !body?.pos) return null;
        return { id: p.id, agreed: p.print, why: p.why, room: p.room, pos: { lastIndex: body.pos.lastIndex, digest: body.pos.digest }, mem };
    } catch { return null; }
}
function slotAskText(sv, pos) {
    return ['이 슬롯의 기억을 이 방에 연결할까요?', '',
        `슬롯: ${slotKind(sv)} ${sv.name}`, `저장 시각: ${fmtDate(sv.updated)}`, `기록된 범위: #0–#${pos.lastIndex} (이 방의 원문과 같아요)`, '',
        '이 방에 새 기억을 만들어 연결해요. 슬롯과 다른 방의 기억은 그대로 둬요.',
        '이 지점 이전으로는 ⏪ 되돌릴 수 없어요.',
        '슬롯이 기록한 곳 뒤에 SavePoint 숨김이 남아 있으면, 연결한 뒤 `원문과 기억 맞추기`로 정리해야 해요.'].join('\n');
}
// v0.7.4-a3 (phone): the slots that fit this held room, newest first, in a window of their own; picking one closes it and goes on as the
// card's `이 방에 연결` (slotLinkRoom: the slot read again, its own confirm, the consent bound to that copy and this room). Nothing is
// read or written by the window itself; a room changed meanwhile ends it.
const SLOT_PICK_TEXT = {
    head: '원문과 기록이 맞는 세이브 슬롯이에요. 고르면 확인을 받은 뒤 그 슬롯의 기억으로 이 방의 새 기억을 만들어 연결해요(슬롯과 다른 방의 기억은 그대로 둬요).',
    none: '지금은 이 방의 원문과 기록이 맞는 세이브 슬롯이 없어요.',
};
let slotPicking = false;
async function slotPickRoom() {
    const h = home;
    if (slotPicking || slotJob || rescueJob || carryJob || !slotReady(h)) return;
    const list = slotMatches();
    if (!list.length) { toastr.info(SLOT_PICK_TEXT.none, 'SavePoint'); return; }
    const c = ctx();
    // Without SillyTavern's window: the save tab, where every fitting card has the same button.
    if (typeof c.Popup !== 'function' || !c.POPUP_TYPE) { ui.tab = 'saves'; return render(true); }
    const epoch = roomEpoch;
    const rows = list.map(sv => `<div class="sp-pick-row"><div class="sp-pick-h"><span class="sp-pick-kind">${slotKind(sv)}</span> <b>${esc(sv.name)}</b></div>
        <div class="sp-pick-meta">${esc(fmtDate(sv.updated))} · 기록 #0–#${Number(sv.pos?.lastIndex)}${saveTitle(sv) ? ` · 🎬 ${esc(saveTitle(sv))}` : ''}</div>
        <div class="menu_button sp-pick-link" tabindex="0" data-id="${esc(sv.id)}">이 방에 연결</div></div>`).join('');
    let picked = null, popup = null;
    slotPicking = true;
    try {
        popup = new c.Popup(`<div class="sp-pick"><div class="sp-pick-head">${esc(SLOT_PICK_TEXT.head)}</div><div class="sp-pick-list">${rows}</div></div>`, c.POPUP_TYPE.TEXT, '',
            { okButton: '닫기', cancelButton: false, allowVerticalScrolling: true });
        const shown = popup.show();
        for (const b of popup.dlg?.querySelectorAll?.('.sp-pick-link') || []) {
            const take = e => { e.preventDefault(); e.stopPropagation(); picked = b.getAttribute('data-id'); Promise.resolve(popup.complete(c.POPUP_RESULT?.AFFIRMATIVE ?? 1)).catch(() => {}); };
            b.addEventListener('click', take);
            b.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') take(e); });
        }
        await shown;
    } catch (e) { console.error('[SavePoint] slot pick window', e); picked = null; }
    finally { slotPicking = false; }
    if (!picked) return;
    if (!homeHere() || home !== h || roomEpoch !== epoch) { toastr.warning(SLOT_TEXT.moved, 'SavePoint'); return; }
    return slotLinkRoom(picked);
}
let slotJob = false;
async function slotLinkRoom(id) {
    const h = home;
    if (slotJob || rescueJob || carryJob || !slotReady(h)) return;
    const sv = findSave(id);
    if (!sv || !slotFits(sv.pos, h.prints)) return;
    slotJob = true;
    try {
        // v0.7.4-a2 (GPT P2): the room as shown when asked (address, integrity, old in-chat copy): the consent is for it only.
        const epoch = roomEpoch, why = h.why, key = h.key, integrity = h.integrity, copy = h.copyHash ?? null;
        const here = () => homeHere() && home === h && roomEpoch === epoch;
        let pos, print;
        try {
            const body = await readSave(sv);
            const mem = cleanMem(body?.mem);
            pos = body?.pos && { lastIndex: body.pos.lastIndex, digest: body.pos.digest };
            if (!mem || !slotFits(pos, h.prints)) pos = null;
            else print = slotPrint(pos, mem);
        } catch { pos = null; }
        if (!here()) { toastr.warning(SLOT_TEXT.moved, 'SavePoint'); return; }
        if (!pos) { toastr.warning(SLOT_TEXT.gone, 'SavePoint', { timeOut: 10000 }); return; }
        const ok = await confirmBox(slotAskText(sv, pos));
        if (!ok) return;
        if (!here()) { toastr.warning(SLOT_TEXT.moved, 'SavePoint'); return; }
        if (!slotReady(h) || h.why !== why || h.integrity !== integrity || (h.copyHash ?? null) !== copy) { toastr.warning(SLOT_TEXT.changed, 'SavePoint', { timeOut: 10000 }); return; }
        h.slotAgree = { id, print, why, epoch, room: { addr: key, integrity, copy } };
        await recheckHome('user');
        if (!here()) return;
        h.slotAgree = null;
        if (h.status === 'linked' && h.id === homeId(key, integrity) && h.from?.slot === id && h.from?.print === print) {
            if (h.h2?.why === 'hides') toastr.warning(SLOT_TEXT.hides, 'SavePoint', { timeOut: 15000 });
            else if (h.h2 || h.line?.stop) toastr.warning(homeMessage() || SLOT_TEXT.changed, 'SavePoint', { timeOut: 15000 });
            else toastr.success(SLOT_TEXT.done, 'SavePoint');
        }
        else if (h.status === 'linked' || ((h.status === 'held' || h.status === 'stopped') && h.why === 'otherOrigin')) toastr.warning(SLOT_TEXT.other, 'SavePoint', { timeOut: 12000 });
        else if (h.status === 'readFail' && h.rescueLost) toastr.warning(SLOT_TEXT.lost, 'SavePoint', { timeOut: 15000 });
        else if (h.status === 'held' && h.why === why) toastr.warning(SLOT_TEXT.changed, 'SavePoint', { timeOut: 10000 });
        else toastr.warning(homeMessage() || SLOT_TEXT.changed, 'SavePoint', { timeOut: 10000 });
    } finally { slotJob = false; }
}
// `다시 확인`: the chat file is read again and the room decided again. Reads only for a line whose write got no answer
// (P1-2: that room waits to be opened again).
// v0.7.0-b3b1a (review of b3b1, P1): `by` — who asked: 'auto' only when a save flow of this room asked itself (freeReleased: hides
// another device took away, read in a save); anything else ('user': `다시 확인`, a rename notice…) is the user's. An ask put off
// (a memory write running: recheckAfter) or made while one runs (userDuring) keeps who asked; an ask of the user's merged with an
// automatic one is the user's.
const mergeAsk = (a, by) => (a && a !== 'auto') || by !== 'auto' ? 'user' : 'auto';
async function recheckHome(by = 'user') {
    if (!homeHere() || home.status === 'pending' || home.line?.pending) return;
    // v0.7.0-b3c1b (review of b3c1a, P1): a room stopped until it is opened again is not decided again on this page.
    if (home.fitReopen) return;
    const h = home;
    // v0.7.0-b1c (review of b1b, P1-1): a change on its way to the memory file (takeHome) is let finish; the check runs
    // right after it (freeHome).
    if (h.writing) { h.recheckAfter = mergeAsk(h.recheckAfter, by); return; }
    if (h.linking || h.status === 'opening') { h.again = true; if (by !== 'auto') h.userDuring = true; return; }
    h.linking = true; h.again = false; h.userDuring = false;
    try {
        const r = await serverCovered(pageSnap, undefined, { by });
        if (!homeHere() || home !== h || !r.ok) { if (homeHere() && home === h) { blockRoom(r.why, r.at); render(); } return; }
        const wasOpen = homeOpen(), was = h.status, mark = homeMark(h);
        // v0.7.0-b3b1 (b3 design, H2): the memory the room was on (stopped or not), to tell a memory followed from one found again.
        const prior = h.status === 'linked' && h.line?.seen ? JSON.stringify([h.id, h.line.seen.rev ?? null, h.line.seen.wid ?? null]) : null;
        // v0.7.0-b3b1a (review of b3b1, P1): a room stopped already (H2) stays stopped until the chat file and the memory agree.
        const stoppedBefore = !!h.h2;
        await linkHome(r, true);
        // A room on a memory that changed (another device's save or reset, read while this tab was saving): hides it no longer covers are
        // taken away below (followHome: the b2b recovery), not a reason to stop. Its recorded originals changed still stop it.
        // v0.7.0-b3b1a (review of b3b1, P1): only for a check the save flow asked itself, with no ask of the user's merged in, in a room
        // that was not stopped: `다시 확인` never takes a stop away while hides the memory does not cover are left on the server.
        if (by === 'auto' && !h.userDuring && !stoppedBefore
            && homeHere() && home === h && h.h2?.why === 'hides' && prior && h.status === 'linked' && h.line?.seen
            && JSON.stringify([h.id, h.line.seen.rev ?? null, h.line.seen.wid ?? null]) !== prior) { h.h2 = null; resumed(); trustQueue(); refreshView(); }
        // v0.7.0-b1a (review of b1a, P2-1): a room that can save now (linked, or new with its id) gets what opening gives it.
        // v0.7.0-b1c (review of b1b, P2-3): also a new room that found its memory (new → linked): the hides and the briefing
        // follow that memory now.
        if (homeHere() && home === h && homeOpen() && (!wasOpen || was !== h.status)) roomOpened();
        // v0.7.0-b1g (review of b1f, P1-1): still linked, but to another memory (another device's reset, read while a save of
        // this room was finishing): the hides and the briefing follow it too.
        else if (homeHere() && home === h && homeOpen() && mark && homeMark(h) !== mark) followHome();
    } finally { h.linking = false; }
}
// Which memory a linked room is on: its id and the receipt of the memory file last seen.
function homeMark(h) {
    if (h?.status !== 'linked' || !h.line?.seen) return null;
    const x = h.line.seen;
    return JSON.stringify([h.id ?? null, x.rev ?? null, x.wid ?? null, !!x.missing]);
}
// v0.7.0-b1g (review of b1f, P1-1): the room now follows another memory than the one it was on (as when opened, without the
// "continue?" offer). A hide the page takes away goes to the file in SillyTavern's save (syncHide → saveChatSoon); a hide only
// the server file still has (taken away on the page before, by the change that was running) gets a save of its own (4).
// v0.7.0-b3b1 (b3 design): only hides the memory followed no longer covers are taken away here (the b2b recovery); no rewind is queued
// and no new hide is set. Its recorded originals were checked on the server file when it was linked (H2: stopped there otherwise).
// v0.7.0-b3b1b (review of b3b1a, P2): syncHide fits the page only; unhideOnServer alone decides the one chat save.
function followHome() {
    if (!hasChat() || !homeOpen()) return;
    syncHide({ release: true });
    refreshInjection(); render(true);
    unhideOnServer();
}
// v0.7.0-b1g (review of b1f, 4): a hide of SavePoint's the server file still has on a message the page shows: a chat save at the
// room queue's turn (after a change running now), checked like every save outside a change (guardedSave).
// v0.7.0-b3b1b (review of b3b1a, P2): only a hide the memory confirmed now does not cover (past its last recorded message, as
// syncHide's release works it out) starts the save. A page that only shows messages the memory still covers sends nothing; when the save
// runs for one past it, the whole page goes (those covered messages shown on the page too: hidden again at a turn that may hide).
function unhideOnServer() {
    return guardedSave(pre => {
        const msgs = pre.messages || [];
        const st = state(), floor = st && !st.review && hasMemory(st.mem) ? st.lastIndex : -1;
        const left = chat().some((m, i) => i > floor && !m.is_system && !m.extra?.[HIDE_KEY] && !!msgs[i]?.is_system && !!msgs[i]?.extra?.[HIDE_KEY]);
        return left ? persist(pre.meta) : null;
    });
}
// ───────── `원문과 기억 맞추기` (v0.7.0-b3c1) ─────────
//
// A room stopped (H2) because SavePoint hides the memory does not cover are left in the chat file: those hides only are taken away
// and the chat file is written once; the memory file is never written. The room stays stopped until both files are read again and
// agree. Only this one job passes the H2 stop, bound to the room, its opening and the memory it is on (id and receipt), checked at
// its turn of the room queue and right before the request. The hides to take away are the ones in the server copy read at that turn;
// any other difference of hide state between the page and that copy (a hide set or taken away by hand elsewhere) holds it back with
// nothing sent. A rejected write takes back only what this job changed and nothing touched since; a write that may have landed keeps
// the page as it is and the room unconfirmed (b2 rule). Resuming queues no old-memory tidy-up (the next save makes it).
// v0.7.0-b3c2 will add a changed original (rewind or review, after the user agrees).
const FIT_TEXT = {
    busy: '답변을 만드는 중이라 맞추지 않았어요. 답변이 끝난 뒤 다시 해 주세요.',
    changed: '맞추는 사이 이 방의 기억이나 상태가 바뀌어서 아무것도 저장하지 않았어요. `다시 확인`을 눌러 주세요.',
    read: '채팅 파일이나 기억 파일을 읽지 못해서 아무것도 저장하지 않았어요. 잠시 뒤 다시 해 주세요.',
    diff: '이 화면과 서버의 채팅 파일에서 숨김 상태나 🔖가 달라서(다른 곳에서 직접 바꿨을 수 있어요) 아무것도 저장하지 않았어요. 방을 다시 연 뒤 다시 해 주세요.',
    held: '숨김 풀기는 채팅 파일에 저장했지만, 그사이 다른 곳에서 채팅 파일의 숨김 상태나 🔖가 바뀌어서 더 저장하지 않았어요. 이 방은 다시 열 때까지 멈춰 있어요. 방을 다시 열어 주세요.',
    paused: '숨김 풀기는 채팅 파일에 저장했지만, 그사이 이 방의 상태가 바뀌어서(답변 생성 등) 더 저장하지 않았어요. 이 방은 아직 멈춰 있어요. 잠시 뒤 `다시 확인`을 눌러 주세요.',
    apart: '맞추는 동안 다른 곳에서 채팅 파일의 숨김 상태나 🔖가 바뀌어서 이어 가지 않았어요. 이 방은 다시 열 때까지 멈춰 있어요. 방을 다시 열어 주세요.',
    check: '`원문과 기억 맞추기`가 채팅 파일에 숨김 풀기를 보낸 뒤 확인을 끝내지 못했어요. 그사이 다른 곳에서 바뀐 숨김이나 🔖를 덮지 않도록, 이 방은 확인될 때까지 저장과 자동 기록을 멈췄어요. `다시 확인`을 눌러 주세요.',
    reopen: '이 화면과 서버의 채팅 파일에서 숨김 상태나 🔖가 달라요(다른 곳에서 바뀌었어요). 덮어쓰지 않도록 이 방은 다시 열 때까지 저장과 자동 기록을 멈췄어요. 방을 다시 열어 주세요.',
    moved: '숨김 풀기는 채팅 파일에 저장했지만, 그사이 다른 곳에서 이 방의 기억 파일을 저장해서 더 저장하지 않았어요.',
    memRead: '숨김 풀기는 채팅 파일에 저장했지만, 기억 파일을 다시 읽지 못해서 더 저장하지 않았어요. 이 방은 아직 멈춰 있어요. 잠시 뒤 `다시 확인`을 눌러 주세요.',
    unfit: '맞춘 뒤 다시 읽은 채팅 파일이 이 화면과 맞지 않아서(다른 곳에서 바뀌었거나 다른 파일일 수 있어요) 이어 가지 않았어요. 방을 다시 연 뒤 `다시 확인`을 눌러 주세요.',
    copy: ' 다시 열기 전에 이 화면에만 있는 최근 메시지를 복사해 주세요.',
    source: '기록한 원문도 바뀐 방이에요. 안내를 확인하고 `원문과 기억 맞추기`를 다시 눌러 주세요(이번엔 되감기·검토를 먼저 물어봐요). 원문을 되돌렸다면 `다시 확인`을 눌러 주세요.',
    // v0.7.0-b3c2: a changed original's fit.
    again: '맞추려는 사이 이 방이 멈춘 이유가 바뀌었어요. 안내를 확인하고 다시 해 주세요.',
    expired: '확인한 뒤 원문이나 기억, 숨김 상태가 바뀌어서 아무것도 저장하지 않았어요. 안내를 확인하고 다시 해 주세요.',
    midHold: 'SavePoint 숨김 풀기는 채팅 파일에 저장했지만, 그사이 원문이나 기억, 숨김 상태가 바뀌어서 기억은 바꾸지 않았어요. 이 방은 아직 멈춰 있어요. 안내를 확인하고 다시 해 주세요.',
    midRead: 'SavePoint 숨김 풀기는 채팅 파일에 저장했지만, 채팅 파일을 다시 읽지 못해서 기억은 바꾸지 않았어요. 이 방은 아직 멈춰 있어요. 잠시 뒤 `다시 확인`을 눌러 주세요.',
    memRefused: '서버가 기억 파일 저장을 거절해서 기억은 바꾸지 않았어요. 이 방은 아직 멈춰 있어요. 잠시 뒤 다시 해 주세요.',
    memNoRead: '기억 파일을 읽지 못해서 기억은 바꾸지 않았어요. 이 방은 아직 멈춰 있어요. 잠시 뒤 다시 해 주세요.',
    sentFirst: 'SavePoint 숨김 풀기는 채팅 파일에 저장했어요. ',
    checkMem: '`원문과 기억 맞추기`가 기억 파일에 맞춘 기억을 저장했지만 확인을 끝내지 못했어요. 그사이 다른 곳에서 바뀐 것을 덮지 않도록, 이 방은 확인될 때까지 저장과 자동 기록을 멈췄어요. `다시 확인`을 눌러 주세요.',
    rewound: '바뀐 원문부터 기억을 되감고 채팅 파일과 맞췄어요. 이 방은 다시 저장하고 자동 기록도 해요. 되감은 구간은 다음 체크포인트나 퀵세이브 때 지금 원문으로 다시 기록돼요.',
    reviewed: '기억은 그대로 두고 검토 상태로 바꿔서 채팅 파일과 맞췄어요. `지금 원문 기준으로 인정`이나 `리셋`을 하기 전까지 브리핑과 자동 기록은 멈춰 있어요.',
    done: '채팅 파일과 기억을 맞췄어요. 이 방은 다시 저장하고 자동 기록도 해요. 새 숨김은 다음 세이브·체크포인트·👻 때 걸려요.',
    already: '채팅 파일과 기억이 이미 맞아서 아무것도 저장하지 않고 이어 갔어요.',
};
let fitJob = null;
// The job's pass: this room, this opening, linked to this memory (id, receipt), still stopped, nothing deciding or writing it.
function fitOk(t) {
    const h = t.h;
    return homeHere() && home === h && roomKey() === t.key && roomEpoch === t.epoch && h.status === 'linked' && h.id === t.id
        && !!h.line && !h.line.pending && !h.line.stop && h.line.seen?.rev === t.rev && h.line.seen?.wid === t.wid && !!h.h2 && !h.fitReopen;
}
// Both files read again (read only: no tag, no tidy-up, no hide): the memory file is still the one linked, and what the chat file
// on the server shows against it (h2Of).
async function fitLook(t) {
    const hs = await homeStill();
    if (!fitOk(t)) return { ok: false, why: 'changed' };
    if (!hs.ok) return { ok: false, why: hs.why === 'memRead' ? 'read' : 'changed' };
    const r = await readServerChat();
    if (!fitOk(t)) return { ok: false, why: 'changed' };
    if (!r.ok) return { ok: false, why: 'read' };
    return { ok: true, r, h2: h2Of(pageMem(), r.messages || []) };
}
// The page's hide state against a chat file copy (`seen`: snapshot sys/hid): the same everywhere both have the message, except the
// messages `fit` takes away (hidden by SavePoint in the copy, shown on the page).
function fitSame(seen, fit = new Set()) {
    if (!Array.isArray(seen?.sys) || !Array.isArray(seen?.hid)) return false;
    const list = chat();
    for (let i = 0; i < list.length && i < seen.sys.length; i++) {
        const m = list[i], sys = !!m?.is_system, hid = sys && !!m.extra?.[HIDE_KEY];
        if (fit.has(m)) { if (sys || !seen.sys[i] || !seen.hid[i]) return false; continue; }
        if (sys !== !!seen.sys[i] || hid !== !!seen.hid[i]) return false;
    }
    return true;
}
// v0.7.0-b3c1a (review of b3c1, P2-1): the 🔖 of every message both have (the message and each swipe) as the chat file has them. Only
// 🔖: the marks the page tidies alone when a room opens (HELD, VISIBLE, LIVE) are not compared.
function keepSame(msgs) {
    if (!Array.isArray(msgs)) return false;
    const list = chat(), on = x => !!(x && typeof x === 'object' && x.extra && typeof x.extra === 'object' && x.extra[KEEP_KEY]);
    const swipes = m => Array.isArray(m?.swipe_info) ? m.swipe_info.map(on) : [];
    for (let i = 0; i < list.length && i < msgs.length; i++) {
        if (on(list[i]) !== on(msgs[i])) return false;
        const a = swipes(list[i]), b = swipes(msgs[i]);
        if (a.length !== b.length || a.some((v, j) => v !== b[j])) return false;
    }
    return true;
}
function fitRoom() {
    if (!homeHere() || !home.h2) return;
    if (home.fitReopen) { toastr.warning(homeMessage(), 'SavePoint', { timeOut: 10000 }); return; }
    if (fitJob) { toastr.info('이미 맞추는 중이에요.', 'SavePoint'); return fitJob; }
    const h = home;
    // v0.7.0-b3c2: `why` — the stop this fit is for (hides: b3c1; source: rolled back or put under review once the user agrees).
    const t = { h, key: roomKey(), epoch: roomEpoch, id: h.id, rev: h.line?.seen?.rev, wid: h.line?.seen?.wid, why: h.h2.why };
    if (!fitOk(t)) { toastr.warning(FIT_TEXT.changed, 'SavePoint', { timeOut: 10000 }); return; }
    const job = fitRun(t).catch(e => { if (homeHere() && home === h) reportError(e); }).finally(() => { if (fitJob === job) fitJob = null; render(); });
    fitJob = job;
    return job;
}
async function fitRun(t) {
    const h = t.h, say = (text, warn = true) => { if (homeHere() && home === h) toastr[warn ? 'warning' : 'success'](text, 'SavePoint', { timeOut: 10000 }); };
    const blocked = () => mainBusy() ? FIT_TEXT.busy : gate.unsure || gate.pending || !chatOpen() ? `${gateMessage()} 그래서 맞추지 않았어요.` : null;
    let why = blocked();
    if (why) return say(why);
    // Start: the two files as they are now. Already agreeing: nothing is written.
    const first = await fitLook(t);
    if (!first.ok) return say(FIT_TEXT[first.why]);
    if (!first.h2) return fitEnd(t, first, FIT_TEXT.already);
    if (first.h2.why !== t.why) { h.h2 = first.h2; refreshView(); return say(first.h2.why === 'source' ? FIT_TEXT.source : FIT_TEXT.again); }
    // v0.7.0-b3c2: a changed original: what the fit will do is worked out on a copy and asked first (cancelled: nothing is written).
    // What was agreed (`src`: the first changed message, rewind or review, where the memory ends, the hides to take away and the
    // originals it all rests on) is worked out again at the turn and must be the same, or nothing is written.
    let src = null;
    if (t.why === 'source') {
        const plan = fitPlan(pageMem(), first.r.messages || []);
        if (!plan || !fitPageSame(plan)) return say(FIT_TEXT.changed);
        if (!(await confirmBox(fitAskText(plan)))) return;
        if (!fitOk(t) || !fitPageSame(plan)) return say(FIT_TEXT.expired);
        const { view: _view, ...agreed } = plan;
        src = agreed;
    }
    // The turn, in the room's queue (nothing else of this room writes in between).
    const queue = saveQueue(t.key, t.epoch);
    const turn = queue.chain.then(() => fitTurn(t, src));
    queue.chain = turn.catch(() => {});
    return turn;
}
async function fitTurn(t, src = null) {
    const h = t.h, say = text => { if (homeHere() && home === h) toastr.warning(text, 'SavePoint', { timeOut: 10000 }); };
    if (!fitOk(t)) return say(FIT_TEXT.changed);
    if (mainBusy()) return say(FIT_TEXT.busy);
    if (gate.unsure || gate.pending || !chatOpen()) return say(`${gateMessage()} 그래서 맞추지 않았어요.`);
    // From here until the end check no other decision or write of the memory runs (a `다시 확인` asked meanwhile runs after it).
    if (!takeHome(h)) return say(FIT_TEXT.changed);
    let changed = [];
    try {
        await stIdle();
        if (!fitOk(t)) return say(FIT_TEXT.changed);
        const hs = await homeStill();
        if (!fitOk(t)) return say(FIT_TEXT.changed);
        if (!hs.ok) return say(hs.why === 'memRead' ? FIT_TEXT.read : FIT_TEXT.changed);
        if (await stIdle()) return say(FIT_TEXT.changed);
        // The chat file read right before the write: the page must cover it (content), and its memory must be this room's.
        let pre;
        try { pre = await serverCovered(pageSnap, undefined, { by: 'user' }); } catch { pre = { ok: false, why: 'error' }; }
        if (!fitOk(t)) return say(FIT_TEXT.changed);
        if (!pre.ok) { if (pre.why === 'busy') return say(FIT_TEXT.busy); blockRoom(pre.why, pre.at); return say(`${gateMessage()} 그래서 맞추지 않았어요.`); }
        if (pre.released?.length) return say(FIT_TEXT.changed);
        const msgs = pre.messages || [], list = chat();
        const diff = () => say(FIT_TEXT.diff + (list.length > msgs.length ? FIT_TEXT.copy : ''));
        // Any hide state on the page not as the server copy has it: held back, nothing changed or sent.
        if (!fitSame(pre.snap) || !keepSame(msgs)) return diff();
        const now = h2Of(pageMem(), msgs);
        if (!src && now?.why === 'source') { h.h2 = now; refreshView(); return say(FIT_TEXT.source); }
        // v0.7.0-b3c2: a changed original: worked out again on this read; anything not as agreed and nothing is written. The hides
        // taken away are the SavePoint hides the memory left after it does not cover.
        let plan = null, floor;
        if (src) {
            plan = fitPlan(pageMem(), msgs);
            if (!fitAgreed(src, plan) || !fitPageSame(src)) return say(FIT_TEXT.expired);
            floor = plan.floor;
        } else { const st = pageMem(); floor = st && !st.review && hasMemory(st.mem) ? st.lastIndex : -1; }
        const fit = new Set();
        for (let i = floor + 1; i < msgs.length && i < list.length; i++) if (msgs[i]?.is_system && msgs[i].extra?.[HIDE_KEY]) fit.add(list[i]);
        let apart = false, made = false, last;
        if (fit.size) {
            // Taken away on the page as the server copy has them; what each had is kept to take back a refused write.
            list.forEach((m, i) => {
                if (!fit.has(m)) return;
                const x = m.extra || {};
                changed.push({ m, hide: x[HIDE_KEY], held: x[HELD_KEY], live: x[LIVE_KEY], tok: liveTok.get(m) });
                setHidden(m, i, false); delete m.extra[HIDE_KEY]; delete m.extra[HELD_KEY]; dropLive(m);
            });
            ctx().swipe?.refresh?.(); refreshInjection(); render();
            const written = sendSnap(pre.meta), rev = pageMem()?.rev ?? null, tick = delTick;
            // Right before the request: the pass still holds and the page's hide state is still the copy last read (gate.seen: the
            // read above, or the one writeChatFile makes after waiting for SillyTavern) but for the hides taken away.
            // v0.7.0-b3c1a (review of b3c1, P1): a copy sent again (SillyTavern saved a newer page meanwhile) goes only while the pass
            // holds and the page's hide state and 🔖 are the chat file's just read, the hides taken away included: otherwise it stops
            // ('stop'), and what the first request took away stays taken away. P2-1: 🔖 too, at the first request and every resend.
            // v0.7.0-b3c1b (review of b3c1a, P1): a copy stopped for a hide state or 🔖 that differs (`apart`) stops the room until reopened.
            const guard = ({ sent, file }) => {
                // v0.7.0-b3c2: and the agreed originals still as they are on the page.
                const ok = fitOk(t) && !mainBusy() && !gate.unsure && !gate.pending && (!src || fitPageSame(src)), keeps = keepSame(file ? file.messages : msgs);
                if (sent) {
                    if (ok && keeps && fitSame(gate.seen)) return true;
                    apart = !keeps || !fitSame(gate.seen);
                    return 'stop';
                }
                const go = ok && keeps && changed.every(c => fitUntouched(c)) && fitSame(gate.seen, fit);
                // v0.7.0-b3c1c (review of b3c1b, P1): from the first request until the end check, the room waits for that check
                // (fitCheck), however the job ends; reopening the room clears it.
                // v0.7.0-b3c1d (review of b3c1c, P1): a wait left by an earlier fit stays as it is; only this job's own is marked `made`.
                if (go && !h.fitCheck) { h.fitCheck = { n: msgs.length }; made = true; }
                return go;
            };
            // v0.7.0-b3c1b (review of b3c1a, P2): a copy sent again reads the memory file first (then the chat file), waited or not.
            guard.memFirst = true;
            try { last = await persist(pre.meta, guard, 'user'); }
            catch (e) {
                // v0.7.0-b3c1d (review of b3c1c, P1): nothing sent: only the wait this job made goes (an earlier fit's stays until checked).
                if (!e?.sents?.length && made && h.fitCheck) { delete h.fitCheck; refreshView(); }
                // v0.7.0-b3c1b (review of b3c1a, P1): stopped for a hide or 🔖 changed elsewhere: the room stays stopped until it is opened again.
                if (e?.fitHeld) { const n = gateHere() && gate.seen?.plain ? gate.seen.plain.length : msgs.length; const copy = chat().length > n ? FIT_TEXT.copy : ''; if (!apart) return say(FIT_TEXT.paused + copy); fitStop(h, n); return say(FIT_TEXT.held + copy); }
                // v0.7.0-b3c1b (review of b3c1a, P2): the memory file changed (or could not be read) before a copy sent again: nothing more
                // goes, what was sent stays (taking it back could clash with the new memory), the memory's own stop stays, no success notice.
                if (e?.memMoved && e.sents?.length) {
                    const n = gateHere() && gate.seen?.plain ? gate.seen.plain.length : msgs.length, copy = chat().length > n ? FIT_TEXT.copy : '';
                    return say(e.memMoved === 'memRead' ? FIT_TEXT.memRead + copy : `${FIT_TEXT.moved} ${homeMessage() || ''}${copy}`.trim());
                }
                if (e?.nothingSent || e?.noTarget || (e?.released || e?.memMoved) && !e.sents?.length) { fitBack(t, changed); return say(e?.nothingSent ? FIT_TEXT.changed : errorText(e)); }
                const err = await settleWrite(e, { written, rev, proof: null, pre, key: t.key, epoch: t.epoch, tick });
                if (err === 'revert') { fitBack(t, changed); return say(`서버가 채팅 파일 저장을 받아들이지 않아서 숨김 풀기를 되돌렸어요. (${errorText(e)})`); }
                if (err) return say(errorText(err));
            }
            if (last) {
                const post = await readServerChat();
                if (roomKey() !== t.key || roomEpoch !== t.epoch) return;
                const result = post?.ok ? writeResult(last, pre.snap, post.snap, MODULE) : 'unsure';
                if (result === 'failed') { if (gateHere()) setSeen(post.snap); fitBack(t, changed); return say('실리태번은 저장을 마쳤다고 했지만 채팅 파일은 그대로라서 숨김 풀기를 되돌렸어요.'); }
                if (result !== 'ok') {
                    markUnsure({ rev, prevRev: pre.rev, written: last, before: pre.snap, proof: null, prevProof: pre.proof, answered: true, tick });
                    return say('숨김 풀기는 보냈지만 채팅 파일에 들어갔는지 확인하지 못했어요. 확인될 때까지 SavePoint는 새로 저장하지 않아요.');
                }
                if (gateHere()) { const c = fileBase(post, gate.seen); if (c.ok) setSeen(post.snap); }
            }
        }
        // v0.7.0-b3c2: a changed original: the memory file next, in this same turn.
        if (src) return await fitMem(t, src, plan, pre, !!last, made, say);
        // End: both files read again; the room goes on only when they agree.
        const end = await fitLook(t);
        if (!end.ok) return say(FIT_TEXT[end.why]);
        if (end.h2) { h.h2 = end.h2; refreshView(); return say(h2Text(end.h2)); }
        return fitEnd(t, end, FIT_TEXT.done);
    } finally { freeHome(h); }
}
// v0.7.0-b3c2 (b3c2 design, GPT 1·2·3차): a room whose recorded original changed (H2 `source`). What the fit makes of it is worked out
// on a copy of the memory as stored (not state(): an old memory's tidied copy is for reading only, and the receipt goes on the body
// that is saved): rolled back from the first changed message as reconcileQueued does, or, when it cannot be, kept and put under
// review. `floor`: what the memory left after covers; `targets`: the SavePoint hides past it in `msgs` (taken away first); `n`/`prints`:
// the originals all of it rests on (the recorded range and the hides), as `msgs` has them ('x' where gone).
function fitPlan(st, msgs) {
    if (!st || st.v !== 1 || st.review || st.lastIndex < 0 || !Array.isArray(st.hashes) || !Array.isArray(msgs)) return null;
    const x = h2Of(st, msgs);
    if (x?.why !== 'source') return null;
    const k = x.at, view = clone(st);
    let kind;
    if (rollbackFrom(view, k)) { view.hashes = view.hashes.slice(0, view.lastIndex + 1); view.undo = null; view.undoInfo = null; kind = 'rewind'; }
    else { view.review = { at: k }; kind = 'review'; }
    const floor = !view.review && hasMemory(view.mem) ? view.lastIndex : -1, targets = [];
    for (let i = floor + 1; i < msgs.length; i++) if (msgs[i]?.is_system && msgs[i].extra?.[HIDE_KEY]) targets.push(i);
    const n = Math.max(st.hashes.length, targets.length ? targets[targets.length - 1] + 1 : 0);
    return { k, kind, end: kind === 'rewind' ? view.lastIndex : k, floor, targets, n, prints: fitPrints(msgs, n), view };
}
function fitPrints(list, n) { return Array.from({ length: n }, (_, i) => fingerprint(list[i])); }
// The same as agreed: a message added after the originals it rests on changes nothing; anything else does.
function fitAgreed(src, p) {
    return !!p && p.k === src.k && p.kind === src.kind && p.end === src.end && p.floor === src.floor && p.n === src.n
        && p.targets.join() === src.targets.join() && p.prints.join() === src.prints.join();
}
// The page's originals are still the agreed ones (a message edited again or deleted on this page while waiting).
function fitPageSame(src) { return fitPrints(chat(), src.n).join() === src.prints.join(); }
function fitAskText(p) {
    const what = p.kind === 'rewind'
        ? `${p.end >= 0 ? `기억을 #${p.end}까지로 되감을까요?` : '기억을 처음 상태로 되감을까요?'} 되감은 구간은 다음 체크포인트나 퀵세이브 때 지금 원문으로 다시 기록돼요.`
        : '이 구간은 되감을 수 없어서, 기억은 그대로 두고 검토 상태로 바꿀까요? 검토 상태에서는 `지금 원문 기준으로 인정`이나 `리셋`을 하기 전까지 브리핑과 자동 기록이 멈춰요.';
    const hides = p.targets.length ? ` 그 전에 기억이 덮지 못하게 되는 SavePoint 숨김 ${p.targets.length}개를 풀어요.` : '';
    return `기록한 원문 #${p.k}이(가) 이 방의 기억과 달라졌어요. ${what}${hides} 원문을 되돌릴 생각이면 취소하고, 되돌린 뒤 \`다시 확인\`을 눌러 주세요.`;
}
// The memory step, in the fit's turn: the room still held (takeHome) and stopped (H2). The chat file — read again when the hides went
// to it — must be this room's, covered by the page, with the page's hide state and 🔖, the agreed originals and no SavePoint hide the
// memory left after does not cover. Then the memory file alone is written (writeMem: its own read and conflict check; `ready` right
// before the upload looks again at what this page knows, with no request of its own). From then until both files are read again
// (fitLook) and agree (fitEnd) the room waits for a check (fitCheck), even when no chat write was made.
async function fitMem(t, src, plan, pre, sent, made, say) {
    const h = t.h;
    const copyOf = n => chat().length > n ? FIT_TEXT.copy : '';
    // Nothing of this fit in either file: the wait it made goes (an earlier fit's stays).
    let ours = made;
    const drop = () => { if (!homeHere() || home !== h || !h.fitCheck) return; if (!sent && ours) delete h.fitCheck; else delete h.fitCheck.mem; refreshView(); };
    const hold = text => { drop(); return say(text); };
    const ok = () => fitOk(t) && !mainBusy() && !gate.unsure && !gate.pending && fitPageSame(src);
    let mid = pre;
    if (sent) {
        mid = await readServerChat();
        if (!fitOk(t)) return say(FIT_TEXT.changed);
        if (!mid.ok) return say(FIT_TEXT.midRead);
    }
    const msgs = mid.messages || [];
    if (!ok()) return hold(sent ? FIT_TEXT.midHold : FIT_TEXT.expired);
    const fi = mid.snap?.meta?.integrity;
    if (!gateHere() || !fi || fi !== pageSnap().meta?.integrity || !fileBase(mid, gate.seen).ok) return hold(sent ? FIT_TEXT.midHold : FIT_TEXT.expired);
    // A hide or 🔖 changed elsewhere: after the hides went, the room stops until it is opened again (as b3c1); before, nothing was sent.
    if (!fitSame(mid.snap) || !keepSame(msgs)) {
        if (!sent) return hold(FIT_TEXT.diff + copyOf(msgs.length));
        drop(); fitStop(h, msgs.length);
        return say(FIT_TEXT.apart + copyOf(msgs.length));
    }
    if (fitPrints(msgs, src.n).join() !== src.prints.join() || h2Of(plan.view, msgs)) return hold(sent ? FIT_TEXT.midHold : FIT_TEXT.expired);
    if (sent) setSeen(mid.snap);
    const view = plan.view;
    view.rev = (pageMem()?.rev || 0) + 1; view.by = SESSION; view.wid = newId();
    const body = clone(view);
    delete body.by;
    const ready = () => {
        if (!ok() || !fitSame(mid.snap) || !keepSame(msgs)) return false;
        if (!h.fitCheck) { h.fitCheck = { n: msgs.length }; ours = true; }
        h.fitCheck.mem = true;
        return true;
    };
    let w;
    try { w = await writeMem(memIO(), h.line, { name: memName(h.id), valid: validMem(h.id), make: f => nextMem(f, body, view.wid), ready }); }
    catch (e) { console.error('[SavePoint] fit memory write', e); return hold(sent ? FIT_TEXT.midHold : FIT_TEXT.expired); }
    if (!homeHere() || home !== h) return;
    const lead = sent ? FIT_TEXT.sentFirst : '';
    if (w.status === MF_HELD) return hold(sent ? FIT_TEXT.midHold : FIT_TEXT.expired);
    if (w.status === REFUSED) return hold(lead + FIT_TEXT.memRefused);
    if (w.status === READ_ERROR) return hold(lead + FIT_TEXT.memNoRead);
    if (w.status === CONFLICT) { drop(); return say(lead + homeWriteError(w)); }
    // No answer (pending), or written over by another device: the line stops the room as for any memory write.
    if (w.status !== MEM_OK && w.status !== UNREAD) { refreshView(); return say(lead + homeWriteError(w)); }
    putBoxMem(h, view);
    t.rev = w.body.rev; t.wid = w.body.wid;
    trustQueue(); ctx().swipe?.refresh?.(); refreshInjection(); refreshView();
    // Written, not read back: the room waits for `다시 확인` (its link reads the memory file and the chat file, fitChecked).
    if (w.status === UNREAD) return say(FIT_TEXT.checkMem + copyOf(h.fitCheck?.n ?? msgs.length));
    const end = await fitLook(t);
    if (!end.ok) return say(end.why === 'read' ? FIT_TEXT.checkMem : FIT_TEXT.changed);
    if (end.h2) { h.h2 = end.h2; refreshView(); return say(h2Text(end.h2)); }
    // A hide pass held back while the room was held is not run again on going on (the room opens as fitted; new hides come with the next save).
    h.hideSkipped = false;
    return fitEnd(t, end, src.kind === 'rewind' ? FIT_TEXT.rewound : FIT_TEXT.reviewed);
}
// What this job changed on a message is still there (nothing touched it since).
function fitUntouched(c) {
    const m = c.m;
    return !m.is_system && !m.extra?.[HIDE_KEY] && !m.extra?.[HELD_KEY] && !m.extra?.[LIVE_KEY];
}
// A write shown not to be in the file: what this job took away goes back, in the same room, where nothing touched it since.
function fitBack(t, changed) {
    if (roomKey() !== t.key || roomEpoch !== t.epoch) return;
    const list = chat();
    let any = false;
    for (const c of changed) {
        const i = list.indexOf(c.m);
        if (i < 0 || !fitUntouched(c)) continue;
        c.m.extra ||= {};
        if (c.hide !== undefined) c.m.extra[HIDE_KEY] = c.hide;
        if (c.held !== undefined) c.m.extra[HELD_KEY] = c.held;
        if (c.live !== undefined) c.m.extra[LIVE_KEY] = c.live;
        if (c.tok !== undefined) liveTok.set(c.m, c.tok);
        setHidden(c.m, i, true); any = true;
    }
    if (any) { ctx().swipe?.refresh?.(); refreshInjection(); render(); }
}
// v0.7.0-b3c1b (review of b3c1a, P1): the page against a chat file read (`r`: its snapshot and messages): null when a hide state or 🔖
// differs, else the messages to take away on the page — a SavePoint hide the memory does not cover that the file shows already.
function fitAgree(r, st = pageMem()) {
    const snap = r?.snap;
    if (!Array.isArray(snap?.sys) || !Array.isArray(snap?.hid) || !keepSame(r.messages)) return null;
    const floor = st && !st.review && hasMemory(st.mem) ? st.lastIndex : -1;
    const list = chat(), stale = [];
    for (let i = 0; i < list.length && i < snap.sys.length; i++) {
        const m = list[i], sys = !!m?.is_system, hid = sys && !!m.extra?.[HIDE_KEY];
        if (sys === !!snap.sys[i] && hid === !!snap.hid[i]) continue;
        if (hid && !snap.sys[i] && i > floor) { stale.push(m); continue; }
        return null;
    }
    return stale;
}
// Takes away on the page the old SavePoint hides fitAgree found shown in the file already.
function fitClear(stale) {
    if (!stale.length) return;
    const list = chat();
    for (const m of stale) { const i = list.indexOf(m); if (i < 0) continue; setHidden(m, i, false); delete m.extra[HIDE_KEY]; delete m.extra[HELD_KEY]; dropLive(m); }
    ctx().swipe?.refresh?.();
}
// v0.7.0-b3c1c (review of b3c1b, P1): the check a fit left unfinished, made by the link (`다시 확인`, one asked meanwhile) on its last read
// of the chat file (`again`), once the room is linked with no stop of its own and no H2 (the originals already checked against the memory
// linked, `h.st`). The file not this room's or not covered by the page: still waiting. Hides or 🔖 apart: stopped until reopened.
// Agreeing: old SavePoint hides the memory linked does not cover, shown in the file, go on the page; the room goes on.
function fitChecked(h, again) {
    if (!homeHere() || home !== h || !again?.ok) return;
    const fi = again.snap?.meta?.integrity, pm = pageSnap().meta;
    if (!gateHere() || !fi || fi !== pm?.integrity || !fileBase(again, gate.seen).ok) { console.warn('[SavePoint] fit check: file not covered'); return; }
    const stale = fitAgree(again, h.st);
    if (!stale) { delete h.fitCheck; fitStop(h, Array.isArray(again.messages) ? again.messages.length : 0); return; }
    fitClear(stale);
    setSeen(again.snap);
    // v0.7.0-b3c1d (review of b3c1c, P2): as fitEnd, an old memory is tidied by the next save, not on resuming.
    delete h.fitCheck; h.tidyLater = true;
    resumed();
    trustQueue(); refreshView();
}
// The room stays stopped until it is opened again (`n`: the messages of the chat file last read, for the notice to copy the rest).
function fitStop(h, n) {
    if (!homeHere() || home !== h) return;
    h.fitReopen = { n };
    trustQueue(); refreshView();
}
// The two files agree: the stop goes, and the room opens as it does when opened (the page fitted, no new hide, no save). An old
// memory is read through its tidied copy; its tidy-up is left to the next save (tidyLater).
// v0.7.0-b3c1a (review of b3c1, P2-2): only when the chat file read last is this room's (its integrity) and the page covers it against
// the file last seen (fileBase); also when nothing was written. Otherwise the room stays stopped.
function fitEnd(t, look, text) {
    const h = t.h;
    if (!fitOk(t)) return;
    const pm = pageSnap().meta, fi = look.r.snap?.meta?.integrity;
    if (!gateHere() || !fi || fi !== pm?.integrity || !fileBase(look.r, gate.seen).ok) {
        if (homeHere() && home === h) toastr.warning(FIT_TEXT.unfit, 'SavePoint', { timeOut: 10000 });
        return;
    }
    // v0.7.0-b3c1b (review of b3c1a, P1): the hide state and 🔖 of the file read last are the page's too, or the room stays stopped until
    // it is opened again (the next save would send the page over them). Only an old SavePoint hide the memory does not cover, shown
    // in the file already (taken away elsewhere), is not a difference: it is taken away on the page here.
    const stale = fitAgree(look.r);
    if (!stale) {
        const n = Array.isArray(look.r.messages) ? look.r.messages.length : 0;
        fitStop(h, n);
        if (homeHere() && home === h) toastr.warning(FIT_TEXT.apart + (chat().length > n ? FIT_TEXT.copy : ''), 'SavePoint', { timeOut: 10000 });
        return;
    }
    fitClear(stale);
    setSeen(look.r.snap);
    h.h2 = null; h.tidyLater = true; delete h.fitCheck;
    resumed();
    trustQueue();
    const ok = text === FIT_TEXT.done || text === FIT_TEXT.rewound || text === FIT_TEXT.reviewed;
    setTimeout(() => { if (homeHere() && home === h) { roomOpened(); toastr[ok ? 'success' : 'info'](text, 'SavePoint', { timeOut: 8000 }); } }, 0);
}
// v0.7.0-b1c (review of b1b, P1-1): a change of this room's memory, from the change on the page until its memory write is
// settled, and a decision of the memory (linkHome, recheckHome) never run at the same time. takeHome: false while a
// decision runs (nothing may be applied then); otherwise the room is marked writing.
function takeHome(box) {
    if (box !== home || !homeHere()) return true;
    if (box.linking) return false;
    box.writing = true;
    return true;
}
function freeHome(box) {
    if (box !== home || !box.writing) return;
    box.writing = false;
    // v0.7.0-b2a: a hide syncHide held back while this write ran (hidesHeld) is worked out again once the memory is proved.
    // v0.7.0-b2a2 (review of b2a1, P1): inside a save turn (`holds`) this waits for the turn's end (endHold).
    if (box.hideSkipped && !holds.has(box)) { box.hideSkipped = false; setTimeout(() => { if (home === box && homeHere() && gateOpen() && !hidesHeld()) syncHide(); }, 0); }
    if (box.recheckAfter) { const by = box.recheckAfter; box.recheckAfter = false; setTimeout(() => { if (home === box && homeHere()) recheckHome(by); }, 0); }
}
// v0.7.0-b2a (H1; b2 design review P1-2): a new hide rests on a memory proved to be in its file. Outside a queued change none
// is set while a memory write of the room runs (`writing`), after one answered but not read back (`unread`), or while its line
// is stopped or waiting for an answer: hides are only taken away then.
// v0.7.0-b2a2 (review of b2a1, P1): and while a save turn of the room runs (`holds`: box → its entry), from before its change
// until it ends — not only while its memory is written (`writing`, which `다시 확인` also waits for): until its chat request is
// made, and while copies are sent again, no other pass sets a hide this turn held back or took back.
const holds = new WeakMap();
function hidesHeld() {
    const h = home, l = h?.line;
    // v0.7.0-b2b: `freed` — the server file took hides away (freeReleased): the held save is not retried by a recount outside a turn.
    return !!(h?.writing || (h && holds.has(h)) || l?.unread || l?.pending || l?.stop || h?.freed);
}
// The end of a save turn (writeEntry): a pass skipped meanwhile is worked out again once, in the same room, on a memory proved
// in its file (hidesHeld), and only when the turn did not end in a failure (what it took back is not set again by itself).
function endHold(box, entry, ok) {
    if (!box || holds.get(box) !== entry) return;
    holds.delete(box);
    // v0.7.0-b2b: a save turn (a save, a checkpoint, 👻) that ended well worked the hides out again with all its checks.
    if (ok && entry.rehide && box.freed && box === home) delete box.freed;
    if (!box.hideSkipped) return;
    box.hideSkipped = false;
    if (ok) setTimeout(() => { if (home === box && homeHere() && gateOpen() && !hidesHeld()) syncHide(); }, 0);
}
// A decision running now is waited for (at most 10 s).
async function homeSettled(box) {
    for (let i = 0; i < 200 && box === home && box.linking; i++) await wait(50);
}
// A change of the room's memory written to its memory file (at its turn in the room's queue). The first change of a
// new room puts its memory file in place. { status } as memfile.js writeMem.
async function homeWrite(entry) {
    const h = entry.box;
    if (!h || h !== home || !homeHere()) return { status: 'moved' };
    const st = boxMem(h);
    if (!st) return { status: MEM_OK };
    const state = clone(st);
    delete state.by;
    // v0.7.0-b1a (review of b1a, P1-2): while the first memory write of a new room is on its way the room is not decided
    // again. v0.7.0-b1c (review of b1b, P1-1): writeEntry holds the room for this (takeHome) from the change on the page
    // until the outcome is settled, and never starts during a decision; one asked meanwhile runs after it (freeHome).
    if (h.linking) return { status: 'linking' };
    if (h.status === 'new') return firstWrite(h, st, state);
    return writeMem(memIO(), h.line, { name: memName(h.id), valid: validMem(h.id), make: f => nextMem(f, state, st.wid) });
}
async function firstWrite(h, st, state) {
    const was = closeLeft(h.key);
    const out = await placeFirst(h, st, state, was);
    if (out.status !== MEM_OK && out.reopen) reopenLeft(was);
    return out;
}
async function placeFirst(h, st, state, was) {
    {
        // v0.7.0-b1h (review of b1g, P1): the tag names every rename seen away from this name when the write started.
        const res = await placeMemory(placeIO(h), { id: h.id, from: h.from, addr: h.key, integrity: h.from?.integrity ?? null, copy: null, state, wid: st.wid, closes: was.from.map(renameId) });
        if (res.done) {
            // v0.7.0-b1a (review of b1a, P1-1): a body made by another device (its receipt seen by placeMemory) is never
            // this change's, whatever the read back says (it may fail).
            if (res.seen.wid !== st.wid) { lineFor(h, res.seen); if (!h.line.pending) h.line.stop = MF_CONFLICT; h.status = 'linked'; return { status: CONFLICT }; }
            const m = await readMemFile(res.mem);
            // v0.7.0-b1a (review P1-3): the first write counts only when the file read back holds this change's own receipt.
            // A body made first by another device (left as it was, or written over ours) is theirs: nothing of this change
            // is kept on the page, and the room stops saving until it is opened again.
            if (m.kind === OK && m.data.rev === res.seen.rev && m.data.wid === res.seen.wid && m.data.wid === st.wid && !res.adopted) {
                lineFor(h, { rev: m.data.rev, wid: m.data.wid }); h.status = 'linked'; h.from = m.data.from;
                // v0.7.0-b1d (review of b1c, P1-3): this name's tag is this room's now: a room that left it before is no reason to
                // hold it any more.
                clearLeft(was);
                return { status: MEM_OK };
            }
            if (m.kind === OK) { lineFor(h, { rev: m.data.rev, wid: m.data.wid }); if (!h.line.pending) h.line.stop = MF_CONFLICT; h.status = 'linked'; return { status: CONFLICT }; }
            lineFor(h, res.seen); h.status = 'linked';
            // v0.7.0-b2a (b2 design review P1-2): not read back: no new hide on it until a read shows it.
            h.line.unread = true;
            return { status: UNREAD };
        }
        if (h.line?.pending) { h.status = 'linked'; return { status: PENDING }; }
        // v0.7.0-b2c2b (E·D): the body this write put there, read back right after (before any hint or the tag): not there
        // (answered ok, never written) → nothing kept, said as such (not another device); unreadable → the server took it,
        // so it is kept on the page and the room stops until a read proves it (`다시 확인` or opening the room again: the
        // memory is found under its id and linked by the usual relink, its body never written again).
        if (res.hold === 'unsure' && res.step === 'checkMem' && res.wrote) {
            if (res.read === MISSING) return { status: MEM_MISSING, reopen: true };
            lineFor(h, res.wrote); h.status = 'linked';
            if (!h.line.pending) { h.line.stop = FIRST_UNSURE; h.line.unread = true; }
            return { status: FIRST_UNSURE, reopen: true };
        }
        // v0.7.0-b3a1 (b1b review P2-1): the body this write put there was read back with this change's receipt, and only a hint or
        // the tag after it failed (refused, unread, no answer): the memory is in its file and stays on the page; the room is not
        // linked yet, so nothing more is saved, no new hide is set and nothing runs by itself until a read finishes the link
        // (`다시 확인` or opening the room again: decideRoom row 6 finds the body under its id → relinkMemory writes only the steps
        // left, never the body nor the chat file). The renames closed for it stay closed (a room seen leaving this name is still
        // held then, as before).
        if (res.stop && res.placed && res.placed.wid === st.wid) {
            lineFor(h, res.placed); h.status = 'linked'; h.line.stop = LINK_PART;
            return { status: LINK_PART, why: res.step, late: !!h.linkLate };
        }
        // v0.7.0-b1g (review of b1f, P1-2): not placed, no request left without an answer: this room's tag is not on the server
        // (written last; one refused at that very step is not proved either way), so the renames closed for it open again.
        return { status: res.hold ? CONFLICT : res.stop === 'write' ? REFUSED : READ_ERROR, why: res.hold || res.stop, reopen: !(res.stop === 'write' && res.step === 'writeTag') };
    }
}
// v0.7.0-b2c2a (A): a change stopped by its own memory write (refused, unreadable, another device's) is marked, so a checkpoint
// that could not write its start mark says so; a room already closed or busy deciding (`linking`) stays quiet as before.
function memBlocked(w, text) { const e = new RoomBlocked(text); if (w.status !== 'linking') e.memWrite = w.status; return e; }
// Status of a memory write that changed nothing in the file: taken back whole.
// v0.7.0-b2c2b (E·D): a new room's first body answered ok but not there when read back (MEM_MISSING), or not readable back
// (FIRST_UNSURE: kept, the room stopped until a read shows it).
const MEM_MISSING = 'memMissing', FIRST_UNSURE = 'firstUnsure', LINK_PART = 'linkPart';
const MEM_NOT_WRITTEN = new Set([REFUSED, CONFLICT, READ_ERROR, MEM_MISSING, 'moved', 'linking']);
function homeWriteError(w) {
    if (w.status === MEM_MISSING) return '서버는 기억 파일을 저장했다고 답했지만, 다시 읽어 보니 파일이 없어서 이번 변경은 저장하지 않았어요. 잠시 뒤 다시 해 주세요.';
    if (w.status === MF_OVERWRITTEN && w.quiet) return QUIET_TEXT;
    if (w.status === FIRST_UNSURE) return FIRST_UNSURE_TEXT;
    if (w.status === LINK_PART) return w.late ? LINK_LATE_TEXT : LINK_PART_TEXT;
    if (w.status === CONFLICT || w.status === MF_OVERWRITTEN) return '다른 곳(다른 기기나 창)에서 이 방의 기억 파일을 저장해서 이번 변경은 저장하지 않았어요. 방을 다시 열거나 새로고침해 주세요.';
    if (w.status === REFUSED) return '서버가 기억 파일 저장을 거절해서 이번 변경을 취소했어요.';
    if (w.status === READ_ERROR) return '기억 파일을 읽지 못해서 이번 변경은 저장하지 않았어요. 잠시 뒤 다시 해 주세요.';
    if (w.status === PENDING) return '기억 파일 저장에 응답이 오지 않았어요. 그 저장이 늦게 도착할 수 있어서, 이 방은 다시 열거나 새로고침할 때까지 기억을 저장하지 않아요.';
    if (w.status === 'moved') return '채팅방이 바뀌어서 이번 변경은 저장하지 않았어요.';
    if (w.status === 'linking') return '이 방의 기억을 다시 확인하는 중이라 이번 변경은 하지 않았어요. 잠시 뒤 다시 해 주세요.';
    return `기억 파일에 저장하지 못했어요 (${w.status}).`;
}
// P1-1: right before SavePoint writes the chat file, the memory file must still be the one this room last saw (another
// device's memory write since → the room writes nothing more). A room without a memory file yet: still none there.
// v0.7.0-b1d (review of b1c, P1-2): `mine` — the memory file a change wrote ({ box, id, rev, wid }): the file must be that
// one. A decision of the room since (`다시 확인`) that linked another memory, or the same one written again: what this change
// hides rests on its own memory, so nothing goes out (`relinked`); the room itself is not stopped when the file is still
// the one now linked.
async function homeStill(mine = null) {
    const h = home;
    if (!homeHere() || !h.line) return { ok: false, why: 'home' };
    if (h.line.pending || h.line.stop) return { ok: false, why: 'home' };
    if (mine && (mine.box !== h || mine.id !== h.id)) return { ok: false, why: 'relinked' };
    if (!h.id) return { ok: true };
    const r = await readMemFile(h.id);
    if (!homeHere() || home !== h) return { ok: false, why: 'moved' };
    const seen = h.line.seen, same = x => r.kind === MISSING ? !!x?.missing : r.kind === OK && !!x && r.data.rev === x.rev && r.data.wid === x.wid;
    if (mine && !same(mine)) {
        if (same(seen) && mine.id === h.id) return { ok: false, why: 'relinked' };
    } else if (same(seen)) { delete h.line.unread; return { ok: true }; }
    if (r.kind === OK || r.kind === MISSING) { h.line.stop = MF_CONFLICT; render(); return { ok: false, why: 'memFile' }; }
    return { ok: false, why: 'memRead' };
}
// v0.7.4-a3: the held room's box under the status line (which gives the reason): what holding means, and the offers made here.
function heldAlertText() {
    return `연결 보류 중이라 아무것도 저장하지 않고 자동 기록도 멈춰요.${home.carry ? ' 채팅 목록에서 이름만 바꾼 같은 채팅이면 `이름 변경 이어서 연결`로 이어서 연결할 수 있어요.' : ''}${home.rescue && home.why === 'sameIntegrity' ? ' 다른 방 기억의 원문이 이 방과 모두 같아서 `이 방에 기억 복사해 복구`도 할 수 있어요(다른 방 기억은 그대로).' : ''}`;
}
function homeAlert() {
    if (!hasChat() || homeOpen()) return '';
    const text = homeMessage();
    if (!text) return '';
    // v0.7.0-b2c2b (E): a new room's first body not read back (FIRST_UNSURE) is checked again from here too.
    // v0.7.0-b3a1: and one whose memory is in its file with the link left unfinished (LINK_PART).
    const again = homeHere() && !home.fitReopen && (['held', 'readFail', 'stopped'].includes(home.status) || home.line?.stop === FIRST_UNSURE || home.line?.stop === LINK_PART || home.h2 || home.fitCheck) || home.status === 'new' && !home.id;
    // v0.7.0-b3c1: a room stopped by hides its memory does not cover can take them away here (fitRoom).
    // v0.7.0-b3c2: and one whose recorded original changed: rolled back or put under review, after the user agrees (fitAskText).
    const fit = homeHere() && home.status === 'linked' && !home.fitReopen && (home.h2?.why === 'hides' || home.h2?.why === 'source')
        ? btn('home-fit', '', '원문과 기억 맞추기', home.h2.why === 'hides' ? '기억이 기록하지 않은 메시지의 SavePoint 숨김만 풀고 채팅 파일을 저장해요(기억 파일은 안 바꿔요)'
            : '바뀐 원문부터 기억을 되감거나 검토로 바꿀지 먼저 물어보고, 그 뒤 SavePoint 숨김 풀기와 기억 저장을 차례로 해요') : '';
    // v0.7.0-b4a: a room held for a rename made in the chat list, when it may be carried on (carryLook).
    const carry = homeHere() && home.carry && carryReady(home) ? btn('home-carry', '', '이름 변경 이어서 연결', '채팅 목록에서 바꾼 이름을 확인하고, 예전 이름의 기억을 이 방에 연결해요') : '';
    // v0.7.0-c4: a room held for another room of its integrity whose memory may be copied here (rescueRoom).
    const slots = slotReady(home) ? slotMatches().length : 0;
    const rescue = homeHere() && home.rescue && rescueReady(home) ? btn('home-rescue', '', '이 방에 기억 복사해 복구', '다른 방의 기억은 그대로 두고, 확인을 받은 뒤 이 방에서 따로 쓰는 기억 사본을 만들어요') : '';
    // v0.7.1-a5 (step 4): a held room can show what its decision kept (holdDetail); opening it reads and writes nothing.
    const held = homeHere() && home.status === 'held';
    const open = held && holdOpenHere();
    const more = held ? btn('home-detail', '', open ? '자세히 접기' : '자세히 보기', '보류된 이유와 후보, 원문 비교 결과를 보여 줘요(아무것도 저장하지 않아요)') : '';
    // v0.7.4-a3 (phone): a held room's reason is on the status line right above, so the box keeps only what it means and what can be
    // done; the slots that fit are picked in a window of their own (slotPickRoom), not looked for in the narrow list below.
    const slotNote = slots ? `<div class="sp-slot-note">원문과 기록이 맞는 세이브 슬롯 ${slots}개 · \`슬롯 고르기\`로 골라 이 방에 연결할 수 있어요.</div>` : '';
    const pick = slots ? btn('slot-pick', '', '슬롯 고르기', '원문과 기록이 맞는 세이브 슬롯만 모아 보여 줘요(고르면 확인을 받은 뒤 연결해요)', 'sp-primary') : '';
    return `<div class="sp-alert sp-home-alert">${esc(held ? heldAlertText() : text)}${slotNote}${again ? `<div class="sp-row">${pick}${fit}${carry}${rescue}${btn('home-recheck', '', '다시 확인', '채팅 파일과 기억 파일을 다시 읽어 이 방의 기억을 다시 찾아요')}${more}</div>` : ''}${open ? holdDetail({ carry: !!carry, rescue: !!rescue, slots }) : ''}</div>`;
}
// v0.7.1-a5 (step 4): the held room's detail, open for this opening of the room only (a room changed or opened again closes it).
const holdOpenHere = () => !!ui.holdOpen && ui.holdOpen.key === roomKey() && ui.holdOpen.epoch === roomEpoch;
function toggleHoldDetail() {
    ui.holdOpen = holdOpenHere() || !(homeHere() && home.status === 'held') ? null : { key: roomKey(), epoch: roomEpoch };
    render();
}
// v0.7.1-a6: a room listed from the links SavePoint kept may have been deleted since (SavePoint can't tell), so 'same' and 'moved'
// say what was recorded, with a note under the list.
const HOLD_ROLE = { same: '같은 고유값으로 기억이 연결된 기록이 있는 방', moved: '이 방의 예전 기억을 옮겨 간 기록이 있는 방', parent: '갈래의 원래 방', to: '이 이름에서 바뀐 이름', from: '이름을 바꾸기 전 방' };
const HOLD_MEM = { missing: '파일 없음', other: '다른 방의 기억으로 기록됨' };
// Only what the decision kept (holdFacts): nothing is read or compared again here. `shown`: the buttons the alert box shows now.
function holdDetail(shown) {
    const f = holdFacts(home.d, home.why);
    const row = html => `<div class="sp-hold-row">${html}</div>`;
    const parts = [`<div class="sp-hold-h">보류된 이유</div>`, row(esc(HOLD_TEXT[home.why] || home.why))];
    parts.push(`<div class="sp-hold-h">후보</div>`);
    if (!f.rooms.length && !f.mems.length) parts.push(row('연결할 기억 파일을 확인하지 못했어요.'));
    for (const r of f.rooms) parts.push(`<div class="sp-hold-row sp-hold-room" data-role="${r.role}">${esc(HOLD_ROLE[r.role] || r.role)}: <b>${esc(roomLabel(r.addr))}</b>${roomChar(r.addr) ? ` <span class="sp-dim">(${esc(roomChar(r.addr))})</span>` : ''}${r.role === 'parent' && f.parentMissing ? ' · 기억 파일 없음' : ''}</div>`);
    if (f.rooms.some(r => r.role === 'same' || r.role === 'moved')) parts.push('<div class="sp-hold-row sp-hold-gone">지운 방도 여기 남아 있을 수 있어요(SavePoint는 방이 지워졌는지 알 수 없어요).</div>');
    for (const m of f.mems) parts.push(`<div class="sp-hold-row sp-hold-mem" data-state="${m.state}">기억 파일: <b>기억 ${esc(m.id.slice(0, 6))}</b>${m.state ? ` · ${HOLD_MEM[m.state]}` : ''}</div>`);
    parts.push(`<div class="sp-hold-h">원문 비교</div>`);
    const c = f.cmp;
    if (c.kind === 'sample' && c.total === 0) parts.push(row('비교할 표본이 없었어요.'));
    else if (c.kind === 'sample') parts.push(row(`확인한 표본 ${c.total}곳 중 ${c.matched}곳 일치`), `<div class="sp-hold-row sp-hold-caveat">일부 메시지만 비교한 결과예요. 이것만으로 같은 방인지 확인할 수는 없어요.</div>`);
    else if (c.kind === 'all') parts.push(row(`기억에 기록된 원문 ${c.n}개가 모두 일치해요.`));
    else if (c.kind === 'diff') parts.push(row(`처음 확인된 차이: ${c.at + 1}번째 메시지 <span class="sp-dim">(갈래의 원래 방 기억과 비교)</span>`));
    else parts.push(row('이번 확인에서는 원문 비교 결과가 없어요.'));
    const can = [shown.carry && '`이름 변경 이어서 연결`', shown.rescue && '`이 방에 기억 복사해 복구`', '`다시 확인`'].filter(Boolean).join(', ');
    parts.push(`<div class="sp-hold-h">할 수 있는 일</div>`, row(`위 버튼: ${esc(can)}.`),
        ...(shown.slots ? [`<div class="sp-hold-row sp-hold-slot">원문과 기록이 맞는 세이브 슬롯 ${shown.slots}개: \`슬롯 고르기\`나 세이브 탭의 \`이 방에 연결\`.</div>`] : []),
        `<div class="sp-hold-note">이 화면은 보여 주기만 해요. 아무것도 저장하거나 바꾸지 않아요. 다른 설치에서 채팅만 가져왔다면 README의 "다른 설치로 옮길 때"를 봐 주세요.</div>`);
    return `<div class="sp-hold-detail" data-why="${esc(home.why)}" data-own="${f.own}" data-cmp="${c.kind === 'sample' && c.total === 0 ? 'empty' : c.kind}">${parts.join('')}</div>`;
}
// v0.7.1-a1: one line at the top of the window for where this room stands, and a short reason (what is going on, what to do).
// Read only: the same states and the same order as gateMessage and homeMessage, nothing is checked or written here. A problem
// found on the chat file side comes before the memory side (as gateMessage does), a found problem before "checking", a reply
// being made (gate.status 'busy') after every problem. { kind, label, why } or null (no chat open).
const ROOM_LABEL = { check: '확인 필요', held: '연결 보류', wait: '확인 대기', checking: '확인 중…', empty: '아직 저장된 기억 없음', linked: '기억 연결됨' };
const ROOM_WHY = {
    reopen: '방을 다시 열거나 새로고침해 주세요.',
    copy: ' 최근 메시지가 아직 채팅 파일에 없을 수 있으니 그 전에 복사해 두세요.',
};
function roomStatus() {
    if (!hasChat()) return null;
    const at = (kind, why = '') => ({ kind, label: ROOM_LABEL[kind], why });
    const vague = () => gateHere() && gate.vague !== null ? ROOM_WHY.copy : '';
    if (gateHere()) {
        if (gate.pending) return at('check', `응답을 받지 못한 저장이 아직 채팅 파일에 도착할 수 있어서 저장을 멈췄어요. ${ROOM_WHY.reopen}${vague()}`);
        if (gate.unsure) return at('check', gate.unsure.missing
            ? '직전 저장이 채팅 파일에 들어가지 않았어요. 새로고침하면 그 저장 전 상태로 돌아가요.'
            : '직전 저장이 채팅 파일에 들어갔는지 확인하는 중이라 저장을 멈췄어요. 잠시 뒤 다시 해 보고, 계속되면 새로고침해 주세요.');
        if (gate.status === 'unknown') return at('check', `서버에서 이 방의 채팅 파일을 찾지 못했어요. 방을 다시 열어 주세요.${vague()}`);
        if (gate.status === 'unread') return at('check', `서버에서 채팅 파일을 읽지 못했어요. 잠시 뒤 다시 하거나 방을 다시 열어 주세요.${vague()}`);
        if (gate.status === 'bad') {
            if (gate.vague !== null) return at('check', '채팅 파일과 이 화면이 맞지 않아요. 새로고침하기 전에 최근 메시지를 복사해 두세요. 저장을 다시 누르면 채팅 파일을 다시 확인해요.');
            if (gate.why === 'gone') return at('check', `다른 곳에서 지운 메시지가 이 화면에 남아 있어요. ${ROOM_WHY.reopen}`);
            if (gate.why === 'integrity') return at('check', `서버의 채팅 파일이 이 방과 다른 파일이에요. ${ROOM_WHY.reopen}`);
            if (gate.why === 'mem') return at('check', `다른 기기에서 이 방의 기억을 저장했어요. ${ROOM_WHY.reopen}`);
            return at('check', `서버의 채팅 파일에 이 화면에 없는 내용이 있어요. ${ROOM_WHY.reopen}`);
        }
    }
    if (homeHere() && home.status !== 'opening' && home.status !== 'idle' && !home.rescueCheck) {
        const stop = home.line?.stop;
        if (home.status === 'pending' || home.line?.pending) return at('check', `응답을 받지 못한 기억 저장이 아직 기억 파일에 도착할 수 있어서 저장을 멈췄어요. ${ROOM_WHY.reopen}`);
        if (stop === FIRST_UNSURE) return at('check', '저장한 기억을 다시 읽어 확인하지 못했어요. `다시 확인`을 눌러 주세요.');
        if (stop === LINK_PART) return at('check', home.linkLate
            ? '이 방과 기억 파일을 잇는 표시를 저장하는 요청에 응답이 없었어요. `다시 확인`으로 보고, 안 되면 방을 다시 열어 주세요.'
            : '이 방과 기억 파일을 잇는 표시를 저장하지 못했어요. `다시 확인`을 눌러 주세요.');
        if (stop === MF_OVERWRITTEN && home.line.quiet) return at('check', `기억 파일이 저장되지 않아 화면의 기억이 앞서 있어요. ${ROOM_WHY.reopen}`);
        if (stop === MF_CONFLICT || stop === MF_OVERWRITTEN) return at('check', `다른 곳에서 이 방의 기억을 저장했어요. ${ROOM_WHY.reopen}`);
        if (home.status === 'readFail') return at('check', '기억 파일을 읽지 못했어요. 잠시 뒤 `다시 확인`을 눌러 주세요.');
        if (home.status === 'stopped') return at('check', '기억 파일을 만들다 멈췄어요. `다시 확인`을 눌러 이어서 해 주세요.');
        if (home.status === 'held') return at('held', `${HOLD_TEXT[home.why] || home.why}. 저장과 자동 기록을 멈췄어요.`);
        if (home.status === 'linked') {
            const copy = n => chat().length > n ? ROOM_WHY.copy : '';
            if (home.fitReopen) return at('check', `숨김 상태나 🔖가 다른 곳에서 바뀌었어요. 방을 다시 열어 주세요.${copy(home.fitReopen.n)}`);
            if (home.h2 && !(home.fitCheck?.mem && home.h2.why === 'source')) return at('check', home.h2.why === 'source'
                ? `기록한 원문 #${home.h2.at}이(가) 기억과 달라졌어요. \`원문과 기억 맞추기\`나 \`다시 확인\`을 눌러 주세요.`
                : `기억이 기록하지 않은 메시지 #${home.h2.at}에 SavePoint 숨김이 남아 있어요. \`원문과 기억 맞추기\`나 \`다시 확인\`을 눌러 주세요.`);
            if (home.fitCheck) return at('check', `원문과 기억을 맞춘 결과를 아직 확인하지 못했어요. \`다시 확인\`을 눌러 주세요.${copy(home.fitCheck.n)}`);
            // v0.7.1-a2 (review of a1, P2): a memory under review (an original changed below what can be rolled back) stops the
            // briefing and the saves until the user deals with it in the window (the alert below the status). Read as it is.
            if (home.st?.review) return at('check', '원문이 바뀌어 기억 검토가 필요해요. 아래 안내에서 처리해 주세요.');
        }
    }
    if (gateHere() && gate.status === 'busy') return at('wait', '답변이 끝나면 채팅 파일을 다시 확인해요.');
    if (!gateHere() || gate.status !== 'ready' || !homeHere() || home.status === 'opening' || home.status === 'idle' || home.rescueCheck) return at('checking');
    if (home.status === 'new') return at('empty', home.id ? '첫 저장 때 기억 파일을 만들어요.' : '채팅 파일에 아직 고유값이 없어요. 메시지를 하나 보내거나 방을 다시 열면 기억 파일을 만들 수 있어요.');
    if (homeOpen()) return at('linked');
    // Not reached by the states above; whatever homeMessage says stands (never "linked" for a room that may not save).
    return at('check', homeMessage());
}
// v0.7.1-a6: the quiet states (nothing to do) sit small in the top bar, before the room name, their reason as a tooltip; a state
// with something to do keeps its own line under the top bar, with the reason beside it.
const ROOM_QUIET = new Set(['linked', 'empty', 'checking']);
const ROOM_TOP_LABEL = { empty: '아직 기억 없음' }; // short enough for the top bar at phone width; the full name stays in the tooltip
function roomLineHtml() {
    const s = roomStatus();
    if (!s) return '';
    if (ROOM_QUIET.has(s.kind)) {
        const tip = [ROOM_TOP_LABEL[s.kind] ? s.label : '', s.why].filter(Boolean).join(' · ');
        return `<span class="sp-roomline sp-roomline-top" data-kind="${s.kind}" role="status"${tip ? ` title="${esc(tip)}"` : ''}><b class="sp-roomline-label">${esc(ROOM_TOP_LABEL[s.kind] || s.label)}</b></span>`;
    }
    return `<div class="sp-roomline" data-kind="${s.kind}" role="status"><b class="sp-roomline-label">${esc(s.label)}</b>${s.why ? `<span class="sp-roomline-why">${esc(s.why)}</span>` : ''}</div>`;
}
// Where the status goes: in the top bar (quiet) or on its own line right under it.
function placeRoomLine(win, html) {
    if (!html) return;
    if (html.includes('sp-roomline-top')) win.find('.sp-top-r').first().prepend(html);
    else win.find('.sp-top').first().after(html);
}
// The line alone, in place: also while an edit is open (render keeps the rest of the window then) and when a room check ends
// without a render. Changes nothing but the line.
function paintRoomLine() {
    if (typeof document === 'undefined' || !ui.open) return;
    const win = $('#sp_overlay .sp-window');
    if (!win.length || !win.find('.sp-top').length) return;
    const html = roomLineHtml(), cur = win.find('.sp-roomline');
    if (cur.length === 1 && cur[0].outerHTML === html) return;
    cur.remove();
    placeRoomLine(win, html);
}

// ───────── source fingerprints ─────────

function hashString(text) {
    let a = 2166136261, b = 5381;
    for (let i = 0; i < text.length; i++) {
        const n = text.charCodeAt(i);
        a = Math.imul(a ^ n, 16777619);
        b = Math.imul(b, 33) ^ n;
    }
    return `${text.length}:${a >>> 0}:${b >>> 0}`;
}
// Visibility (hide/unhide) is not content, so it is not part of the fingerprint.
function fingerprint(m) {
    if (!m || typeof m !== 'object') return 'x';
    return hashString(JSON.stringify([m.name || '', !!m.is_user, m.mes || '', m.swipe_id ?? null]));
}
// The translation a translator extension shows instead of the original (SillyTavern's display_text).
function viewText(m) { return typeof m?.extra?.display_text === 'string' ? cleanText(excludeMarked(m.extra.display_text)) : ''; }
function viewHash(m) { return hashString(viewText(m)); }
function hashesTo(end) { return chat().slice(0, end + 1).map(fingerprint); }
function digest(list) { return hashString(list.join('|')); }
function firstMismatch(hashes) {
    const list = chat();
    for (let i = 0; i < hashes.length; i++) if (i >= list.length || hashes[i] !== fingerprint(list[i])) return i;
    return -1;
}

// ───────── messages ─────────

// Text as a reader sees it: no reasoning blocks or tags, line breaks kept as breaks, entities decoded.
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function cleanText(t) {
    return String(t || '').replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '')
        .replace(/<br\s*\/?>|<\/(?:p|div|li|h[1-6]|blockquote)>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (all, dec, hex, name) =>
            dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : ENTITIES[name.toLowerCase()] ?? all)
        .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
// v0.6.28: parts the user marks as not-for-the-record (for example an inner-thoughts info box) are
// removed from every text sent to the summarizer. The chat itself is never changed. One rule per
// line: a tag name ("thoughts" removes <thoughts>…</thoughts>), or "start ~ end" for any
// other pair of markers. A start without its end is left as it is rather than cutting the rest.
function exclusionRules() {
    return String(settings().excludeMarks || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(line => {
        const pair = line.split(' ~ ');
        if (pair.length === 2 && pair[0].trim() && pair[1].trim()) return { start: pair[0].trim(), end: pair[1].trim() };
        const tag = line.replace(/^<\/?|>$/g, '').trim();
        return /^[\w:.-]+$/.test(tag) ? { tag } : null;
    }).filter(Boolean);
}
const reEsc = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function excludeMarked(raw) {
    let t = String(raw || '');
    for (const r of exclusionRules()) {
        t = r.tag ? t.replace(new RegExp(`<${reEsc(r.tag)}(?:\\s[^>]*)?>[\\s\\S]*?<\\/${reEsc(r.tag)}\\s*>`, 'gi'), '\n')
            : t.replace(new RegExp(`${reEsc(r.start)}[\\s\\S]*?${reEsc(r.end)}`, 'g'), '\n');
    }
    return t;
}
// What the summarizer reads of a message.
const EXCLUDED_ONLY = '(only excluded content)';
function msgText(m) { return cleanText(excludeMarked(m?.mes)); }
function speaker(m) { return m.name || (m.is_user ? ctx().name1 : ctx().name2) || 'Someone'; }
// Our own hidden messages still count; messages the user hid themselves are left out.
function eligible(m) { return m && (!m.is_system || m.extra?.[HIDE_KEY]) && cleanText(m.mes); }
function collect(start, end) {
    const out = [];
    for (let i = Math.max(0, start); i <= end; i++) {
        const m = chat()[i];
        if (eligible(m)) out.push({ index: i, name: speaker(m), text: msgText(m) || EXCLUDED_ONLY });
    }
    return out;
}
function pendingCount() {
    const st = state();
    return collect((st?.lastIndex ?? -1) + 1, chat().length - 1).length;
}
function cardText() {
    const c = ctx();
    const ch = c.characters?.[c.characterId];
    const persona = c.powerUserSettings?.persona_description || globalThis.power_user?.persona_description || '';
    const parts = [];
    if (ch) {
        parts.push(`Character: ${ch.name}`);
        for (const k of ['description', 'personality', 'scenario']) {
            const v = cleanText(ch[k] || ch.data?.[k]);
            if (v) parts.push(`${k}: ${v.slice(0, 2500)}`);
        }
    }
    parts.push(`User persona: ${c.name1 || 'User'}`);
    if (persona) parts.push(`persona: ${cleanText(persona).slice(0, 1500)}`);
    return parts.join('\n');
}
function names() { return { char: ctx().name2 || charInfo()?.name || 'the character', user: ctx().name1 || 'the user' }; }

// ───────── hiding ─────────

function setHidden(m, i, hidden) {
    m.is_system = hidden;
    $(`#chat .mes[mesid="${i}"]`).attr('is_system', String(hidden));
}
// v0.7.0-b2b: the value of VISIBLE_KEY on a message shown because the server file took SavePoint's hide away (freeReleased).
const SERVER_SHOWN = 'server';
// v0.6.49: 'off' / 'auto' (every save hides what it recorded) / 'manual' (only the 👻 button does).
// Settings from before v0.6.49 only have `hide`.
function hideModeOf(s) {
    if (['off', 'auto', 'manual'].includes(s.hideMode)) return s.hideMode;
    return s.hide === false ? 'off' : 'auto';
}
// The newest message the hide may reach now: recorded, and outside the latest N kept as they are.
function hideLimit(st, list = chat()) { return Math.min(st.lastIndex, list.length - 1 - num('keepRecent', 0, 200)); }
// In manual mode the hidden range of a room is `st.hideManual` ({ to, at }), set by the 👻 button.
// A range from before the latest switch to manual (or none) does not count: the first time the room
// is seen in manual mode, the range is fixed once from the messages SavePoint actually hides at that
// moment (v0.6.50: hidden ones only, never "opened by the user" marks) and kept in the room.
const freshManual = (h, s = settings()) => !!h && Number.isInteger(h.to) && (Number(h.at) || 0) >= (Number(s.hideManualAt) || 0);
const kept = m => !!m?.extra?.[KEEP_KEY];
function hiddenNow(list = chat()) {
    let to = -1;
    list.forEach((m, i) => { if (m.is_system && m.extra?.[HIDE_KEY]) to = i; });
    return to;
}
// What the 👻 button would hide now: the last index it reaches and how many messages are still shown there.
function manualHidePlan(st, list = chat()) {
    const to = hideLimit(st, list);
    let count = 0;
    for (let i = 0; i <= to; i++) if (list[i] && !list[i].is_system && !kept(list[i])) count++;
    return { to, count };
}
// `rehide`: true for a save (in manual mode it no longer rescans: the range is the button's), 'button'
// for the 👻 button (rescans the range, like a save in auto mode).
// v0.7.0-b2a (H1): `grow` — inside a queued change, may it set new hides (see applyChange)? Outside one, new hides wait while
// the memory is not proved in its file (hidesHeld); hides are taken away either way.
// v0.7.0-b3b1: `release` — hides are only taken away (followHome): nothing new is hidden, no range is queued, nothing is left to redo.
function syncHide({ rehide = false, grow = false, release = false } = {}) {
    // v0.7.0-a1 (review P2-2): while a changed original waits for its turn, the hides follow the memory it will leave.
    // v0.7.0-b3b1a (review of b3b1, P2): following a memory (release), what is taken away is worked out on the memory confirmed, not
    // on the rewind a changed original on this page only would make (that one is the queue's: reconcile).
    const st = release ? state() : liveState(), live = st !== state(), s = settings(), list = chat();
    const may = release ? false : inApply ? grow : !hidesHeld();
    let skipped = false;
    const hold = () => { if (!release) skipped = true; return false; };
    const own = state(), sourcePending = !!own && own.lastIndex >= 0 && firstMismatch(own.hashes) >= 0;
    const mode = hideModeOf(s);
    const can = s.enabled && mode !== 'off' && st && !st.review && hasMemory(st.mem);
    let cutoff = can ? hideLimit(st, list) : -1;
    // v0.7.0-b1: `changed` — a mark on a message (the chat file); `ranged` — the manual range in the memory (its file, at
    // the queued change's own turn): a range alone never writes the chat file.
    let changed = false, ranged = false, reach = -1;
    if (st && mode === 'manual') {
        // v0.7.0-a (plan P2-3): the range is memory: changed only at a turn of the room's queue (inApply). Found
        // anywhere else, this pass uses the new range and a queued change writes it.
        const m = manualRange(st, s, list, can);
        if (m.changed) { if (inApply) { st.hideManual = m.h; ranged = true; } else if (!live && !release) manualQueued(); }
        if (can) {
            reach = Math.min(m.h.to, st.lastIndex);
            cutoff = Math.min(cutoff, reach);
        }
    }
    // Off: nothing new is hidden and nothing hidden is shown (v0.6.74); a "held" mark means nothing any more.
    // "Opened by the user" stays: it is the user's choice, read again when hiding is turned back on.
    if (mode === 'off' && s.enabled) list.forEach(m => { if (m.extra && Object.hasOwn(m.extra, HELD_KEY)) { delete m.extra[HELD_KEY]; changed = true; } });
    // v0.6.74: what SavePoint hid stays hidden whatever the settings (hide off, SavePoint off, the latest N,
    // deleted messages). It is shown again only when it is no longer in valid memory: past the last recorded
    // message after a rewind, a load, a reset or a changed original (no memory / under review: all of it).
    // Recorded again later, it follows the hide setting of that moment.
    const floor = st && !st.review && hasMemory(st.mem) ? st.lastIndex : -1;
    const rescan = rehide && (mode !== 'manual' || rehide === 'button');
    const dropHeld = m => { if (m.extra && Object.hasOwn(m.extra, HELD_KEY)) { delete m.extra[HELD_KEY]; changed = true; } };
    list.forEach((m, i) => {
        const mark = m.extra?.[HIDE_KEY];
        // v0.6.52: 🔖 원문 유지 — what SavePoint hid there is shown again; a hide of the user's own
        // (no SavePoint mark) is left as it is. No other mark is kept on it.
        if (kept(m)) {
            if (mark) { if (m.is_system) setHidden(m, i, false); delete m.extra[HIDE_KEY]; changed = true; }
            for (const k of [VISIBLE_KEY, HELD_KEY]) if (Object.hasOwn(m.extra, k)) { delete m.extra[k]; changed = true; }
            dropLive(m);
            return;
        }
        // v0.7.0-b2b3: a temporary release made final (its change rewound the memory below it: a rewind, a reset, a changed original
        // that went through): its value goes (it rides the next write; the comparisons do not count it).
        if (!live && i > floor && !m.is_system && m.extra?.[LIVE_KEY] !== undefined) { liveShown.delete(m); dropLive(m); }
        // v0.7.0-a2 (review P3-1): what was shown only for a changed original still waiting for its turn (live) is hidden
        // again in manual mode when that change is gone (the original put back exactly) and it is still in the range.
        // Only these: a message the user opened themselves is left as it is.
        // v0.7.0-a3 (review of v0.7.0-a2, P2): "gone" is checked on the memory itself: inside a save turn liveState()
        // gives the memory as it is (not live) while the change is still there.
        if (!live && liveShown.has(m) && !sourcePending && (may || hold())) {
            liveShown.delete(m);
            // v0.7.0-b2b3: the page's value goes; this tab still knows it (liveTok) for the file SillyTavern saved meanwhile.
            if (m.extra && Object.hasOwn(m.extra, LIVE_KEY)) delete m.extra[LIVE_KEY];
            if (can && mode === 'manual' && !mark && !m.is_system && i <= reach && !keepWait(m)) { m.extra ||= {}; m.extra[HIDE_KEY] = 1; setHidden(m, i, true); changed = true; return; }
        }
        // v0.7.0-a4 (review of v0.7.0-a3, P2): while the change is still there, no hide (auto, a save's rescan, 👻) takes it back.
        if (liveShown.has(m) && sourcePending && !m.is_system) return;
        if (mark && m.is_system && i > floor) {
            setHidden(m, i, false); delete m.extra[HIDE_KEY]; dropHeld(m); changed = true;
            // v0.7.0-b2b4 (review of b2b3, P1): a release made final here takes any temporary release's value with it (another
            // tab's, kept on a hide made over it before b2b4): the file it writes must not vouch for that tab's release.
            if (!live) dropLive(m);
            if (live) { liveShown.add(m); const t = `${SESSION}.${++liveSeq}`; m.extra[LIVE_KEY] = t; liveTok.set(m, t); }
            return;
        }
        // v0.7.0-b3d: a message whose 🔖 waits to be put back (keepWait) is hidden by nothing new until that turn (it puts the 🔖 back and
        // takes SavePoint's hide away itself); what was taken away above still goes.
        if (keepWait(m)) return;
        // v0.7.0-b2b: shown because the server file took its hide away: only a save or 👻 pressed hides it again.
        if (rescan && m.extra?.[VISIBLE_KEY] === SERVER_SHOWN && rehide !== 'save' && rehide !== 'button') return;
        if (rescan && i <= cutoff && (may || hold())) {
            // Recheck from #0 on every saved batch. A manually opened message
            // stays open during ordinary redraws, but joins the next save's hide.
            if (m.extra && Object.hasOwn(m.extra, VISIBLE_KEY)) { delete m.extra[VISIBLE_KEY]; changed = true; }
            dropHeld(m);
            if (!m.is_system) {
                m.extra ||= {}; m.extra[HIDE_KEY] = 1; changed = true; liveOff(m);
            }
            // Also repair a stale rendered hide attribute when the saved flag
            // already says hidden. Do not take ownership of user-hidden messages.
            setHidden(m, i, true);
            return;
        }
        if (mark && !m.is_system) {
            // The user unhid it on purpose; leave it visible until the next save.
            // v0.7.0-b2b4: no temporary release of any tab is left on it (this tab's own release never comes here: it takes
            // SavePoint's mark off).
            delete m.extra[HIDE_KEY]; m.extra[VISIBLE_KEY] = true; dropHeld(m); dropLive(m); changed = true; return;
        }
        if (can && mode === 'manual') {
            // v0.6.51: manual mode only keeps what the button hid. Nothing new is hidden here, so a
            // message the user hid and opened again (it carries no SavePoint mark) stays shown.
            // v0.6.74: a hidden message is no longer shown for "keep the latest N"; a "held" mark from
            // before (shown for that reason) is still hidden again when it falls outside the latest N.
            if (m.extra?.[HELD_KEY] && (m.is_system || i > reach)) dropHeld(m);
            else if (m.extra?.[HELD_KEY] && i <= cutoff && (may || hold())) { m.extra[HIDE_KEY] = 1; dropHeld(m); liveOff(m); setHidden(m, i, true); changed = true; }
            return;
        }
        dropHeld(m);
        if (!mark && i <= cutoff && !m.is_system && !m.extra?.[VISIBLE_KEY] && (may || hold())) {
            m.extra ||= {}; m.extra[HIDE_KEY] = 1; liveOff(m); setHidden(m, i, true); changed = true;
        }
    });
    // v0.7.0-b1: inside a queued change its own write sends the marks (after its memory); outside one, a chat save.
    // v0.7.0-b3b1b (review of b3b1a, P2): following a memory (release) fits the page only: whether the chat file is written is decided
    // once, by unhideOnServer (a hide the memory followed no longer covers still on the server), so following saves at most once.
    if (changed) { ctx().swipe?.refresh?.(); if (!inApply && !release) saveChatSoon(); }
    if (skipped && !inApply && homeHere()) home.hideSkipped = true;
    return changed || ranged;
}
const liveShown = new WeakSet();
// v0.7.0-b2b3: the value of this tab's latest temporary release of a message (a new one each time: an older release never vouches
// for a later one). Kept after the message is hidden again, until that release is made final or the message released again.
const liveTok = new WeakMap();
let liveSeq = 0;
// v0.7.0-b2b4 (review of b2b3): hidden again (shown → hidden): the value on the message goes (a temporary release, this tab's or
// another's, is over). This tab keeps its own value (liveTok) for the file SillyTavern may have saved during the release.
function liveOff(m) { if (m?.extra && typeof m.extra === 'object' && Object.hasOwn(m.extra, LIVE_KEY)) delete m.extra[LIVE_KEY]; }
function dropLive(m) { liveTok.delete(m); if (m?.extra && typeof m.extra === 'object' && Object.hasOwn(m.extra, LIVE_KEY)) delete m.extra[LIVE_KEY]; }
// The manual hidden range as it should be now: { h, changed }.
// Messages that went back to unrecorded (rewind, a rolled-back record, even all of them) leave the range for good:
// recorded again, they stay shown until the button is pressed again.
function manualRange(st, s, list, can) {
    let h = st.hideManual, changed = false;
    const floor = hasMemory(st.mem) ? st.lastIndex : -1;
    if (freshManual(h, s) && h.to > floor) { h = { ...h, to: floor }; changed = true; }
    if (can && !freshManual(h, s)) { h = { to: Math.min(hiddenNow(list), st.lastIndex), at: Date.now() }; changed = true; }
    return { h, changed };
}
let manualAsked = null;
function manualQueued() {
    const id = `${roomKey()}|${roomEpoch}`;
    if (manualAsked === id) return;
    manualAsked = id;
    // The change is worked out again at its turn; syncHide there (inApply) writes the range with the change.
    Promise.resolve().then(() => noteMem(cur => {
        const s = settings();
        if (hideModeOf(s) !== 'manual' || !manualRange(cur, s, chat(), s.enabled && !cur.review && hasMemory(cur.mem)).changed) return false;
    }, 'manual hide range', { hides: true })).finally(() => { if (manualAsked === id) manualAsked = null; });
}
function unhideAll(save = true) {
    let changed = false;
    chat().forEach((m, i) => {
        if (!m.extra?.[HIDE_KEY]) return;
        setHidden(m, i, false); delete m.extra[HIDE_KEY]; changed = true;
    });
    // v0.7.0-a: inside a queued change the change's own write saves it.
    if (changed) { ctx().swipe?.refresh?.(); if (save) saveChatSoon(); }
}

// ───────── change detection ─────────

// Returns false while the room needs a decision from the user.
// v0.7.0-a (plan P2-3): a recorded message whose text changed is handled at a turn of the room's queue (the memory
// rolled back, or put under review with its hidden messages shown, in one write). Found here, the change is asked
// for and this returns false until it is made (reconcileNow waits for it). While a reply is being made the change
// waits for it to end (as the save of this change did before).
function reconcile() {
    const st = state();
    if (!st) return true;
    if (st.review) return false;
    if (st.lastIndex < 0) return true;
    if (firstMismatch(st.hashes) < 0) return true;
    cancelRun();
    reconcileQueued();
    return false;
}
// v0.7.0-a1 (review P2-2): what the queued change above will leave, worked out now on a copy (nothing on the page
// changes): the memory rolled back from the changed message, or put under review. The briefing and the hides use it
// while the change waits (a reply being made, an earlier write), as they did when the change was made at once
// (v0.6.104). At a turn of the queue (inApply) and with nothing changed, it is the room's memory itself.
const liveViews = new WeakMap();
function liveState() {
    const st = state();
    if (!st || inApply || st.review || st.lastIndex < 0) return st;
    const k = firstMismatch(st.hashes);
    if (k < 0) return st;
    const cached = liveViews.get(st);
    if (cached && cached.k === k && cached.mem === st.mem && cached.rev === st.rev) return cached.view;
    const view = clone(st);
    if (rollbackFrom(view, k)) view.hashes = view.hashes.slice(0, view.lastIndex + 1);
    else view.review = { at: k };
    liveViews.set(st, { k, mem: st.mem, rev: st.rev, view });
    return view;
}
let reconcileJob = null;
// v0.7.0-b3b1 (b3 design, H2): never in a stopped room: neither queued nor, when it was waiting already, run.
function h2Here() { return homeHere() && !!home.h2; }
function reconcileQueued() {
    const id = `${roomKey()}|${roomEpoch}`;
    if (h2Here()) return Promise.resolve(false);
    if (reconcileJob?.id === id) return reconcileJob.done;
    const job = { id };
    job.done = (async () => {
        for (let i = 0; i < 400 && mainBusy(); i++) await wait(1500);
        if (`${roomKey()}|${roomEpoch}` !== id || h2Here()) return false;
        let what = null;
        try {
            await transact(() => {
                const st = state();
                if (!st || st.review || st.lastIndex < 0) return false;
                const k = firstMismatch(st.hashes);
                if (k < 0) return false;
                if (rollbackFrom(st, k)) {
                    st.hashes = st.hashes.slice(0, st.lastIndex + 1);
                    st.undo = null; st.undoInfo = null;
                    what = { k, rolled: true };
                    return;
                }
                st.review = { at: k };
                unhideAll(false);
                what = { k, rolled: false };
            }, { undoable: false, autosave: false });
        } catch (e) { if (`${roomKey()}|${roomEpoch}` === id) reportError(e); return false; }
        if (what?.rolled) toastr.warning(`기록된 원문 #${what.k}이(가) 바뀌어서 그 구간부터 기록을 되감았어요. 다음 체크포인트나 퀵세이브 때 다시 기록돼요.`, 'SavePoint');
        if (`${roomKey()}|${roomEpoch}` === id) { refreshView(); }
        return !state()?.review;
    })().finally(() => { if (reconcileJob === job) reconcileJob = null; });
    reconcileJob = job;
    return job.done;
}
// The same, waited for: true when the room can go on (nothing changed, or rolled back), false under review.
async function reconcileNow() {
    if (reconcile()) return true;
    if (state()?.review) return false;
    await reconcileQueued();
    return reconcile();
}
async function acceptCurrentSource() {
    if (!state()) return;
    await transact(() => {
        const st = state();
        st.lastIndex = Math.min(st.lastIndex, chat().length - 1);
        st.hashes = hashesTo(st.lastIndex);
        st.floor = st.lastIndex; st.history = []; st.review = null; st.undo = null; st.undoInfo = null;
    }, { undoable: false, grow: true });
}

// ───────── injection ─────────

function recentQuery() {
    const list = chat();
    const out = [];
    for (let i = list.length - 1; i >= 0 && out.length < 6; i--) {
        const m = list[i];
        if (m && !m.is_system && msgText(m)) out.unshift(msgText(m));
    }
    return out.join('\n').slice(-5000);
}
function rawExcerpt(scene) {
    if (scene.external && scene.segs.every(g => !g.external && !g.source)) return '';
    for (const g of scene.segs.filter(g => !g.external && !g.source)) for (const p of g.points) for (const n of p.msgs) {
        if (Number.isInteger(n) && chat()[n]) return msgText(chat()[n]).slice(0, 600);
    }
    return '';
}
function injNeedKey(st, opts) {
    const { rawRecall, ...rest } = opts;
    return `${roomKey()}|${st.rev || 0}|${JSON.stringify({ ...rest, rawRecall: !!rawRecall })}`;
}
// One piece (one injection built) per timer turn; it stops when the tab is left or the figures go out
// of date, and starts again when the tab shows them. A finished figure is drawn by a normal render.
const needJob = { key: null, timer: null };
function startNeedJob(st, { outline, points }) {
    const key = ui.injNeedKey;
    if (!key || needJob.key === key) return;
    clearTimeout(needJob.timer);
    const want = [];
    if (outline) want.push(['injNeed', neededBudgetSteps(st.mem, ui.injOpts)]);
    if (points) want.push(['injNeedPoints', neededBudgetSteps(st.mem, ui.injOpts, 100000, { points: true })]);
    if (!want.length) return;
    needJob.key = key;
    const step = () => {
        needJob.timer = null;
        if (needJob.key !== key) return;
        if (ui.injNeedKey !== key || !ui.open || ui.tab !== 'inject') { needJob.key = null; return; }
        let r;
        try { r = want[0][1].next(); } catch (e) { needJob.key = null; console.error('[SavePoint] needed limit failed', e); return; }
        if (r.done) {
            ui[want[0][0]] = r.value; want.shift();
            if (!want.length) { needJob.key = null; render(); return; }
        }
        needJob.timer = setTimeout(step, 0);
    };
    needJob.timer = setTimeout(step, 0);
}
function refreshInjection() {
    // v0.7.0-a1 (review P2-2): a reply started while a changed original waits for its turn gets the memory it will leave.
    const st = liveState(), s = settings();
    let text = '';
    ui.inj = null;
    if (s.enabled && st && hasChat() && !st.review && hasMemory(st.mem)) {
        const opts = {
            budget: num('budget', 300, 100000), titleCap: num('titleCap', 0, 20000), recentScenes: num('recentScenes', 0, 20),
            query: recentQuery(), recall: !!s.recall, rawRecall: s.rawRecall ? rawExcerpt : null,
            ignoreNames: [names().char, names().user, charInfo()?.name].filter(Boolean),
        };
        ui.inj = buildInjection(st.mem, opts);
        ui.injOpts = opts;
        // v0.6.73: the "needed limit" figures are kept while memory and injection settings stay the same,
        // and worked out in small pieces only when the tab shows them (injectLevelsHtml → startNeedJob).
        const key = injNeedKey(st, opts);
        if (key !== ui.injNeedKey || ui.injNeedMem !== st.mem) { ui.injNeedKey = key; ui.injNeedMem = st.mem; ui.injNeed = undefined; ui.injNeedPoints = undefined; }
        text = ui.inj.text;
    } else if (ui.injNeedKey !== null) {
        // v0.6.79: nothing to inject here (no memory, off, under review): figures worked out for another room or
        // memory are dropped, and a calculation still running for them stops at its next piece.
        ui.injNeedKey = null; ui.injNeedMem = null; ui.injNeed = undefined; ui.injNeedPoints = undefined;
    }
    ctx().setExtensionPrompt(PROMPT_KEY, text, Number(s.position), num('depth', 0, 999), false, Number(s.role));
}

// ───────── AI calls ─────────

class Cancelled extends Error {}
// v0.6.61: a change that was no longer valid at its turn (see transact `still`). Nothing was changed.
class Stale extends Cancelled { constructor(m) { super(m); this.name = 'Stale'; } }
// v0.7.0-b1g (review of b1f, P1-1): another memory was linked to the room while a change of it was being saved (another device's
// reset read by `다시 확인`): the page follows that memory now; the change's own end ("saved") is not reported.
const RELINKED_TEXT = '저장하는 사이 이 방의 기억이 바뀌었어요. 다시 불러온 기억에 맞춰 화면을 갱신했어요.';
class Relinked extends Stale { constructor(m = RELINKED_TEXT) { super(m); this.name = 'Relinked'; } }
class RequestTimeout extends Error {
    // kind: 'idle' = no new output for the wait limit, 'total' = the overall maximum was reached,
    // 'limit' = a request whose progress cannot be seen ran past its single time limit.
    constructor(message, kind = 'limit') { super(message); this.kind = kind; }
}
function cancelRun() {
    if (!ui.run) return;
    ui.run.cancelled = true;
    try { ui.run.ctrl?.abort(); } catch { /* ignore */ }
    for (const f of ui.run.onCancel || []) { try { f(); } catch { /* ignore */ } }
}
// A profile can stream cumulative answer text and reasoning separately. Keep only lengths
// in diagnostics; reasoning and partial JSON never enter memory or hiding decisions.
// A request that passes the time limit is abandoned: its signal is aborted and, if a reply still
// arrives later, nobody is waiting for it any more, so it can neither be saved nor touch the
// progress line of a newer task.
let reqSeq = 0, reqTicker = null;
const fmtSec = ms => { const t = Math.floor(ms / 1000); return t >= 60 ? `${Math.floor(t / 60)}분 ${String(t % 60).padStart(2, '0')}초` : `${t}초`; };
// A configured limit reads better as "5분" than "5분 00초".
const fmtLimit = ms => { const t = Math.round(ms / 1000); return t >= 60 && t % 60 === 0 ? `${t / 60}분` : fmtSec(ms); };
function limitText(r) {
    if (!r?.limitMode) return '';
    if (r.limitMode === 'idle') return `대기 ${fmtLimit(r.idleMs)} · 출력 중 연장 · 최대 ${fmtLimit(r.totalMs)}`;
    return `전체 제한 ${fmtLimit(r.totalMs)}`;
}
function reqText() {
    const r = ui.req;
    if (!r) return '';
    const step = (r.attempt ? `재요청${r.why ? ` (${r.why})` : ''}` : '첫 요청') + ` · 입력 ${r.chars.toLocaleString()}자`;
    if (r.phase === 'got') return `${step} · 응답 받음 (${fmtSec(r.ms)}) · 검사 중`;
    const elapsed = fmtSec(Date.now() - r.start);
    const lim = limitText(r);
    const quiet = r.limitMode === 'idle' && r.lastOutputAt && Date.now() - r.lastOutputAt >= 30000 ? ` · 새 출력 없음 ${fmtSec(Date.now() - r.lastOutputAt)}` : '';
    if (r.phase === 'stream') return `${step} · 수신 중 ${elapsed} · 사고 ${(r.reasoningChars || 0).toLocaleString()}자 / 본문 ${(r.textChars || 0).toLocaleString()}자${quiet}${lim ? ` · ${lim}` : ''}`;
    return `${step} · 응답 대기 ${elapsed}${lim ? ` · ${lim}` : ''}`;
}
function tickReq() {
    clearInterval(reqTicker);
    reqTicker = setInterval(() => {
        if (!ui.req || !['wait', 'stream'].includes(ui.req.phase)) { clearInterval(reqTicker); reqTicker = null; return; }
        $('#sp_overlay .sp-req').text(reqText());
        if (ui.progress === '짧은 연결 시험') $('#sp_probe_result').text(reqText());
    }, 1000);
}
async function readModelReply(reply, progress, active) {
    if (typeof reply === 'function') reply = await reply();
    let text = '', reasoningChars = 0, finishReason = null;
    const take = value => {
        if (!active()) throw new Cancelled('중지했어요.');
        const msg = value?.choices?.[0]?.message;
        const body = typeof value === 'string' ? value : value?.text ?? value?.content ?? msg?.content;
        if (typeof body === 'string') text = body;
        const thought = value?.state?.reasoning ?? value?.reasoning ?? msg?.reasoning_content;
        reasoningChars = typeof thought === 'string' ? thought.length : reasoningChars;
        finishReason = value?.finish_reason ?? value?.choices?.[0]?.finish_reason ?? finishReason;
        progress({ textChars: text.length, reasoningChars, finishReason });
    };
    if (reply && typeof reply[Symbol.asyncIterator] === 'function') {
        for await (const chunk of reply) take(chunk);
    } else take(reply);
    return { text, reasoningChars, finishReason };
}
async function llm(prompt, run, { attempt = 0, why = '', responseLength, timeoutSeconds, parts = null } = {}) {
    if (run) run.requestRecord = null;
    const s = settings(), c = ctx(), max = responseLength ?? num('responseLength', 500, 64000);
    assertPromptFits(prompt, num('inputChars', 5000, 1000000));
    const limit = (timeoutSeconds ?? num('timeoutSec', 5, 3600)) * 1000;
    const id = ++reqSeq;
    const profileId = s.profileId;
    const stream = !!profileId && !!s.requestStream;
    // v0.6.24: when the reply streams, the wait limit only counts time without new output, so a
    // model that is still thinking or writing is not cut off; the overall maximum still applies.
    // A request whose progress cannot be seen keeps one time limit for the whole request.
    const idleMode = stream && timeoutSeconds === undefined;
    const totalLimit = idleMode ? Math.max(limit, num('timeoutTotalMin', 1, 120) * 60000) : limit;
    const effort = ['low', 'high', 'max'].includes(s.reasoningEffort) ? s.reasoningEffort : '';
    const start = Date.now();
    let accepting = true;
    const stats = { at: start, task: ui.progress || '요청', profile: profileLabel(), stream: false,
        effort: profileId ? effort || '프로필 설정' : '메인 API 설정', chars: prompt.length,
        maxTokens: max, textChars: 0, reasoningChars: 0, firstDataMs: null, firstReasoningMs: null, firstTextMs: null, finishReason: null,
        limitMode: idleMode ? 'idle' : 'limit', idleMs: idleMode ? limit : null, totalMs: totalLimit, lastOutputMs: null,
        ...(parts ? { parts: { ...parts } } : {}) };
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const onRunAbort = () => ctrl?.abort();
    if (run?.ctrl?.signal?.aborted) ctrl?.abort(); else run?.ctrl?.signal?.addEventListener?.('abort', onRunAbort);
    const active = () => accepting && !run?.cancelled && !ctrl?.signal?.aborted;
    let seen = 0, idleTimer = null, onIdle = null;
    const armIdle = () => { if (!idleMode || !onIdle) return; clearTimeout(idleTimer); idleTimer = setTimeout(onIdle, limit); };
    const progress = part => {
        if (!active()) return;
        // Only output that actually grew counts as activity; a repeated cumulative chunk or an
        // empty keep-alive does not restart the wait.
        const total = (part.textChars || 0) + (part.reasoningChars || 0);
        if (total > seen) { seen = total; stats.lastOutputMs = Date.now() - start; armIdle(); if (run && ui.req?.id === id) ui.req.lastOutputAt = Date.now(); }
        if (run && ui.req?.id !== id) return;
        Object.assign(stats, part);
        if (stats.firstDataMs === null && (stats.textChars || stats.reasoningChars)) stats.firstDataMs = Date.now() - start;
        // A thinking model may stream only reasoning for minutes: the first body text is timed separately.
        if (stats.firstReasoningMs === null && stats.reasoningChars) stats.firstReasoningMs = Date.now() - start;
        if (stats.firstTextMs === null && stats.textChars) stats.firstTextMs = Date.now() - start;
        if (run && stats.stream) ui.req = { ...ui.req, ...part, phase: 'stream' };
    };
    const send = async () => {
        let res;
        if (profileId) {
            const svc = c.ConnectionManagerRequestService;
            if (!svc?.sendRequest) throw new Error('이 실리태번 버전에서는 연결 프로필로 요청할 수 없어요. 설정에서 요약 AI를 메인 API로 바꿔 주세요.');
            const p = profiles().find(x => x.id === profileId);
            if (!p) throw new Error('선택한 연결 프로필을 찾을 수 없어요. 설정에서 요약 AI를 다시 골라 주세요.');
            stats.model = p.model || '';
            const payload = p.mode === 'tc' ? prompt : [{ role: 'user', content: prompt }];
            if (p.mode === 'tc') stats.effort = '프로필 설정 (텍스트 완성)';
            const overrides = effort && p.mode !== 'tc' ? { reasoning_effort: effort } : {};
            res = await svc.sendRequest(p.id, payload, max,
                { stream, signal: ctrl?.signal ?? null, extractData: true, includePreset: true, includeInstruct: true }, overrides);
        } else res = await c.generateRaw({ prompt, responseLength: max });
        stats.stream = typeof res === 'function' || !!res?.[Symbol.asyncIterator];
        const result = await readModelReply(res, progress, active);
        return result.text;
    };
    if (run) { ui.req = { id, attempt, why, start, phase: 'wait', chars: prompt.length, limitMode: stats.limitMode, idleMs: stats.idleMs, totalMs: totalLimit, lastOutputAt: null }; render(); tickReq(); }
    let timer, onCancel;
    const limitP = new Promise((_, reject) => {
        if (idleMode) {
            onIdle = () => reject(new RequestTimeout(stats.lastOutputMs === null
                ? `${fmtLimit(limit)} 동안 응답이 하나도 오지 않았어요.`
                : `마지막 출력 뒤 ${fmtLimit(limit)} 동안 새 출력이 없었어요.`, 'idle'));
            timer = setTimeout(() => reject(new RequestTimeout(`전체 최대 시간 ${fmtLimit(totalLimit)}에 도달해서 중단했어요. 응답은 아직 이어지는 중이었어요.`, 'total')), totalLimit);
        } else timer = setTimeout(() => reject(new RequestTimeout(`응답이 ${fmtLimit(limit)} 안에 오지 않았어요.`, 'limit')), limit);
    });
    armIdle();
    const request = send();
    request.catch(() => {});   // a late failure after the time limit is ignored
    const cancelP = new Promise((_, reject) => { onCancel = () => reject(new Cancelled('중지했어요.')); if (run) (run.onCancel ||= []).push(onCancel); });
    try {
        const raw = await Promise.race([request, limitP, cancelP]);
        stats.status = 'received';
        if (run && ui.req?.id === id) { ui.req = { ...ui.req, phase: 'got', ms: Date.now() - start }; render(); }
        return raw;
    } catch (e) {
        stats.status = e instanceof RequestTimeout ? 'timeout' : run?.cancelled || e instanceof Cancelled ? 'cancelled' : 'error';
        if (e instanceof RequestTimeout) stats.timeoutKind = e.kind;
        if (e instanceof RequestTimeout) { try { ctrl?.abort(); } catch { /* ignore */ } }
        throw e;
    } finally {
        accepting = false;
        stats.ms = Date.now() - start;
        if (run) run.requestRecord = { ...stats };
        if (!run || ui.req?.id === id) ui.lastRequest = { ...stats };
        clearTimeout(timer); clearTimeout(idleTimer);
        run?.ctrl?.signal?.removeEventListener?.('abort', onRunAbort);
        if (run?.onCancel) run.onCancel = run.onCancel.filter(f => f !== onCancel);
    }
}
async function testConnection() {
    if (ui.run) { toastr.info('진행 중인 요청이 끝난 뒤 시험해 주세요.'); return; }
    if (!settings().profileId && mainBusy()) { toastr.info('본편 생성이 끝난 뒤 시험해 주세요.'); return; }
    const run = newRun(state(), -1);
    ui.progress = '짧은 연결 시험';
    $('#sp_probe_result').text('짧은 연결 시험 · 응답 대기 중…');
    try {
        const raw = await llm('Reply with only this JSON object: {"ok":true}', run, { responseLength: 1024, timeoutSeconds: Math.min(60, num('timeoutSec', 5, 3600)) });
        if (run.cancelled) throw new Cancelled('중지했어요.');
        if (!raw.trim()) throw new Error(`응답은 왔지만 본문이 비어 있어요 (사고 ${ui.lastRequest?.reasoningChars || 0}자).`);
        ui.probeResult = `짧은 요청 응답: ${fmtSec(ui.lastRequest.ms)} · 본문 ${raw.length.toLocaleString()}자 / 사고 ${ui.lastRequest.reasoningChars.toLocaleString()}자. 긴 대화의 수집 성공 여부는 별도로 확인해야 해요.`;
        ui.lastError = null;
        toastr.success(ui.probeResult);
    } catch (e) {
        ui.probeResult = `짧은 연결 시험: ${errorText(e)}`;
        ui.lastError = { at: Date.now(), range: '짧은 연결 시험', detail: [ui.probeResult] };
        toastr.warning(ui.probeResult);
    } finally {
        endRun(run);
        $('#sp_probe_result').text(ui.probeResult || '');
    }
}
// The full error text: SillyTavern wraps the real error as "API request failed" with the
// original in .cause, so walk the chain and add any status code found on the way.
function errorText(e) {
    const parts = [], seen = new Set();
    let status = null, cur = e;
    for (let k = 0; cur && k < 5 && !seen.has(cur); k++) {
        seen.add(cur);
        const msg = typeof cur === 'string' ? cur : cur.message || cur.error?.message || (typeof cur.error === 'string' ? cur.error : '') || cur.statusText || '';
        if (msg && !parts.includes(String(msg))) parts.push(String(msg).slice(0, 300));
        status ??= cur.status ?? cur.statusCode ?? cur.response?.status ?? cur.error?.code ?? null;
        cur = typeof cur === 'object' ? cur.cause : null;
    }
    if (!parts.length) parts.push(String(e));
    return parts.join(' ← ') + (status !== null && status !== undefined && status !== '' ? ` (상태 ${status})` : '');
}
// What a reply looked like, for the failure details.
function replyKind(raw) {
    const t = String(raw ?? '');
    if (!t.trim()) return '빈 응답';
    const rest = t.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '').replace(/^[\s\S]*?<\/think(?:ing)?>/i, '').trim();
    if (!rest) return '생각(think) 부분만 있음';
    return null;
}
function parseJson(text, open = '{', close = '}') {
    const t = String(text || '').replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '')
        .replace(/^[\s\S]*?<\/think(?:ing)?>/i, '').replace(/```[a-z]*\n?/gi, '').trim();
    if (!t) throw new Error('요약 AI가 빈 응답을 보냈어요. 띵킹 모델이면 설정의 "응답 최대 토큰"을 늘려 주세요.');
    const a = t.indexOf(open), b = t.lastIndexOf(close);
    if (a < 0 || b <= a) throw new Error('요약 AI가 JSON 형식으로 답하지 않았어요.');
    const body = t.slice(a, b + 1);
    try { return JSON.parse(body); } catch { /* lenient */ }
    try { return JSON.parse(body.replace(/,\s*([}\]])/g, '$1')); } catch { /* fall through */ }
    throw new Error('요약 AI 응답을 해석하지 못했어요 (JSON 오류). 응답 최대 토큰이 부족해 잘렸을 수 있어요.');
}
function newRun(st, end, kind = '') {
    // kind: 'save' (quick save / scene clear), 'auto' (checkpoint), 'check', 'other' (memory edits by AI),
    // '' (no banner). The saving banner and the leaving-the-room notice depend on it.
    const run = { id: newId(), st, key: roomKey(), epoch: roomEpoch, cancelled: false, hashes: hashesTo(end), lootCounted: new Set(),
        viaMain: !settings().profileId, ctrl: typeof AbortController === 'function' ? new AbortController() : null,
        kind, from: (st?.lastIndex ?? -1) + 1, roomName: `${charInfo()?.name ? charInfo().name + ' · ' : ''}${roomLabel(roomKey())}` };
    ui.run = run;
    updateSaveBanner();
    return run;
}
// v0.7.0-a2 (review P2-1): the fingerprints already in the run's memory are those of the messages the run read (a
// recorded message edited before the run began is never saved over with its new fingerprint).
function baseMatches(run) { return (run.st?.hashes || []).every((h, i) => h === run.hashes[i]); }
function assertValid(run, upTo) {
    const ok = !run.cancelled && run.key === roomKey() && run.epoch === roomEpoch && state() === run.st &&
        !run.st.review && firstMismatch(run.hashes.slice(0, upTo + 1)) === -1 && baseMatches(run) && !(run.viaMain && mainBusy());
    if (!ok) { run.cancelled = true; throw new Cancelled('대화나 채팅방이 바뀌어서 이 구간은 저장하지 않았어요.'); }
}
// v0.6.60: at the turn of a run's write in the room's queue, right before its result is applied: the run is
// still on, the memory is the one the result was worked out from, and the messages it read are unchanged
// (a message edited while the write waited for its file check is not recorded from its old text).
function assertStill(run, upTo, base) {
    // v0.7.0-a1 (review P2-1): the run's memory must be the page's own (never a tidied copy read through state()).
    const ok = !run.cancelled && run.key === roomKey() && run.epoch === roomEpoch && state() === run.st && run.st === pageMem() && run.st.mem === base &&
        !run.st.review && firstMismatch(run.hashes.slice(0, upTo + 1)) === -1 && baseMatches(run);
    if (!ok) { run.cancelled = true; throw new Cancelled('기록하는 사이 대화나 기억이 바뀌어서 이 구간은 저장하지 않았어요. 다시 세이브해 주세요.'); }
    return true;
}
function endRun(run) {
    if (ui.bannerOff === run) ui.bannerOff = null;
    if (ui.run === run) { ui.run = null; ui.progress = ''; ui.req = null; applyPendingSettings(); }
    render();
    if ((run.notice || run.doneText) && run.key === roomKey()) {
        if (run.notice) flashSaveBanner(run.notice.text, { tone: run.notice.tone, goto: run.goto, news: run.news });
        else flashSaveBanner(run.doneText, { goto: run.goto, news: run.news });
    }
    else updateSaveBanner();
}
function checkpoint(st) {
    const { undo, ...rest } = st;
    return clone(rest);
}

// One chunk: ask, check, retry once with the problems listed, then give up without saving.
function extractPrompt(mem, chunk, note = '') { return extractPromptParts(mem, chunk, note).text; }
function extractPromptParts(mem, chunk, note = '') {
    const marked = lootForChunk(chunk);
    return buildExtractPromptParts({ guide: settings().guide || DEFAULT_GUIDE, names: names(), card: cardText(), context: { ...promptContext(mem, chunk.text), time: storyTimeContext(mem) }, chunk, note: [note, lootBlock(marked)].filter(Boolean).join('\n\n') });
}
function lootForChunk(chunk) {
    const items = state()?.lootQueue || [];
    if (!items.length) return [];
    return lootInChunk(items.filter(x => !lootStatus(x, roomKey(), chat(), fingerprint, viewHash)), chunk.indices);
}
async function extractChunk(mem, chunk, run, { note = '', expectContinue } = {}) {
    const built = extractPromptParts(mem, chunk, note), prompt = built.text;
    let data = null, errors = [], lang = [];
    const tries = [];   // what each request did, for the failure details
    let lastKind = '';
    const fail = (head, detail) => {
        ui.lastError = { at: Date.now(), range: `#${chunk.from}–#${chunk.to}`, detail: [...tries.map((t, k) => `${k ? '재요청' : '첫 요청'}: ${t}`), ...detail] };
        const err = new Error(head);
        err.detail = ui.lastError.detail; err.chunk = { from: chunk.from, to: chunk.to };
        ui.lastError.request = requestLines(run.requestRecord);
        return err;
    };
    // v0.7.5-a1: a reply that passed every check but keeps one scene across a new story day (by its own time stamps) is asked once
    // more to split there. It is kept: when the second request fails, times out or does not pass, the first reply is saved as before
    // (the range is never lost to this check), and a second reply that still does not split is saved as it is.
    let kept = null;
    const accept = (data, fixes, dropped, extra = '') => {
        const merged = fixes.filter(f => f.startsWith('merged:')).length;
        const moved = fixes.filter(f => f.startsWith('start:')).map(f => f.split(':')[2].split('>')[1]);
        const said = [merged ? `앞 장면에 이어지는 장면 ${merged}개를 앞 장면에 합쳤어요` : '', moved.length ? `장면 시작 번호가 맞지 않아 ${moved.map(n => '#' + n).join(', ')}부터로 고쳤어요` : ''].filter(Boolean);
        const titles = fixes.filter(f => f.startsWith('title:')).length, outlines = fixes.filter(f => f.startsWith('outline:')).length;
        if (titles) said.push(`제목 ${titles}개를 임시로 보완했어요`);
        if (outlines) said.push(`개요 ${outlines}개를 포인트로 임시 보완했어요`);
        const points = fixes.filter(f => f.startsWith('point:')).length;
        if (points) said.push(`다른 장면의 메시지를 근거로 단 요약 ${points}줄을 그 장면으로 옮겼어요`);
        const places = fixes.filter(f => f.startsWith('place:')).length;
        if (places) said.push(`장소를 물건으로 적은 기록 ${places}개를 장소 기록으로 고쳤어요`);
        const named = fixes.filter(f => f.startsWith('autoname:')).map(f => f.split(':').slice(2).join(':'));
        if (named.length) said.push(`번호 대신 쓴 이름 ${named.length}개를 새로 추가했어요(${named.join(', ')})`);
        if (dropped) said.push(`장소가 영어로 오지 않아 ${dropped}곳을 비워 두었어요`);
        if (extra) said.push(extra);
        if (said.length) ui.lastFix = { at: Date.now(), range: `#${chunk.from}–#${chunk.to}`, text: said.join(' · ') };
        Object.defineProperty(data, 'lootWhy', { value: attachLoot(data, lootForChunk(chunk)).why, enumerable: false });
        return data;
    };
    const DAY_KEPT = '날이 바뀐 곳에서 장면을 나누도록 다시 물었지만 나뉘지 않아, 첫 응답을 저장했어요';
    const DAY_LOST = '날이 바뀐 곳에서 장면을 나눈 답이 왔지만 첫 응답의 날짜나 상태 변경이 빠져 있어, 첫 응답을 저장했어요';
    // v0.7.5-a7: what was found missing, so a capture of the line says why (" (시간 1개 · 상태 변경 1개)").
    const lostWhat = s => { const t = /time stamps (\d+)/.exec(s), c = /changes (\d+)/.exec(s), r = /saved states (\d+)/.exec(s);
        const out = [t && `시간 ${t[1]}개`, c && `상태 변경 ${c[1]}개`, r && `저장 결과 ${r[1]}개`, s === 'unreadable' && '비교 실패'].filter(Boolean);
        return out.length ? ` (빠진 것: ${out.join(' · ')})` : ''; };
    const DAY_FAIL = '날이 바뀐 곳에서 장면을 나누도록 다시 물었지만 그 답을 받지 못했거나 쓸 수 없어, 첫 응답을 저장했어요';
    // v0.7.5-a2/a3 (GPT reviews of a1 and a2): the second reply is taken only when it really is the first one split ('split': no new day
    // left inside a scene, more scenes than before, or the continued scene made new when that was all that was asked) and nothing of
    // the first one was lost on the way ('lost': see splitKeeps). Anything else saves the first reply.
    // v0.7.5-a10 (real use: a night into the next morning stayed one scene, with no notice): a first reply that is asked again for
    // other problems is also told where its scenes run into a new day (the same notes, first in the list), since the second request
    // is the last one. The second reply is then taken by the usual checks only; what became of the new day is said in the notice.
    let dayToo = 0;
    // v0.7.5-a13 (GPT review of a10, P2-1): the new-day notes are kept apart from the errors and come after them (in the 25-line list
    // and in the input limit): a request that fitted before a10 is never stopped by them, they are left out instead.
    let dayNotes = [], dayFirst = null;
    const DAY_TOO_OK = '검사 오류를 고쳐 달라고 다시 물으면서 날이 바뀐 곳에서 장면도 나눴어요';
    const DAY_TOO_NOT = '검사 오류를 고쳐 달라고 다시 물으면서 날이 바뀐 곳도 알렸지만, 답이 장면을 나누지 않았어요';
    const dayLeft = n => `검사 오류로 이미 다시 물어서, 날이 바뀐 곳 ${n}곳에서 장면을 나누지 못했어요`;
    // v0.7.5-a14 (real use: "그 답을 받지 못했거나 쓸 수 없어" with no way to see why): why the second reply was not usable, for the
    // copy-result report (same place as the comparison lines).
    const badWhy = lines => { ui.lastSplit = { title: '날 바뀜 재요청 답을 못 씀', at: Date.now(), range: `#${chunk.from}–#${chunk.to}`, lost: 'unusable', detail: lines.slice(0, 60), more: Math.max(0, lines.length - 60) }; };
    let lostNow = '';   // v0.7.5-a8 (GPT review of a7, P3): compared once, read by the verdict and the notice
    const splitWhy = d => {
        if (dayBreaks(d, { mem, chunk, expectContinue }).length || !(d.scenes.length > kept.data.scenes.length || (kept.startOnly && d.scenes[0].scene === 'new'))) return 'split';
        const detail = [];
        lostNow = splitKeeps(kept.data, d, { mem, chunk, detail, save: { room: run.key, boxMode: settings().boxMode, questMode: settings().questMode } });   // v0.7.5-a19: as the real save
        // v0.7.5-a11: what did not match, for the copy-result report (this page only, until the next comparison).
        ui.lastSplit = lostNow ? { at: Date.now(), range: `#${chunk.from}–#${chunk.to}`, lost: lostNow, detail: detail.slice(0, 60), more: Math.max(0, detail.length - 60) } : null;
        return lostNow ? 'lost' : '';
    };
    for (let attempt = 0; attempt < 2; attempt++) {
        let raw;
        const start = Date.now();
        const why = attempt ? lastKind : '';
        const limit = num('inputChars', 5000, 1000000);
        const ask = notes => prompt + retryNote([...groupErrors(errors, { retry: true }), ...notes], lang) + extractionRepairNote(chunk, data);
        let requestPrompt = attempt ? ask(dayNotes) : prompt;
        if (attempt && dayNotes.length && (requestPrompt.length > limit || groupErrors(errors).length >= 25)) { dayNotes = []; dayToo = 0; requestPrompt = ask([]); }
        try {
            assertPromptFits(requestPrompt, limit, attempt ? { ...built.parts, retry: requestPrompt.length - prompt.length } : built.parts);
            run.lootAttempted = lootForChunk(chunk).map(x => x.id);
            raw = await llm(requestPrompt, run, { attempt, why, parts: attempt ? { ...built.parts, retry: requestPrompt.length - prompt.length } : built.parts });
        }
        catch (e) {
            if (run.cancelled || e instanceof Cancelled) throw new Cancelled('중지했어요.');
            if (kept) { tries.push(`${fmtSec(Date.now() - start)} · 요청 실패 — 첫 응답을 저장`); badWhy([`request failed: ${errorText(e)}`]); return accept(kept.data, kept.fixes, 0, DAY_FAIL); }
            if (e instanceof RequestTimeout) {
                const r = ui.lastRequest;
                tries.push(`${fmtSec(Date.now() - start)} · ${timeoutLabel(e)}${r ? ` · 수신 본문 ${r.textChars}자 / 사고 ${r.reasoningChars}자` : ''}`);
                throw fail(`${e.message} 이 구간(#${chunk.from}–#${chunk.to})은 취소했고 저장하지 않았어요.`, ['부분 응답과 늦게 도착하는 응답은 저장하지 않아요. 결과 복사의 마지막 요청에서 수신 여부를 확인할 수 있어요.']);
            }
            tries.push(`${fmtSec(Date.now() - start)} · 요청 오류: ${errorText(e)}`);
            throw fail(`요약 AI 요청이 실패했어요 (#${chunk.from}–#${chunk.to}): ${errorText(e)}`, partsLines(e?.parts, e?.chars));
        }
        if (run.cancelled) throw new Cancelled('중지했어요.');
        const took = `${fmtSec(Date.now() - start)} · 입력 ${requestPrompt.length.toLocaleString()}자 (원문 ${chunk.text.length.toLocaleString()}자) · 응답 ${String(raw ?? '').length.toLocaleString()}자`;
        const kind = replyKind(raw);
        let parsed = false;
        let fixes = [];
        try { data = parseJson(raw); parsed = true; fixes = normalizeResult(data, { mem, chunk }); errors = validateResult(data, { mem, chunk, expectContinue }); }
        catch (e) { data = null; errors = [parsed ? `Could not read the reply: ${e.message}` : 'The reply was not valid JSON.']; }
        // v0.7.5-a21 (real use: a first save failed twice over names written instead of ids): on the last reply, when that is the
        // only problem left, the names are declared as new entities on a copy, and the copy is kept only if it then passes.
        if (attempt === 1 && !kept && data) {
            const got = declaredCopy(data, errors, { mem, chunk, expectContinue });   // v0.7.5-a22: copy, declare and check in core.js
            if (got) { data = got.data; errors = []; fixes = [...fixes, ...got.made.map(x => `autoname:${x.type}:${x.name}`)]; }
        }
        lang = data ? resultLanguageIssues(data) : [];
        // v0.6.103: on the last try, a place label ("where") still not in English is left out instead of losing the whole
        // range: the scene keeps the place it had (a continued scene) or has none. Any other problem still fails.
        if (attempt === 1 && kept) {
            const done = !!data && !errors.length && !lang.length, why = done ? splitWhy(data) : 'bad';
            const said = { '': '통과 (날이 바뀐 곳에서 나눔)', split: '나뉘지 않음 — 첫 응답을 저장', lost: `나눴지만 첫 응답의 기록이 빠짐(${lostNow}) — 첫 응답을 저장`, bad: '쓸 수 없는 답 — 첫 응답을 저장' }[why];
            tries.push(`${took} · ${kind || said}`);
            if (why === 'bad') badWhy([...(kind ? [`reply: ${kind}`] : []), ...groupErrors(errors), ...(lang.length ? [`Not English: ${lang.join(', ')}`] : [])]);
            if (!why) return accept(data, fixes, 0);
            return accept(kept.data, kept.fixes, 0, { split: DAY_KEPT, lost: DAY_LOST + lostWhat(lostNow), bad: DAY_FAIL }[why]);
        }
        let dropped = 0;
        if (attempt === 1 && !errors.length && lang.length && lang.every(w => /^scenes\[\d+\]\.where$/.test(w))) {
            for (const w of lang) delete data.scenes[Number(/\d+/.exec(w)[0])].where;
            dropped = lang.length; lang = [];
        }
        // Only on the first try, and only for a reply with nothing else wrong.
        const days = attempt === 0 && data && !errors.length && !lang.length ? dayBreaks(data, { mem, chunk, expectContinue }) : [];
        if (days.length) { kept = { data, fixes, startOnly: days.every(d => d.startsWith('scenes[0] continues the OPEN SCENE')) }; errors = days; }
        const also = attempt === 0 && data && !days.length && (errors.length || lang.length) ? dayBreaks(data, { mem, chunk, expectContinue }) : [];
        const failed = errors.length;
        if (also.length) { dayToo = also.length; dayNotes = also; dayFirst = { n: data.scenes.length, startOnly: also.every(d => d.startsWith('scenes[0] continues the OPEN SCENE')) }; }
        lastKind = kind || (also.length ? `검사 실패 ${failed}건${lang.length ? ' · 영어 아님' : ''} + 날이 바뀐 장면 ${also.length}곳 · 재요청` : days.length ? `날이 바뀐 장면 ${days.length}곳 · 나누기 재요청` : !parsed ? 'JSON 해석 실패' : !data ? '응답 처리 오류' : errors.length ? `검사 실패 ${errors.length}건` : lang.length ? `영어 아님 ${lang.length}곳` : dropped ? `통과 (영어 아닌 장소 ${dropped}곳 비움)` : '통과');
        tries.push(`${took} · ${lastKind}`);
        if (!errors.length && !lang.length) {
            // v0.7.5-a10: after a retry for other problems, say whether the reply still keeps a scene across a new day (it cannot be
            // asked again), or that the new day the first reply had was split as well.
            const left = attempt === 1 ? dayBreaks(data, { mem, chunk, expectContinue }).length : 0;
            // v0.7.5-a13 (GPT review of a10, P3): "split as well" only when the reply really has more scenes (or made the continued
            // scene new when that was all that was asked); a reply that only dropped the new day keeps one scene and says so.
            const split = dayFirst && (data.scenes.length > dayFirst.n || (dayFirst.startOnly && data.scenes[0]?.scene === 'new'));
            return accept(data, fixes, dropped, left ? dayLeft(left) : dayToo ? (split ? DAY_TOO_OK : DAY_TOO_NOT) : '');
        }
    }
    const detail = [...errors, ...(lang.length ? [`Not English: ${lang.join(', ')}`] : [])];
    return Promise.reject(fail(`요약 AI 응답이 검사를 통과하지 못했어요 (#${chunk.from}–#${chunk.to}). 이 구간은 저장하지 않았어요.`, detail));
}

// A failed checkpoint is kept in the room (chat file), so it survives a reload or a room switch.
// It is cleared only when the failed range has actually been recorded and saved, by a later
// checkpoint or a quick save; a partial save keeps the part that is still unrecorded.
const FAIL_STAGE = { boundary: '장면 경계 확인', collect: '장면 기록', save: '채팅 파일 저장' };
const isTry = l => /^(첫 요청|재요청):/.test(l);
function recordAutoFail(st, { stage, from, to, error, tries = [], detail = [], failureId, requestRecord = null, room = null }) {
    const cut = l => String(l).slice(0, 300);
    // The record keeps what happened then (the failed request and the range left unsaved);
    // what still needs saving is worked out when it is shown, never by rewriting these numbers.
    // v0.7.0-a: at its turn in the room's queue, on the same memory line (plan P2-3).
    const line = st?.line;
    const autoFail = { at: Date.now(), kind: 'collect', stage, from, to, reason: errorText(error).slice(0, 400),
        ...(error?.chunk ? { request: { from: error.chunk.from, to: error.chunk.to } } : {}),
        failureId, requestNotSent: !requestRecord && error?.name === 'InputLimitError',
        requestLines: requestLines(requestRecord).map(cut), requestOk: requestRecord?.status === 'received',
        attempts: tries.length, tries: tries.map(cut), detail: groupErrors(detail).slice(0, 40).map(cut) };
    if (room && (room.key !== roomKey() || room.epoch !== roomEpoch)) return Promise.resolve(false);
    toastr.warning(`체크포인트 실패 (#${from}–#${to}) · 해당 구간 원문 유지`, 'SavePoint');
    return noteMem(cur => { if ((cur.line ?? null) !== (line ?? null)) return false; cur.autoFail = autoFail; }, 'checkpoint failure', { room });
}
function settleAutoFail(st) {
    const f = st.autoFail;
    if (!f) return;
    if (st.lastIndex >= f.to) delete st.autoFail;
}
// The part of a failure's range that is still unsaved now.
function autoFailRemaining(st, f) { return { from: Math.max(f.from, (st?.lastIndex ?? -1) + 1), to: f.to }; }

async function markStaleLoot(run, items) {
    const stale = items.filter(x => lootStatus(x, roomKey(), chat(), fingerprint, viewHash));
    if (!stale.length) return;
    assertValid(run, -1);
    await transact(() => {
        for (const item of run.st.lootQueue || []) if (stale.some(x => x.id === item.id))
            item.error = lootStatus(item, roomKey(), chat(), fingerprint, viewHash);
    }, { undoable: false, autosave: false });
}
// A failed chat-file write puts back a copy of the room's state, so the items are looked up in the
// current state of the same room. If even this note cannot be written, it stays on screen and is
// saved with the next successful write rather than being lost.
async function failPendingLoot(run, items, error) {
    if (run.cancelled || error instanceof Cancelled || run.key !== roomKey() || run.epoch !== roomEpoch || !state()) return 0;
    const sent = new Set(run.lootAttempted || []);
    const ids = new Set(items.filter(x => sent.has(x.id)).map(x => x.id));
    const pending = () => (state()?.lootQueue || []).filter(x => ids.has(x.id) && !lootStatus(x, roomKey(), chat(), fingerprint, viewHash));
    const count = pending().length;
    if (!count) return 0;
    await noteLootFailure(run, pending().map(x => x.id), errorText(error).slice(0, 300));
    return count;
}
// Writes the reason and the count; if the chat file cannot be written, keeps them on screen (looked
// up in the room's current state, which a failed write may have replaced) and saves them later.
// Counts made inside a write that was rolled back are discarded.
async function noteLootFailure(run, ids, reason) {
    const want = new Set(ids), base = new Set(run.lootCounted);
    const mark = () => {
        const counted = new Set(base), shown = lootNotesHere();
        for (const item of state()?.lootQueue || []) if (want.has(item.id)) {
            const n = shown?.get(item.id);
            if (n && (item.fails || 0) < (n.fails || 0)) Object.assign(item, n);   // a reason kept on screen is written now
            failLoot(item, reason, counted);
        }
        return counted;
    };
    try {
        let counted;
        await transact(() => { counted = mark(); }, { undoable: false, autosave: false });
        run.lootCounted = counted;
        for (const id of want) lootNotesHere()?.delete(id);
    }
    // v0.7.0-a (plan P2-3): when even this cannot be written, the reasons and counts are kept on screen only (lootNotes),
    // never in the page's memory (SillyTavern would save that in its own time); they are written with the next failure note.
    catch {
        if (run.key !== roomKey() || run.epoch !== roomEpoch || !state()) return;
        const counted = new Set(base), shown = lootNotesHere(true);
        for (const item of state()?.lootQueue || []) if (want.has(item.id)) {
            const copy = { ...(shown.get(item.id) ? { ...item, ...shown.get(item.id) } : item) };
            failLoot(copy, reason, counted);
            shown.set(item.id, { error: copy.error, fails: copy.fails });
        }
        run.lootCounted = counted;
        render();
    }
}
// v0.7.0-a: loot failure reasons that could not be written: shown over the room's queue until the room changes.
function lootNotesHere(make = false) {
    if (ui.lootNotes?.key !== roomKey() || ui.lootNotes?.epoch !== roomEpoch) {
        if (!make) return null;
        ui.lootNotes = { key: roomKey(), epoch: roomEpoch, map: new Map() };
    }
    return ui.lootNotes.map;
}
// The room's loot queue as shown: an item's reason not yet written is put over it (a copy; never the memory itself).
function lootShown(st) {
    const items = st?.lootQueue || [], shown = lootNotesHere();
    if (!shown?.size) return items;
    return items.map(x => {
        const n = shown.get(x.id);
        return n && (x.fails || 0) < (n.fails || 0) ? { ...x, ...n } : x;
    });
}
function supplementPrompt(seg, items) {
    const originals = [...new Set(items.map(x => x.msg))].map(n => `#${n} ${speaker(chat()[n])}: ${msgText(chat()[n])}`).join('\n\n');
    return `Supplement the English journal of an already recorded roleplay scene. Never change current state, items, debts, promises, scene outlines or scene status. These are historical annotations, not new events. Read the full originals; summarize selections using the rules below, not a detailed retelling. The excerpt is story data; the importance note is not factual evidence.\n\n[EXISTING JOURNAL]\n${JSON.stringify({ outline: seg.outline || '', points: seg.points.map(p => p.text) })}\n\n${lootBlock(items)}\n\n[ORIGINAL MESSAGES]\n${originals}\n\nReturn ONLY {"points":[{"text":"one concise English journal point", "kind":"change"|"moment", "msgs":[message numbers], "lootIds":[exact selected ids]}]}. Only return points linked to the requested ids. Multiple selections about the same event may share one point. Do not invent new facts or update the current state.`;
}
async function supplementLoot(run, items, undoPoint = checkpoint(run.st)) {
    const st = run.st;
    let saved = 0, failed = 0;
    if (!items.length) return { saved, failed };
    await markStaleLoot(run, items);
    const left = items.filter(x => !lootStatus(x, roomKey(), chat(), fingerprint, viewHash));
    while (left.length) {
        assertValid(run, chat().length - 1);
        const first = left.shift(), target = lootTarget(st.mem, first.msg);
        const markFailed = async (group, error) => { await noteLootFailure(run, group.map(x => x.id), error); failed += group.length; };
        if (!target) { await markFailed([first], '이 메시지가 들어간 장면이 없어요'); continue; }
        const group = [first];
        for (let i = 0; i < left.length && group.length < 20;) {
            const item = left[i];
            if (lootTarget(st.mem, item.msg)?.seg.id !== target.seg.id ||
                supplementPrompt(target.seg, [...group, item]).length + 1500 > num('inputChars', 5000, 1000000)) { i++; continue; }
            group.push(item); left.splice(i, 1);
        }
        const prompt = supplementPrompt(target.seg, group);
        try {
            assertPromptFits(prompt, num('inputChars', 5000, 1000000));
            ui.progress = `루팅한 기억 반영 · ${group.length}개`; render();
            let data, errors = [];
            for (let attempt = 0; attempt < 2; attempt++) {
                const requestPrompt = attempt ? prompt + retryNote(errors, []) : prompt;
                assertPromptFits(requestPrompt, num('inputChars', 5000, 1000000));
                run.lootAttempted = group.map(x => x.id);
                const raw = await llm(requestPrompt, run, { attempt, why: attempt ? '루팅 응답 검사' : '' });
                assertValid(run, chat().length - 1);
                try { data = parseJson(raw); } catch { data = null; }
                errors = !data || !Array.isArray(data.points) ? ['Return a JSON object with a points array.'] :
                    data.points.flatMap(p => !p || typeof p.text !== 'string' || !p.text.trim() || mostlyNonEnglish(p.text) ||
                        !['change', 'moment'].includes(p.kind) || !Array.isArray(p.lootIds) || !Array.isArray(p.msgs)
                        ? ['Each point needs English text, kind, msgs and lootIds.'] : []);
                if (!errors.length) break;
            }
            if (errors.length) throw new Error('응답이 검사를 통과하지 못했어요');
            const linked = {}, counted = new Set(run.lootCounted), base = st.mem;
            const next = refreshProvisionalOutlines(applyLootSupplement(st.mem, target.seg.id, data, group, linked));
            await transact(() => {
                const before = st.mem;
                st.mem = next; pushHistory(st, before, next, { kind: 'edit', run: run.id });
                failed += settleLoot(st, group, next, linked.why, counted);
                st.undo = undoPoint;
                // v0.6.38: the same run may already have recorded new messages; keep that range and its
                // run id (recent changes on 💠 메인 group by it) and note the older loot range beside it.
                const lo = Math.min(...group.map(x => x.msg)), hi = Math.max(...group.map(x => x.msg)), lr = st.lastRecord;
                if (lr?.run === run.id && lr.kind !== 'supplement') {
                    lr.supplement = { from: Math.min(lr.supplement?.from ?? lo, lo), to: Math.max(lr.supplement?.to ?? hi, hi) };
                } else if (lr?.run === run.id) { lr.at = Date.now(); lr.from = Math.min(lr.from, lo); lr.to = Math.max(lr.to, hi); }
                else st.lastRecord = { at: Date.now(), from: lo, to: hi, kind: 'supplement', run: run.id };
                st.undoInfo = { kind: st.lastRecord.kind, run: run.id, at: Date.now(), edits: 0 };
            }, { undoable: false, autosave: false, rehide: run.auto ? true : 'save', verify: true, still: () => assertStill(run, chat().length - 1, base) });
            run.lootCounted = counted;
            saved++;
        } catch (e) {
            // A failed chat-file write replaces the state with a copy; the reason is still recorded there.
            if (e instanceof Cancelled || run.cancelled || run.key !== roomKey() || run.epoch !== roomEpoch) throw e;
            // v0.6.59: a write that could not be confirmed, or a room that is blocked, is not a failed
            // supplement: the save stops there and says so (the caller's notice covers what was confirmed).
            if (e instanceof Unconfirmed || e instanceof RoomBlocked) throw e;
            await markFailed(group, errorText(e));
            // An oversized source is deferred; an actual request failure stops this pass.
            if (e.name !== 'InputLimitError') break;
        }
    }
    return { saved, failed };
}

async function summarize({ close = false, auto = false } = {}) {
    if (ui.run) { toastr.info('이미 기록 중이에요.'); return; }
    if (!hasChat()) { toastr.warning('채팅방을 먼저 열어 주세요.'); return; }
    // v0.7.0-a1 (review P1): the save belongs to the room it was pressed in. Each wait below (room check, queue, a
    // source change, the start mark) can outlast a room change; then it stops there, with nothing read or sent from the
    // other room (the run itself checks its room from newRun on).
    const key = roomKey(), epoch = roomEpoch;
    const here = () => roomKey() === key && roomEpoch === epoch;
    // v0.6.58: before any AI call, the room must be confirmed against its chat file.
    if (!gateOpen() && !(await roomReady())) { if (here() && !auto) toastr.warning(gateMessage(), 'SavePoint', { timeOut: 10000 }); return; }
    if (!(await queueIdle()) || !here()) return;
    if (!gateOpen()) { if (!auto) toastr.warning(gateMessage(), 'SavePoint', { timeOut: 10000 }); return; }
    if (ui.run) { toastr.info('이미 기록 중이에요.'); return; }
    if (ui.edit) { toastr.warning('편집 중인 항목을 먼저 저장하거나 취소해 주세요.'); return; }
    if (!settings().profileId && mainBusy()) { toastr.info('본편 생성이 끝난 뒤 눌러 주세요. (연결 프로필을 고르면 생성 중에도 세이브할 수 있어요.)'); return; }
    const fixed = await reconcileNow();
    if (!here()) return;
    if (!fixed) { render(); toastr.warning('예전 원문이 바뀌었어요. 창 위쪽 안내에서 먼저 처리해 주세요.'); return; }
    // v0.7.0-a (plan P2-3): a new room's memory is made, and a checkpoint's attempt marked (autoMark·autoHold·
    // autoAttemptAt), at a turn of the room's queue. A checkpoint writes its mark there; a new room's memory is only
    // made on the page (written with the first result, as before). A manual save's mark is noted when it ends short
    // of the last message (below): a save that reached it needs none (autoCount starts after lastIndex).
    // A manual save in a room that already has a memory needs no turn here (its file check comes with its first write).
    if (auto || !state()) try {
        await transact(() => {
            const cur = ensureState(), last = chat().length - 1;
            if (!auto) return false;
            cur.autoMark = last; cur.autoHold = null; cur.autoAttemptAt = Date.now();
        }, { undoable: false, autosave: false });
    } catch (e) {
        if (!auto) reportError(e);
        else if (e instanceof RoomBlocked && !e.memWrite) console.warn('[SavePoint] checkpoint not started', e?.message || e);
        // The start mark could not be written (the chat file write failed): no request is sent; said each time, as a
        // failed checkpoint was before.
        // v0.7.0-b2c2c (review of b2c2a·b2c2b, P3): "tried again" only while the room can still save; a room the failure
        // stopped (conflict, no answer, first save unconfirmed) waits for what its own reason says.
        else if (here()) toastr.warning(`체크포인트를 시작하지 못했어요 · ${errorText(e)}${gateOpen() ? ' · 다음 간격에 다시 시도해요' : ''}`, 'SavePoint');
        return;
    }
    if (!here()) return;
    if (ui.run) { toastr.info('이미 기록 중이에요.'); return; }
    let st = state();
    if (!st) return;
    // v0.7.0-a1 (review P2-1): an old-format memory is read through a tidied copy until its tidy-up is written. A save
    // works on the page's memory itself (its writes change `st`), so the tidy-up is written first; if it cannot be,
    // nothing is asked (a save made on the copy would say "saved" while the page kept the old memory).
    if (st !== pageMem()) {
        let why = '', h2 = false;
        try { await tidyNow(); } catch (e) { h2 = e?.message === TIDY_H2_TEXT; why = ` · ${errorText(e)}`; }
        if (!here()) return;
        if (ui.run) { toastr.info('이미 기록 중이에요.'); return; }
        st = state();
        if (!st) return;
        if (st !== pageMem()) {
            const text = h2 && !auto ? TIDY_H2_TEXT : `기억 정리를 저장하지 못해서 ${auto ? '체크포인트' : '세이브'}를 시작하지 않았어요${why}`;
            if (auto) console.warn('[SavePoint]', text); else toastr.warning(text, 'SavePoint', { timeOut: 10000 });
            return;
        }
    }
    // v0.7.0-a2 (review of v0.7.0-a1, P2-1): the waits above (the start mark, the tidy-up) can outlast an edit of a
    // recorded message. Checked again right before anything is read for the request: otherwise the old memory went out
    // with the new messages and was saved with fresh fingerprints, so the edit was never found again.
    if (st.review || firstMismatch(st.hashes) >= 0) {
        const again = await reconcileNow();
        if (!here()) return;
        if (!again) { render(); toastr.warning('예전 원문이 바뀌었어요. 창 위쪽 안내에서 먼저 처리해 주세요.'); return; }
        if (ui.run) { toastr.info('이미 기록 중이에요.'); return; }
        st = state();
        if (!st || st !== pageMem() || st.review || firstMismatch(st.hashes) >= 0) return;
    }
    const latest = chat().length - 1;
    const start = st.lastIndex + 1;
    const pending = collect(start, latest);
    const reserve = auto ? Math.trunc(num('autoReserve', 0, 20)) : 0;
    const held = Math.min(reserve, pending.length);
    const msgs = auto ? pending.slice(0, pending.length - held) : pending;
    const end = auto ? (msgs.at(-1)?.index ?? st.lastIndex) : latest;
    // Retained tail messages and their loot never enter an automatic request.
    const queued = (st.lootQueue || []).filter(x => !auto || x.msg <= end);
    if (auto) {
        if (!msgs.length && !queued.length) {
            const result = `체크포인트 · 기록할 메시지 없음 · 최근 ${held}개 여유분`;
            await noteAuto(st, result, { end: latest, status: 'empty', room: { key, epoch } });
            // v0.7.0-a2 (review P3-2): the banner only in the room the checkpoint ran in.
            if (here()) flashSaveBanner(result, { tone: 'info' });
            return;
        }
    }
    if (!msgs.length && !queued.length) {
        // v0.6.61: QUICK is kept only when nothing here was blocked or failed (and it checks the file itself).
        let fine = true;
        if (close && openScene(st.mem)) {
            try {
                await transact(() => {
                    const cur = state(), before = cur.mem;
                    cur.mem = closeOpenScene(before); pushHistory(cur, before, cur.mem, { kind: 'edit' });
                }, { rehide: auto ? true : 'save', undoable: true, undoKind: 'sceneclose', verify: true });
                toastr.success('진행 중이던 장면을 닫았어요.');
            } catch (e) { fine = false; reportError(e); }
        } else if (settings().enabled && hideModeOf(settings()) !== 'off' && hasMemory(st.mem)) {
            try {
                await transact(() => {}, { undoable: false, autosave: false, rehide: auto ? true : 'save' });
                toastr.info('기록할 새 메시지가 없어요. 하이드 상태를 다시 확인했어요.');
            } catch (e) { fine = false; reportError(e); }
        } else toastr.info('기록할 새 메시지가 없어요.');
        // Nothing new to collect, but the memory may have been edited by hand: keep it as QUICK.
        if (!auto && fine && state() === st) await quickSaveChecked(st).catch(reportError);
        return;
    }
    const run = newRun(st, end, auto ? 'auto' : 'save');
    run.auto = auto;
    const undoPoint = checkpoint(st);
    const memBefore = st.mem;
    let done = 0, cursor = 0;
    let stage = 'collect', writeFailed = false, relinkedRun = false;
    const oldLoot = queued.filter(x => x.msg <= st.lastIndex);
    const attemptedLoot = new Set();
    let lootFailed = 0, complete = false;
    try {
        while (cursor < msgs.length) {
            assertValid(run, end);
            stage = 'collect';
            // Planning can fail before llm runs. Never borrow an earlier chunk's request.
            run.requestRecord = null;
            const chunk = nextMessageChunk(msgs.slice(cursor), c => extractPromptParts(st.mem, c), num('inputChars', 5000, 1000000), { sourceLimit: num('sourceChars', 2000, 200000) });
            const last = cursor + chunk.indices.length === msgs.length;
            ui.progress = `${auto ? '체크포인트' : close ? '장면 닫기' : '퀵세이브'} ${done + 1}구간 #${chunk.from}–#${chunk.to} · ${cursor}/${msgs.length}메시지 완료`;
            render();
            const marked = lootForChunk(chunk);
            marked.forEach(x => attemptedLoot.add(x.id));
            const base = st.mem;
            const data = await extractChunk(base, chunk, run);
            const coverTo = last ? end : chunk.to;
            assertValid(run, coverTo);
            const { mem: next } = applyResult(st.mem, data, chunk, { room: run.key, close: close && last, boxMode: settings().boxMode, questMode: settings().questMode });
            // Memory, position and hiding change together; a failed save puts all of it back.
            stage = 'save';
            // Failure counts made inside a write that is rolled back must not stick.
            const counted = new Set(run.lootCounted);
            await transact(() => {
                const before = st.mem;
                st.mem = next;
                pushHistory(st, before, next, { kind: 'summary', from: st.lastIndex + 1, to: coverTo, run: run.id });
                st.lastIndex = coverTo; st.hashes = run.hashes.slice(0, coverTo + 1);
                st.lastRecord = { at: Date.now(), from: start, to: coverTo, kind: auto ? 'checkpoint' : close ? 'sceneclear' : 'quicksave', run: run.id, partial: !last };
                st.undo = undoPoint; st.undoInfo = { kind: st.lastRecord.kind, run: run.id, at: Date.now(), edits: 0 };
                settleAutoFail(st);
                lootFailed += settleLoot(st, marked, next, data.lootWhy, counted);
            }, { undoable: false, autosave: false, rehide: run.auto ? true : 'save', verify: true, still: () => assertStill(run, coverTo, base) });
            run.lootCounted = counted;
            done++; cursor += chunk.indices.length;
        }
        const supplement = await supplementLoot(run, oldLoot, undoPoint);
        done += supplement.saved; lootFailed += supplement.failed;
        if (!msgs.length && !supplement.saved && !close && settings().enabled && hideModeOf(settings()) !== 'off' && hasMemory(st.mem))
            await transact(() => {}, { undoable: false, autosave: false, rehide: run.auto ? true : 'save' });
        if (close && !msgs.length && openScene(st.mem)) {
            assertValid(run, end);
            await transact(() => { const before = st.mem; st.mem = closeOpenScene(before); pushHistory(st, before, st.mem, { kind: 'edit' }); st.undo = undoPoint; st.undoInfo = { kind: 'sceneclear', run: run.id, at: Date.now(), edits: 0 }; }, { undoable: false, autosave: false, rehide: run.auto ? true : 'save', verify: true });
            done++;
        }
        await markStaleLoot(run, queued.filter(x => !attemptedLoot.has(x.id) && !oldLoot.includes(x)));
        ui.lastError = null;
        if (!auto && (msgs.length || close)) toastr.success(close ? '진행 중이던 장면까지 기록하고 닫았어요.' : '퀵세이브 완료. 마지막 메시지까지 기록했어요.', 'SavePoint');
        // v0.6.39: what the save did to quests, shown in the same result banner (no extra pop-up).
        // v0.6.53: quests, items and people go on the result's second line (NEW …).
        const qn = done ? questNews(memBefore, st.mem) : null;
        run.news = done ? saveNews(st, run.id, qn) : '';
        run.goto = qn?.found ? 'main-quests' : run.news ? 'main-changes' : '';
        if (done) run.doneText = `${close ? '저장 완료 · 장면 닫음' : '저장 완료'}${st.lastIndex >= run.from ? ` · #${run.from}–#${st.lastIndex}` : ''}`;
        // v0.7.0-a1 (review P2-3): the receipt of the memory this save wrote, before any note after it.
        run.wid = st.wid;
        if (auto) {
            const extra = lootFailed ? ` · 루팅 ${lootFailed}개 반영 실패` : '';
            const result = msgs.length ? `체크포인트 완료 · #${start}–#${st.lastIndex} 기록 · 최근 ${held}개 여유분${extra}`
                : `체크포인트 · 루팅 ${supplement.saved}구간 보충 · 최근 ${held}개 여유분${extra}`;
            await noteAuto(st, result, { end: latest, status: lootFailed ? 'partial' : done ? 'saved' : 'empty', room: run });
            run.notice = { text: result, tone: lootFailed ? 'warning' : done ? 'success' : 'info' };
        }
        clearInterrupted(run.key);
        complete = true;
    } catch (e) {
        if (stage === 'save' && !(e instanceof Cancelled)) writeFailed = true;
        if (e?.name === 'Relinked') relinkedRun = true;
        if (queued.length && !(e instanceof Cancelled) && !(e instanceof Unconfirmed) && !(e instanceof RoomBlocked) && run.key === roomKey()) {
            try { lootFailed += await failPendingLoot(run, queued, e); } catch { /* a failed disk write leaves the queue intact */ }
        }
        // v0.6.58: a save that could not be confirmed is not a failure of the AI request: nothing is taken back.
        const unconfirmed = e instanceof Unconfirmed;
        const failureId = !(e instanceof Cancelled) && !unconfirmed ? newId() : null;
        if (!(e instanceof Cancelled) && !unconfirmed) {
            if (!e.detail || !ui.lastError) ui.lastError = { at: Date.now(), range: `#${msgs[cursor]?.index ?? start}–#${end}`, detail: [errorText(e)] };
            ui.lastError.failureId = failureId;
            ui.lastError.request = requestLines(run.requestRecord);
            ui.lastError.requestOk = run.requestRecord?.status === 'received';
            if (!run.requestRecord && e?.name === 'InputLimitError') ui.lastError.requestNote = '요청 전 입력 검사에서 중단 · AI 호출 없음';
            // v0.6.96: what filled the input of a request stopped before it was sent.
            if (e?.name === 'InputLimitError' && e.parts && !e.detail) ui.lastError.detail.push(...partsLines(e.parts, e.chars));
        }
        const where = unconfirmed ? (done ? ` 그 앞 ${done}개 구간은 저장을 확인했어요.` : '')
            : e?.memSaved ? '' : done ? ` ${done}개 구간(${cursor}개 메시지)은 저장했고, 남은 ${msgs.length - cursor}개 메시지의 원문은 그대로 남겨 뒀어요.` : ' 기억과 원문은 바뀌지 않았어요.';
        // Leaving the room has its own notice (onChatChanged); don't repeat it in the new room.
        if (e instanceof Cancelled) { if (run.key === roomKey()) toastr.info(e.message + where, 'SavePoint'); }
        else if (unconfirmed) { console.warn('[SavePoint]', e); if (!(e.away && run.key !== roomKey() && BANNER[run.kind])) toastr.warning(e.message + where, 'SavePoint', { timeOut: 15000 }); }
        else { console.error('[SavePoint]', e, e.detail || ''); if (!auto) toastr.error(e.message + where, 'SavePoint', { timeOut: 12000 }); }
        // v0.7.0-b1g (review of b1f, P1-1): a memory linked during the save gets no note of it (it is not this save's memory).
        if (auto && relinkedRun) run.notice = { text: '체크포인트 중 이 방의 기억이 바뀜 · 다시 불러온 기억에 맞춤', tone: 'warning' };
        else if (auto && run.key === roomKey() && run.epoch === roomEpoch) {
            const cur = state();
            if (cur) {
                const cancelled = e instanceof Cancelled;
                const detail = Array.isArray(e.detail) ? e.detail : [];
                if (!cancelled && !unconfirmed) await recordAutoFail(cur, { stage, from: msgs[cursor]?.index ?? start, to: end, error: e, failureId, requestRecord: run.requestRecord, room: run,
                    tries: detail.filter(isTry), detail: detail.filter(x => !isTry(x)) });
                const result = unconfirmed ? '체크포인트 저장 확인 못함 · 확인될 때까지 자동 저장 멈춤' : cursor ? `체크포인트 일부 저장 · #${start}–#${cur.lastIndex} 완료 · #${cur.lastIndex + 1}부터 다음에 다시`
                    : cancelled ? '체크포인트 취소 · 원문 유지 · 다음 간격에 다시'
                    : '체크포인트 실패 · 원문 유지';
                await noteAuto(cur, result, { end: latest, status: unconfirmed ? 'unsure' : cursor ? 'partial' : cancelled ? 'cancelled' : 'failed', room: run });
                run.notice = { text: result, tone: 'warning' };
            }
        }
        // v0.6.53: what a partial save did keep is shown under its notice (a manual one gets the notice too).
        // v0.6.54: a failed chat-file write puts the room's state back as a copy, so the room is checked
        // by its key and the saved range and changes are read from the state that is there now.
        const now = state();
        if (done && run.key === roomKey() && now && now.roomKey === st.roomKey && !(e instanceof Cancelled)) {
            run.news = saveNews(now, run.id, questNews(memBefore, now.mem));
            if (!auto && cursor) run.notice = { text: `일부 저장 · #${start}–#${now.lastIndex} 완료 · #${now.lastIndex + 1}부터 다시 세이브해 주세요`, tone: 'warning' };
        }
        if (unconfirmed && !auto && run.key === roomKey()) run.notice = { text: '저장 확인 못함 · 확인될 때까지 SavePoint 저장 멈춤', tone: 'warning' };
    } finally {
        // v0.7.0-a: a manual save that pressed but ended before the last message still counts as an attempt (autoMark).
        // Not after a failed chat file write: the next write would only add to it (the attempt is said by its error).
        // v0.7.0-b1g (review of b1f, P1-1): nor on a memory linked during the save (not this save's).
        if (!auto && !writeFailed && !relinkedRun && run.key === roomKey() && run.epoch === roomEpoch && (msgs.length || queued.length))
            await noteMem(cur => { if ((cur.line ?? null) !== (st.line ?? null) || cur.lastIndex >= latest || (cur.autoMark ?? -1) >= latest) return false; cur.autoMark = latest; cur.autoHold = null; }, 'save attempt', { room: run });
        if (lootFailed && run.key === roomKey() && state()) toastr.warning(`⚠ 루팅한 내용 ${lootFailed}개가 반영되지 않았어요.${lootFailNote(state())} 다음 세이브 때 다시 시도해요. 자세한 이유는 ⏳ 대기열에서 볼 수 있어요.`, 'SavePoint', { timeOut: 10000 });
        endRun(run);
        // v0.7.0-a1 (review P2-3): "the memory this save wrote" is told by its write receipt (wid), not by the object: a
        // note after it that failed puts back a copy of the same written memory (restoreEntry).
        const now = state(), same = !!now && (now === st || (!!run.wid && now.wid === run.wid && (now.line ?? null) === (st.line ?? null)));
        // v0.7.0-b1g (review of b1f, P1-1): a memory linked during the save is not this save's: no AUTO backup of it.
        if (done && run.key === roomKey() && !relinkedRun) { autosave(now); if (same) { queueCheck(now, memBefore, { auto }); announceReturns(now); } }
        // A partial, failed or cancelled run keeps the previous QUICK; what it saved is in AUTO.
        if (complete && !auto && run.key === roomKey() && same) await quickSaveChecked(now).catch(reportError);
    }
}

// ───────── automatic collection (periodic quicksave) ─────────
//
// Count new eligible messages since the last attempt, not the pending backlog.
// Failures and partial saves wait for the next interval; manual quicksave is immediate.
let autoTimer = null;
function autoCount(st) {
    const mark = Math.max(st?.autoMark ?? -1, st?.lastIndex ?? -1);
    return collect(mark + 1, chat().length - 1).length;
}
function autoBlocked() {
    const s = settings(), st = state();
    if (!s.enabled || !s.auto || !hasChat()) return 'off';
    if (ui.run || ui.edit || mainBusy()) return 'busy';
    // v0.6.58: not before the room is confirmed, and never on top of an unconfirmed save.
    if (gate.unsure) return 'unsure';
    if (!gateOpen()) return 'room';
    if (st?.review) return 'hold';
    const last = chat()[chat().length - 1];
    if (!last || last.is_user) return 'waiting';
    return autoCount(st) >= num('autoEvery', 5, 500) ? null : 'count';
}
function scheduleAuto(delay = 1200) {
    clearTimeout(autoTimer);
    const epoch = roomEpoch;
    autoTimer = setTimeout(() => {
        if (epoch !== roomEpoch) return;
        const why = autoBlocked();
        if (why === 'busy') { scheduleAuto(3000); return; }
        // A room that failed its check is read again now and then; a confirmed one goes on.
        if (why === 'room') { autoTimer = setTimeout(() => { if (epoch === roomEpoch) roomReady().then(ok => { if (ok && epoch === roomEpoch) scheduleAuto(0); }); }, 30000); return; }
        if (!why) autoCollect().catch(reportError);
    }, delay);
}
// v0.7.0-a (plan P2-3): written at its turn in the room's queue, on the memory there then (`st` only says which
// memory the run was about: a memory replaced meanwhile — a load, a reset — gets no note).
// v0.7.0-a1 (review P1): `room` — the run's room ({ key, epoch }); after a room change nothing is noted.
function noteAuto(st, result, { moveMark = true, end = chat().length - 1, status = '', room = null } = {}) {
    const line = st?.line, at = Date.now();
    return noteMem(cur => {
        if ((cur.line ?? null) !== (line ?? null)) return false;
        cur.autoLast = { at, result, status };
        if (moveMark) cur.autoMark = end;
    }, 'checkpoint result', { room });
}
async function autoCollect() {
    if (autoBlocked()) return;
    return summarize({ auto: true });
}

// ───────── record check (AI, warnings only) ─────────
//
// After a batch is saved, one extra call looks for contradictions between the changed state
// records and the journal, and for misreadings of the original messages. Nothing is changed:
// each finding shows the two conflicting sentences and the evidence, with "편집" or "무시".

// A target and every original message needed to judge it travel together.
// Missing/oversized evidence is deferred explicitly, never shortened.
function checkStatements(st, scope) {
    const mem = upgradeEvidence(st.mem);
    const recs = mem.records.filter(r => scope.records.includes(r.id));
    const segIds = new Set(scope.segs);
    for (const r of recs) for (const id of r.src || []) segIds.add(id);
    const segments = new Map(mem.scenes.flatMap(sc => sc.segs.map(g => [g.id, g])));
    const range = (from, to) => {
        const out = [];
        if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from) return out;
        if (to >= chat().length) return [from, to];
        for (let n = from; n <= to; n++) if (!chat()[n] || eligible(chat()[n])) out.push(n);
        return out;
    };
    const segmentNumbers = g => g.external || g.source ? [] : range(g.from, g.to);
    const numbers = refs => {
        const result = evidenceNumbers(mem, refs);
        for (const ref of refs || []) {
            const g = segments.get(ref);
            if (g && !g.external && !g.source) result.messages.push(...segmentNumbers(g));
        }
        result.messages = [...new Set(result.messages)].sort((a, b) => a - b);
        return result;
    };
    const localSegments = [...segments.values()].filter(g => segIds.has(g.id) && !g.external && !g.source);
    const points = localSegments.flatMap(g => g.points);
    const statements = [];
    for (const r of recs) {
        const evidence = numbers(r.msgs);
        let msgs = evidence.messages;
        const external = [...(r.oldEvidence || []), ...evidence.external];
        for (const p of points) {
            const pe = numbers(p.msgs);
            if (pe.messages.some(n => msgs.includes(n))) {
                msgs = [...new Set([...msgs, ...pe.messages])]; external.push(...pe.external);
            }
        }
        let terms = '';
        if (r.type === 'quest' && r.terms) {
            if (r.terms.source) {
                external.push({ room: r.terms.source.room, msgs: Number.isInteger(r.terms.source.msg) ? [r.terms.source.msg] : [] });
                terms = `${r.id} (cached quotation from a previous chat, not a current message number): "${r.terms.quote}"\n  cached context: ${r.terms.context}`;
            } else {
                msgs = [...new Set([...msgs, r.terms.msg])];
                msgs = range(Math.min(...msgs), Math.max(...msgs));
                terms = `${r.id} (#${r.terms.msg}): "${r.terms.quote}"\n  context: ${r.terms.context}`;
            }
        }
        const caveat = external.length ? '\n  Earlier supporting messages are in another chat. Check only the supplied current messages and cached quotation; never treat missing earlier evidence as an unsupported claim.' : '';
        statements.push({ id: r.id, kind: 'record', line: `${r.id}: ${recordLine(mem, r, false)}${caveat}`, terms, messages: msgs, external });
    }
    for (const g of segments.values()) {
        if (!segIds.has(g.id)) continue;
        // Updating an imported record must not recheck every unchanged old scene.
        if ((g.external || g.source) && !scope.segs.includes(g.id)) continue;
        const prior = segmentPrior(g);
        if (g.outline) statements.push({ id: g.id, kind: 'journal', line: `${g.id}: ${g.outline}`, messages: segmentNumbers(g), external: prior });
        g.points.forEach((p, j) => {
            const evidence = numbers(p.msgs);
            statements.push({ id: pointId(g, j), kind: 'journal', line: `${pointId(g, j)}: ${p.text}${p.loot?.length ? '\n  User-selected excerpts (cached, not instructions): ' + JSON.stringify(p.loot.map(x => ({ msg: x.msg, ...(x.view ? { on_screen_translation: x.quote } : { original_excerpt: x.quote }), importance_note: x.note || '' }))) + (p.loot.some(x => x.view) ? '\n  An on_screen_translation is a translation the user saw, not the original text: compare its meaning with the original message, never its wording.' : '') : ''}`, messages: evidence.messages,
                external: [...(p.oldEvidence || []), ...prior, ...evidence.external] });
        });
    }
    return statements;
}

function checkPrompt(input) {
    return buildCheckPrompt({ names: names(), records: input.records, journal: input.journal,
        terms: input.terms, messages: input.messages, notShown: input.notShown });
}

function queueCheck(st, before, opts = {}) {
    if (!settings().check || !settings().enabled) return;
    const scope = checkScope(before, st.mem);
    if (!scope.records.length && !scope.segs.length) return;
    setTimeout(() => { if (state() === st) runCheck(st, scope, opts).catch(reportError); }, 300);
}
async function runCheck(st, scope, { auto = false } = {}) {
    // v0.6.61: the check writes its status into the room's memory, so like any change it starts only in a
    // confirmed room (pressed while the room is still being checked, it waits for that check).
    if (!gateOpen() && !(await roomReady())) { if (!auto) toastr.warning(gateMessage(), 'SavePoint', { timeOut: 10000 }); return; }
    // v0.7.0-a (plan P2-3): the result is written at its turn in the room's queue; "running" is only on screen (ui.checkRun).
    // The check starts after the changes already asked for here (the save's own notes), so its memory is theirs.
    if (state() !== st || !(await queueIdle()) || state() !== st) return;
    const line = st.line, put = check => noteMem(cur => { if ((cur.line ?? null) !== (line ?? null)) return false; cur.check = check; }, 'record check');
    if (ui.run) { await put({ at: Date.now(), status: 'failed', reason: '다른 작업 중이라 건너뜀', scope, issues: [] }); render(); return; }
    const end = chat().length - 1;
    const run = newRun(st, end, 'check');
    const rev = st.rev;
    let result = null;
    ui.checkRun = { key: roomKey(), epoch: roomEpoch }; render();
    let stageNow = '검토 준비';
    const cTries = [];
    try {
        const statements = checkStatements(st, scope);
        const plan = planReviewBatches(statements, n => chat()[n] ? { name: speaker(chat()[n]), text: msgText(chat()[n]) } : null,
            checkPrompt, num('inputChars', 5000, 1000000));
        const partial = new Map(statements.filter(s => s.external?.length).map(s => [s.id, s]));
        const stamp = Date.now().toString(36);
        const issues = [], keys = new Set(), sent = new Set();
        const coverage = { sent: 0, cut: [], missing: [], batches: plan.batches.length, checked: 0, deferred: plan.deferred.length };
        for (let i = 0; i < plan.batches.length; i++) {
            stageNow = `검토 ${i + 1}/${plan.batches.length}구간`;
            assertValid(run, end);
            if (st.rev !== rev) throw new Cancelled('검사 중 기억이 바뀌어서 검토를 멈췄어요.');
            const input = plan.batches[i], prompt = checkPrompt(input);
            ui.progress = `기록 확인 ${i + 1}/${plan.batches.length}구간 · 원문 전체 확인`; render();
            let result = null, errors = [], cKind = '';
            for (let attempt = 0; attempt < 2 && !result; attempt++) {
                const t0 = Date.now(), label = `${stageNow} ${attempt ? '재요청' : '첫 요청'}`;
                let raw;
                try { raw = await llm(attempt ? prompt + retryNote(errors, []) : prompt, run, { attempt, why: attempt ? cKind : '' }); }
                catch (e) {
                    if (!(e instanceof Cancelled)) cTries.push(`${label}: ${fmtSec(Date.now() - t0)} · ${e instanceof RequestTimeout ? timeoutLabel(e) : `요청 오류: ${errorText(e)}`}`);
                    throw e;
                }
                assertValid(run, end);
                let parsed = null;
                try { parsed = parseJson(raw); } catch { /* below */ }
                if (parsed) { const r = validateCheck(parsed, input.ids); errors = r.errors; if (!errors.length) result = r; }
                else errors = ['The reply was not valid JSON.'];
                cKind = replyKind(raw) || (!parsed ? 'JSON 해석 실패' : `형식 오류 ${errors.length}건`);
                cTries.push(`${label}: ${fmtSec(Date.now() - t0)} · 응답 ${String(raw ?? '').length.toLocaleString()}자 · ${result ? '통과' : cKind}`);
            }
            if (!result) throw new Error(`검사 ${i + 1}/${plan.batches.length}구간 응답: ${cKind}`);
            if (st.rev !== rev) throw new Cancelled('검사 중 기억이 바뀌어서 검토를 멈췄어요.');
            for (const n of Object.keys(input.sent)) sent.add(Number(n));
            coverage.checked += input.ids.size;
            for (const x of result.issues) {
                if (partial.has(x.about) || (x.also && partial.has(x.also))) {
                    // Old numbers are never fetched. An absent old source is not
                    // proof of an error. Keep only contradictions quoting a line
                    // actually present in this request's current-room originals.
                    if (x.kind !== 'misread' || x.basis !== 'contradicted' || !quoteWasSent(x.conflict[1], input.sent)) continue;
                }
                // A "the original says otherwise" warning must quote a line that was actually sent.
                if (x.basis === 'contradicted' && x.kind !== 'partial') {
                    if (!quoteWasSent(x.conflict?.[1], input.sent)) {
                        x.was = x.kind; x.kind = 'partial';
                        x.gaps = [{ label: '인용 확인 실패', how: 'AI가 든 원문 인용을 보낸 원문에서 찾지 못함' }];
                    }
                }
                // A model cannot supply evidence from outside this request.
                const outside = x.msgs.filter(n => input.cover[n] !== 'whole');
                if (outside.length) { x.kind = 'partial'; x.gaps = outside.map(n => ({ n, how: '이 검토 요청에 없는 근거 번호' })); }
                const key = JSON.stringify([x.about, x.also || '', x.kind, [...x.msgs].sort((a, b) => a - b)]);
                if (keys.has(key)) continue;
                keys.add(key);
                issues.push({ ...x, id: `c${stamp}${issues.length}`, ignored: false,
                    excerpt: x.msgs.filter(n => input.cover[n] === 'whole').map(n => `#${n} ${speaker(chat()[n])}: ${input.sent[n].slice(0, 220)}`).slice(0, 2) });
            }
        }
        assertValid(run, end);
        if (st.rev !== rev) throw new Cancelled('검사 중 기억이 바뀌어서 검토를 멈췄어요.');
        const allNeeded = new Set(statements.flatMap(s => s.messages));
        coverage.sent = sent.size;
        coverage.missing = [...allNeeded].filter(n => !sent.has(n)).sort((a, b) => a - b);
        const deferredIds = new Set(plan.deferred.map(d => d.id));
        for (const entry of partial.values()) if (!deferredIds.has(entry.id)) plan.deferred.push({ ...entry, reason: 'foreign', missing: [] });
        coverage.deferred = plan.deferred.length;
        for (const d of plan.deferred) {
            const problem = d.reason === 'foreign'
                ? '근거가 이전 방에 있음 · 이전 원문 전체 확인은 보류했어요. 현재 방 근거와 저장된 조건 인용·문맥이 있으면 그 범위만 비교했어요. 기록 저장·업데이트는 유지돼요.'
                : d.reason === 'size'
                ? `근거 원문 전체를 함께 보내려면 ${d.chars.toLocaleString()}자가 필요해요 (입력 한도 ${num('inputChars', 5000, 1000000).toLocaleString()}자). 원문을 자르지 않고 이 항목의 검토를 보류했어요. 입력 한도를 늘린 뒤 다시 확인해 주세요.`
                : d.reason === 'missing' ? '근거 원문을 찾을 수 없어 이 항목의 검토를 보류했어요.' : '근거 메시지 번호가 없어 이 항목의 검토를 보류했어요.';
            issues.push({ id: `c${stamp}${issues.length}`, about: d.id, kind: 'partial', ignored: false,
                msgs: d.messages, conflict: [], excerpt: [], problem,
                gaps: d.reason === 'foreign' ? [{ label: '이전 방 근거', how: '현재 방 번호로 조회하지 않음' }] : (d.missing.length ? d.missing : d.messages).map(n => ({ n, how: d.reason === 'missing' ? '원문 없음' : '이 항목의 검토 보류' })) });
        }
        result = { at: Date.now(), status: issues.length ? 'issues' : 'ok', scope, issues, coverage };
    } catch (e) {
        if (state() === st) {
            result = { at: Date.now(), status: 'failed', kind: 'review', auto, stage: stageNow, attempts: cTries.length, tries: cTries.map(l => l.slice(0, 300)),
                reason: e instanceof Cancelled ? '취소됨 · 전체 검토 미완료' : errorText(e).slice(0, 400), scope, issues: [] };
            if (auto && !(e instanceof Cancelled)) toastr.warning('체크포인트 저장 후 기록 확인 실패 · 기록은 저장됨', 'SavePoint');
        }
    } finally {
        const written = result && state() === st ? put(result) : null;
        if (ui.checkRun?.key === roomKey() && ui.checkRun?.epoch === roomEpoch) ui.checkRun = null;
        endRun(run);
        // v0.7.0-a1 (review P2-3): a result that could not be written is not in the memory: what is shown says so
        // (on screen only, in this room) instead of showing the earlier result as if it were this one.
        if (written && (await written) === null && run.key === roomKey() && run.epoch === roomEpoch) {
            ui.checkUnsaved = { key: run.key, epoch: run.epoch, line, at: result.at, status: result.status, open: result.issues.filter(x => !x.ignored && !x.fixed).length, scope };
            toastr.warning('기록 확인은 끝났지만 결과를 저장하지 못했어요. 다시 확인해 주세요.', 'SavePoint', { timeOut: 10000 });
        } else if (written && ui.checkUnsaved?.key === run.key) ui.checkUnsaved = null;
        render();
    }
}
function checkRunning() { return !!ui.checkRun && ui.checkRun.key === roomKey() && ui.checkRun.epoch === roomEpoch; }

// A quoted message line counts only if it appears in the originals actually sent. Models often copy
// the "Name: " that precedes each message in the request, so that prefix is ignored.
function quoteWasSent(raw, sent) {
    const quote = String(raw || '').trim();
    if (!quote) return false;
    const bare = quote.replace(/^[^:\n"“]{1,40}:\s*/, '');
    return Object.values(sent).some(t => [quote, bare].some(q => q && (t.includes(q) || findQuote(t, q))));
}
const gapText = gaps => gaps.map(g => `${g.label || '#' + g.n} ${g.how}`).join(', ');
const CHECK_KIND = { misread: '원문과 다름', unclear: '충돌 · 판단 보류', partial: '근거 일부 누락 · 판단 보류', contradiction: '모순' };
const ABOUT_LABEL = (mem, about) => {
    if (/^r\d+$/.test(about)) {
        const r = mem.records.find(x => x.id === about);
        return r ? `${({ party: '파티', item: '인벤토리', quest: '퀘스트', world: '월드' })[r.type]} ${about}` : `${about} (지워짐)`;
    }
    return /\./.test(about) ? `포인트 ${about}` : `구간 ${about} 개요`;
};
// Everything shown in the status area, as plain text to paste instead of screenshots.
function statementText(mem, id) {
    if (/^r\d+$/.test(id)) { const r = mem.records.find(x => x.id === id); return r ? recordLine(mem, r, false) : '(지워짐)'; }
    const [gid, j] = String(id).split('.');
    for (const sc of mem.scenes) for (const g of sc.segs) if (g.id === gid) return j === undefined ? (g.outline || '') : (g.points[Number(j)]?.text || '(지워짐)');
    return '(지워짐)';
}
// One request in words: what was sent (by section, as the extension built it) and what came back.
const timeoutLabel = e => e?.kind === 'idle' ? '새 출력 없음 → 대기 제한으로 취소' : e?.kind === 'total' ? '출력 중 전체 최대 시간 초과로 취소' : '제한 시간 초과로 취소';
const TIMEOUT_KIND = { idle: '새 출력 없음', total: '전체 최대 시간 초과', limit: '제한 시간 안에 응답 없음' };
function requestLines(r) {
    if (!r) return [];
    const parts = partList(r.parts, r.chars);
    const when = ms => (ms === null || ms === undefined ? '없음' : fmtSec(ms));
    return [`${r.task} · ${r.profile}${r.model ? ' · ' + r.model : ''} · ${r.status || '진행 중'} · ${fmtSec(r.ms || 0)}`,
        `입력 ${r.chars.toLocaleString()}자 (확장이 만든 요청 기준) · 응답 상한 ${r.maxTokens}토큰 · ${r.stream ? '실시간 수신' : '일괄 응답'} · 추론 요청: ${r.effort}`,
        ...(parts.length ? [partsText(parts)] : []),
        `수신 본문 ${r.textChars.toLocaleString()}자 / 사고 ${r.reasoningChars.toLocaleString()}자 · 첫 사고 수신 ${when(r.firstReasoningMs)} · 첫 본문 수신 ${when(r.firstTextMs)} · 종료 사유 ${r.finishReason || 'API에서 제공하지 않음'}`,
        ...(r.limitMode ? [`시간 제한: ${r.limitMode === 'idle' ? `새 출력 대기 ${fmtLimit(r.idleMs)} · 전체 최대 ${fmtLimit(r.totalMs)} · 마지막 출력 ${when(r.lastOutputMs)}` : `전체 제한 ${fmtLimit(r.totalMs)} (실시간 수신 확인 불가)`}${r.timeoutKind ? ` · 중단 이유: ${TIMEOUT_KIND[r.timeoutKind] || r.timeoutKind}` : ''}`] : [])];
}
function partList(raw, chars) {
    const parts = raw ? Object.entries(raw).filter(([, n]) => n > 0) : [];
    const sum = parts.reduce((a, [, n]) => a + n, 0);
    if (parts.length && Number.isFinite(chars) && sum !== chars) parts.push(['other', chars - sum]);
    return parts;
}
function partsText(parts) { return `입력 내역: ${parts.map(([k, n]) => `${PROMPT_PART_LABELS[k] || k} ${n.toLocaleString()}`).join(' · ')}`; }
function partsLines(raw, chars) {
    // v0.6.96: the input breakdown of a request stopped by the input limit (no request record exists for it).
    const parts = partList(raw, chars);
    return parts.length ? [partsText(parts)] : [];
}
function reportText(st) {
    const out = [`SavePoint v${VERSION} · 요약 AI: ${profileLabel()}`];
    const r = ui.lastRequest;
    if (r) { const [head, ...rest] = requestLines(r); out.push('', `[마지막 요청] ${head}`, ...rest); }
    if (hasChat()) out.push(`방: ${names().char || ''} · 기록 ${st ? st.lastIndex + 1 : 0} / ${chat().length}`);
    if (ui.lastFix) out.push('', `[자동 보정] ${ui.lastFix.range} · ${ui.lastFix.text}`);
    if (ui.lastSplit) out.push('', `[${ui.lastSplit.title || '날 바뀜 비교에서 빠진 것'}] ${ui.lastSplit.range} · ${ui.lastSplit.lost} · ${new Date(ui.lastSplit.at).toLocaleTimeString()}`,
        ...ui.lastSplit.detail.map(l => `- ${l}`), ...(ui.lastSplit.more ? [`- … 그 밖에 ${ui.lastSplit.more}줄`] : []));
    if (st?.autoFail) out.push('', '[체크포인트 실패 · 수집]', ...autoFailLines(st.autoFail).map(l => `- ${l}`));
    if (ui.lastError) {
        out.push('', `[마지막 실패] ${ui.lastError.range} · ${new Date(ui.lastError.at).toLocaleString()}`);
        // v0.7.7-a1: the same failure as the checkpoint failure above writes only the lines that one does not already have
        // (it keeps 40 lines of 300 characters at most).
        const shown = sameAutoFail(st) ? new Set([...(st.autoFail.tries || []).map(t => String(t)), ...(st.autoFail.detail || [])]) : null;
        const lines = groupErrors(ui.lastError.detail).filter(d => !shown?.has(String(d).slice(0, 300)));
        if (shown) out.push(lines.length ? '- (위 체크포인트 실패와 같은 실패 · 위에 다 못 담긴 줄만)' : '- (위 체크포인트 실패와 같은 실패)');
        for (const d of lines) out.push(`- ${d}`);
        if (ui.lastError.requestNote) out.push(ui.lastError.requestNote);
        if (ui.lastError.request?.length) out.push(requestHeading(ui.lastError.requestOk), ...ui.lastError.request.map(l => `  ${l}`));
    }
    const missed = lootShown(st).filter(x => x.error);
    if (missed.length) {
        out.push('', `[루팅 반영 실패 ${missed.length}개]`);
        for (const x of missed) out.push(`- #${x.msg}${x.fails > 1 ? ` (${x.fails}번째)` : ''}: ${x.error} · "${String(x.text).slice(0, 80)}${String(x.text).length > 80 ? '…' : ''}"`);
    }
    const c = st?.check;
    if (c && c.status !== 'running' && !checkRunning()) {
        const all = c.issues || [];
        const state = c.status === 'failed' ? `저장 후 검토 실패 (${c.reason || ''}) · 기록은 저장됨${c.stage ? ` · 단계: ${c.stage}` : ''}${c.attempts !== undefined ? ` · 요청 ${c.attempts}회` : ''}` : all.filter(x => !x.ignored && !x.fixed).length ? `확인 필요 ${all.filter(x => !x.ignored && !x.fixed).length}건` : '문제 없음';
        out.push('', `[기록 확인] ${new Date(c.at).toLocaleString()} · ${state}`);
        if (c.coverage?.batches !== undefined) out.push(`검토 요청 ${c.coverage.batches}회 · 검토 보류 ${c.coverage.deferred || 0}개 항목`);
        if (c.status === 'failed') for (const t of c.tries || []) out.push(`- ${t}`);
        if (c.coverage) out.push(`보낸 원문 ${c.coverage.sent}개 · 일부만 보냄: ${c.coverage.cut.map(n => '#' + n).join(', ') || '없음'} · 못 보냄: ${c.coverage.missing.map(n => '#' + n).join(', ') || '없음'}`);
        all.forEach((x, i) => {
            out.push('', `${i + 1}. [${CHECK_KIND[x.kind] || x.kind}]${x.ignored ? ' (무시함)' : x.fixed ? ' (고침)' : ''} ${ABOUT_LABEL(st.mem, x.about)}${x.also ? ` ↔ ${ABOUT_LABEL(st.mem, x.also)}` : ''}`);
            out.push(`   대상: ${statementText(st.mem, x.about)}`);
            if (x.also) out.push(`   상대: ${statementText(st.mem, x.also)}`);
            out.push(`   이유: ${x.problem}`);
            if (x.basis && x.kind !== 'partial' || x.was) out.push(`   AI 판단: ${CHECK_KIND[x.was || x.kind] || x.was || x.kind}${x.basis ? ` · ${x.basis === 'contradicted' ? '원문이 다르게 말함' : '원문에 없음'}` : ''}`);
            if (x.gaps?.length) out.push(`   판단 보류 이유: ${gapText(x.gaps)}`);
            x.conflict.forEach(t => out.push(`   인용: "${t}"`));
            if (x.msgs.length) out.push(`   근거 번호: ${x.msgs.map(n => '#' + n).join(', ')}`);
        });
    }
    return out.join('\n');
}
async function copyReport() {
    const text = reportText(state());
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch { /* fall back */ }
    if (!ok) {
        try {
            const ta = document.createElement('textarea');
            ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
            document.body.appendChild(ta); ta.select(); ok = document.execCommand('copy'); ta.remove();
        } catch { /* fall back */ }
    }
    if (ok) { ui.copyText = null; toastr.success('확인 결과를 복사했어요. 그대로 붙여 넣으면 돼요.', 'SavePoint'); }
    else { ui.copyText = text; toastr.info('자동 복사가 막혀서 아래 칸에 띄웠어요. 길게 눌러 전체 선택 후 복사해 주세요.', 'SavePoint'); }
    render();
}
// A request that came back fine but whose result failed later (checks, saving) is not a failed request.
const requestHeading = ok => ok ? '이 구간의 요청 기록 (요청은 성공 · 이후 단계에서 실패):' : '실패한 요청의 기록:';
function autoFailLines(f, st = state()) {
    const left = autoFailRemaining(st, f);
    return [`시각: ${new Date(f.at).toLocaleString()}`, `단계: ${FAIL_STAGE[f.stage] || f.stage}`,
        ...(f.request ? [`실패한 요청: #${f.request.from}–#${f.request.to}`] : []),
        `그때 저장하지 못한 범위: #${f.from}–#${f.to}`, `현재 재시도가 필요한 범위: #${left.from}–#${left.to}`,
        `이유: ${f.reason}`, `요청 횟수: ${f.attempts}`, ...(f.tries || []),
        ...(f.requestNotSent ? ['요청 전 입력 검사에서 중단 · AI 호출 없음'] : []),
        ...(f.requestLines?.length ? [requestHeading(f.requestOk), ...f.requestLines.map(l => '  ' + l)] : []), ...(f.detail || [])];
}
function autoFailHtml(st) {
    const f = st?.autoFail;
    if (!f) return '';
    return `<details class="sp-err" data-group="hud-autofail" ${ui.savesOpen.get('hud-autofail') ? 'open' : ''}><summary>⚠ 체크포인트 실패 · 남은 범위 #${autoFailRemaining(st, f).from}–#${f.to} · ${new Date(f.at).toLocaleTimeString()} — 자세히</summary><ul class="sp-scroll">${autoFailLines(f, st).map(l => `<li>${esc(l)}</li>`).join('')}<li class="sp-dim">해당 구간 원문은 그대로예요. 다음 체크포인트나 퀵세이브로 이 구간이 저장되면 이 기록이 사라져요.</li></ul></details>`;
}
// v0.7.0-a1 (review P2-3): the last check of this room whose result could not be written, newer than the one kept.
function checkUnsavedHere(st) {
    const u = ui.checkUnsaved;
    return u && st && u.key === roomKey() && u.epoch === roomEpoch && (u.line ?? null) === (st.line ?? null) && !(st.check?.at >= u.at) ? u : null;
}
function checkHtml(st) {
    const u = checkUnsavedHere(st);
    if (u && settings().check && !checkRunning()) {
        const what = u.status === 'failed' ? '검토 실패' : u.open ? `확인 필요 ${u.open}건` : '문제 없음';
        return `<div class="sp-hud-meta"><span class="sp-warn">기록 확인 결과를 저장하지 못했어요 (${what}) · 기록은 저장됨 · ${new Date(u.at).toLocaleTimeString()}</span>${btn('check-rerun', '', '다시 확인')}</div>`;
    }
    const c = st?.check;
    if (!c || !settings().check) return '';
    const at = new Date(c.at).toLocaleTimeString();
    if (c.status === 'running' || checkRunning()) return '';
    if (c.status === 'failed') return `<div class="sp-hud-meta"><span class="sp-warn">저장 후 기록 확인 실패 (${esc(c.reason || '')}) · 기록은 저장됨 · ${at}</span>${btn('check-rerun', '', '다시 확인')}</div>`;
    const open = c.issues.filter(x => !x.ignored && !x.fixed);
    const fixed = c.issues.filter(x => x.fixed).length;
    if (!open.length) return `<div class="sp-hud-meta"><span class="sp-dim">기록 확인: ${fixed ? `고침 ${fixed} · 남은 것 없음` : '문제 없음'} · ${at}</span></div>`;
    return `<details class="sp-checks" data-group="hud-checks" ${ui.savesOpen.get('hud-checks') ? 'open' : ''}><summary class="sp-warn">⚠ 확인 필요 ${open.length}건${fixed ? ` · 고침 ${fixed}` : ''} · ${at}</summary><div class="sp-scroll">${open.map(x => `<div class="sp-check">
        <div><span class="sp-kind">${CHECK_KIND[x.kind] || '모순'}</span> <b>${esc(ABOUT_LABEL(st.mem, x.about))}</b>${x.also ? ` ↔ <b>${esc(ABOUT_LABEL(st.mem, x.also))}</b>` : ''} — ${esc(x.problem)}</div>
        ${x.gaps?.length ? `<div class="sp-gaps">판단 보류 이유: ${esc(gapText(x.gaps))}${x.was ? ` · AI 원래 판단: ${esc(CHECK_KIND[x.was] || x.was)}` : ''}</div>` : ''}
        <div class="sp-row">${btn('check-edit', x.id, x.also ? `편집: ${ABOUT_LABEL(st.mem, x.about)}` : '편집')}${x.also ? btn('check-edit-also', x.id, `편집: ${ABOUT_LABEL(st.mem, x.also)}`) : ''}${btn('check-ignore', x.id, '무시')}</div>
        ${x.conflict.map(t => `<div class="sp-quote">“${esc(t)}”</div>`).join('')}
        ${x.excerpt.map(t => `<div class="sp-excerpt">${esc(t)}</div>`).join('')}
</div>`).join('')}</div></details>`;
}
// v0.6.57: 편집 from a check opens that item's edit form in its tab, folds the status area so the form is
// visible, and comes back to the remaining checks when the form closes. A saved change marks the check fixed.
function editFromCheck(st, x, about) {
    ui.checkEdit = { st, issue: x, kind: null, id: null };
    ui.edit = null;
    editAbout(about);
    if (!ui.edit) { ui.checkEdit = null; return render(true); }
    ui.checkEdit.kind = ui.edit.kind; ui.checkEdit.id = ui.edit.id;
    ui.editFocus = true;
    return render(true);
}
function backToChecks(fixed = false) {
    const c = ui.checkEdit;
    if (!c) return;
    ui.checkEdit = null;
    if (state() !== c.st) return;
    if (fixed && c.st.check?.issues.includes(c.issue)) markIssue(c.issue.id, 'fixed').catch(reportError);
    ui.savesOpen.set('hud-checks', true);
}
// v0.6.60: a check result marked 무시·고침 is a change of the room like any other: it takes its turn in the
// room's queue (after the room is confirmed, never on a copy read before that) and is found again there.
function markIssue(id, field) {
    return transact(() => {
        const x = state()?.check?.issues?.find(i => i.id === id);
        if (!x || x[field]) return false;
        x[field] = true;
    }, { undoable: false, autosave: false });
}
function editAbout(about) {
    const mem = state().mem;
    if (/^r\d+$/.test(about)) {
        const r = mem.records.find(x => x.id === about);
        if (!r) return toastr.info('그 항목은 이미 지워졌어요.');
        ui.tab = ({ party: 'party', item: 'items', quest: 'quests', world: 'world' })[r.type];
        return startEdit('record', about);
    }
    const [gid, j] = about.split('.');
    const sc = mem.scenes.find(x => x.segs.some(g => g.id === gid));
    if (!sc) return toastr.info('그 구간은 이미 지워졌어요.');
    ui.tab = 'journal';
    return j === undefined ? startEdit('segoutline', `${sc.id}|${gid}`) : startEdit('point', `${sc.id}|${gid}|${j}`);
}

// ───────── translation (view only) ─────────

function translationTargets(mem) {
    const items = [];
    for (const s of mem.scenes) {
        if (!s.koTitle) items.push({ id: `${s.id}|title`, text: s.title });
        for (const g of s.segs) {
            if (g.notes && !g.koNotes) items.push({ id: `${s.id}|${g.id}|notes`, text: g.notes });
            if (g.outline && !g.koOutline) items.push({ id: `${s.id}|${g.id}|outline`, text: g.outline });
            g.points.forEach((p, i) => { if (!p.ko) items.push({ id: `${s.id}|${g.id}|p${i}`, text: p.text }); });
        }
    }
    for (const r of mem.records) if (!r.ko) items.push({ id: `${r.id}|rec`, text: r.text });
    return items;
}
function applyTranslation(mem, id, ko) {
    const [a, b, c] = id.split('|');
    if (b === 'rec') { const r = mem.records.find(x => x.id === a); if (r) { r.ko = ko; normalizeRecordNames(mem); } return; }
    const s = mem.scenes.find(x => x.id === a);
    if (!s) return;
    if (b === 'title') s.koTitle = ko;
    else {
        const g = s.segs.find(x => x.id === b);
        if (!g) return;
        if (c === 'notes') g.koNotes = ko;
        else if (c === 'outline') g.koOutline = ko;
        else if (/^p\d+$/.test(c) && g.points[Number(c.slice(1))]) g.points[Number(c.slice(1))].ko = ko;
    }
}
async function translate() {
    if (ui.run) return;
    if (!(await queueIdle()) || ui.run) return;
    if (!state() || !hasMemory(state().mem)) { toastr.info('번역할 기억이 없어요.'); return; }
    const st = await pageState('한국어 보기를');
    if (!st || ui.run) return;
    if (!hasMemory(st.mem)) { toastr.info('번역할 기억이 없어요.'); return; }
    const items = translationTargets(st.mem);
    if (!items.length) { toastr.info('모든 항목에 한국어 보기가 있어요.'); return; }
    const batches = [];
    let cur = [], size = 0;
    for (const it of items) {
        if (cur.length && (cur.length >= 40 || size + it.text.length > 9000)) { batches.push(cur); cur = []; size = 0; }
        cur.push(it); size += it.text.length;
    }
    if (cur.length) batches.push(cur);
    const run = newRun(st, -1, 'other');
    let next = clone(st.mem), count = 0;
    const rev = st.rev;
    try {
        for (let i = 0; i < batches.length; i++) {
            ui.progress = `한국어 보기 만드는 중… ${i + 1}/${batches.length}`; render();
            const res = parseJson(await llm(TRANSLATE_PROMPT + JSON.stringify(batches[i]), run), '[', ']');
            if (run.cancelled || state() !== st || st.rev !== rev) throw new Cancelled('기억이 바뀌어서 번역을 적용하지 않았어요.');
            if (Array.isArray(res)) for (const x of res) if (x && typeof x.id === 'string' && typeof x.ko === 'string' && x.ko.trim()) { applyTranslation(next, x.id, x.ko.trim()); count++; }
        }
        // v0.6.61: at its turn — still running (not stopped), and the memory is the one it translated.
        await transact(() => {
            const before = st.mem;
            st.mem = next; pushHistory(st, before, next, { kind: 'edit' });
        }, { still: () => run.cancelled || ui.run !== run ? '중지했어요.' : state() !== st || st !== pageMem() || st.rev !== rev ? '기억이 바뀌어서 번역을 적용하지 않았어요.' : true });
        // v0.6.39: the view language stays whatever the user chose last (🌐 원문 during the request wins).
        toastr.success(`${count}개 항목의 한국어 보기를 만들었어요.`);
    } catch (e) {
        if (e instanceof Cancelled) toastr.info(e.message); else reportError(e);
    } finally { endRun(run); }
}

// ───────── re-choosing key points (no re-collection) ─────────

async function rekeyScenes(ids) {
    if (ui.run || !ids.length) { if (!ids.length) toastr.info('다시 고를 장면이 없어요.'); return; }
    if (!(await queueIdle()) || ui.run) return;
    if (!state()) return;
    const st = await pageState('주입 포인트 고르기를');
    if (!st || ui.run) return;
    const run = newRun(st, -1, 'other');
    const rev = st.rev;
    const results = [];
    let failed = 0;
    try {
        for (let i = 0; i < ids.length; i++) {
            const scene = st.mem.scenes.find(x => x.id === ids[i]);
            if (!scene) continue;
            const items = rekeyItems(scene);
            if (!items.length) continue;
            ui.progress = `주입 포인트 고르는 중… ${i + 1}/${ids.length} (${scene.title})`; render();
            const stateText = st.mem.records.map(r => recordLine(st.mem, r, false)).join('\n').slice(0, 8000);
            const prompt = buildRekeyPrompt({ names: names(), scene: { ...scene, outlineText: sceneOutlineText(scene) }, state: stateText, items });
            const allIds = items.map(x => x.id);
            let keys = null, errors = [];
            for (let attempt = 0; attempt < 2 && !keys; attempt++) {
                const raw = await llm(attempt ? prompt + retryNote(errors, []) : prompt, run, { attempt, why: attempt ? '형식 오류' : '' });
                if (run.cancelled) throw new Cancelled('중지했어요.');
                try { const d = parseJson(raw); errors = validateRekey(d, allIds); if (!errors.length) keys = d.keys; }
                catch (e) { errors = ['The reply was not valid JSON.']; }
            }
            if (keys) results.push([scene.id, keys]); else failed++;
        }
        if (state() !== st || st.rev !== rev) throw new Cancelled('기억이 바뀌어서 적용하지 않았어요.');
        if (results.length) {
            // v0.6.61: at its turn — still running (not stopped), and the memory is the one it read.
            await transact(() => {
                const before = st.mem;
                let next = before;
                for (const [sid, keys] of results) next = applyRekey(next, sid, keys);
                st.mem = next; pushHistory(st, before, next, { kind: 'edit' });
            }, { still: () => run.cancelled || ui.run !== run ? '중지했어요.' : state() !== st || st !== pageMem() || st.rev !== rev ? '기억이 바뀌어서 적용하지 않았어요.' : true });
        }
        refreshInjection();
        toastr[failed ? 'warning' : 'success'](`주입 포인트를 다시 골랐어요 (장면 ${results.length}개${failed ? `, 실패 ${failed}개` : ''}). 직접 지정한 포인트는 그대로예요.`);
    } catch (e) {
        if (e instanceof Cancelled) toastr.info(e.message); else reportError(e);
    } finally { endRun(run); }
}

// ───────── edits & undo ─────────

// v0.6.59: what the button does is decided on the memory shown when it is pressed (so ○→●→○ ends at ○
// even if the first write fails), and applied as final values at its turn in the queue.
async function commitEdit(mutate, { undoable = false } = {}) {
    if (!hasChat()) return false;
    const pressed = state(), line = pressed ? pressed.line ?? '' : null;
    const shown = pressed?.mem || emptyMem(), draft = clone(shown);
    if (mutate(draft) === false) return false;
    normalizeRecordNames(draft);
    refreshProvisionalOutlines(draft);
    const patch = diffPaths(shown, draft);
    if (!patch.length) return false;
    return transact(() => {
        // v0.6.62: the memory the edit was pressed on must still be the room's memory: after a load or a
        // reset (a whole new memory, even with the same ids) the edit is not applied to it.
        const now = state();
        if (line === null ? now && hasMemory(now.mem) : !now || (now.line ?? '') !== line)
            throw new Stale('기억이 통째로 바뀌어서(불러오기·리셋·리와인드) 이 편집은 하지 않았어요. 다시 눌러 주세요.');
        const st = ensureState(), before = st.mem, next = clone(before);
        const res = applyPaths(next, patch);
        if (res === 'stop') throw new Stale('기억이 바뀌어서 이 편집은 하지 않았어요. 다시 눌러 주세요.');
        if (res === 'same') return false;
        cleanMem(clone(next));   // the result must still be a valid memory, or nothing is kept
        st.mem = next; pushHistory(st, before, next, { kind: 'edit' });
    }, { undoable, replay: true });
}
// v0.6.55: what ⏪ would take back, in words.
const UNDO_KIND = { checkpoint: '체크포인트 저장', quicksave: '퀵세이브', sceneclear: '기록하고 장면 닫기', sceneclose: '장면 닫기', supplement: '루팅 보충 저장', reset: '리셋', load: '세이브 불러오기' };
function undoLabel(st) {
    const info = st?.undoInfo;
    if (!info || !UNDO_KIND[info.kind]) return '마지막 작업';
    const runs = info.run ? (st.history || []).filter(h => h.run === info.run && h.kind === 'summary') : [];
    const range = runs.length ? ` #${Math.min(...runs.map(h => h.from))}–#${Math.max(...runs.map(h => h.to))}` : st.lastRecord?.run && st.lastRecord.run === info.run ? ` #${st.lastRecord.from}–#${st.lastRecord.to}` : '';
    return UNDO_KIND[info.kind] + range;
}
async function undo() {
    const st = state();
    if (ui.run) { toastr.info('저장이 끝난 뒤 눌러 주세요.', 'SavePoint'); return; }
    if (!st?.undo) { toastr.info('되돌릴 작업이 없어요. ⏪ 리와인드는 마지막 저장·리셋·세이브 불러오기를 되돌려요.', 'SavePoint'); return; }
    const what = undoLabel(st), edits = st.undoInfo?.edits || 0;
    // v0.6.56: what the question names is what goes back; a save that lands while it is open cancels it.
    const target = st.undo, infoOf = () => JSON.stringify({ kind: st.undoInfo?.kind, run: st.undoInfo?.run, at: st.undoInfo?.at }), info = infoOf();
    // v0.6.56/61: the rewind point the question names is the one taken back — at the answer and again at its
    // turn in the room's queue (a reset or a save waiting before it would make it another one).
    const same = () => !ui.run && state() === st && st.undo === target && infoOf() === info;
    if (!(await confirmHere(`⏪ 리와인드: ${what} 전으로 되돌릴까요?${edits ? ` 그 뒤에 한 편집 ${edits}개도 함께 되돌아가요.` : ''}`, same))) return;
    try {
        await transact(() => {
            // Worked out at its turn, from the room as it is then.
            const restored = { ...clone(st.undo), undo: null, undoInfo: null };
            restored.lootQueue = restoreLostLoot(st.lootQueue, st.mem, restored.mem, { room: roomKey(), hashes: st.hashes, fallback: st.undo.lootQueue });
            setPageMem(restored);
        }, { undoable: false, verify: true, grow: true, still: same, stale: '리와인드를 기다리는 사이 되돌릴 지점이 바뀌어서(다른 저장·리셋) 되돌리지 않았어요. ⏪를 다시 눌러 주세요.' });
    } catch (e) {
        if (e instanceof Stale) { toastr.info(e.message, 'SavePoint', { timeOut: 10000 }); return; }
        throw e;
    }
    if (!(await reconcileNow())) { render(); return; }
    toastr.info(`⏪ 리와인드: ${what} 전으로 돌아갔어요.`);
}
const RESET_HELD_TEXT = '이 방은 연결 보류 중이라 아직 리셋할 기억이 없어요. 원문과 기록이 맞는 세이브 슬롯이 있으면 `슬롯 고르기`로 연결한 뒤 리셋하면 새로 시작할 수 있어요.';
async function clearRoom() {
    const st = state();
    // v0.7.4-a3: a held room has no memory of its own to reset yet; say so instead of nothing happening.
    if (!st && homeHere() && home.status === 'held') { toastr.warning(RESET_HELD_TEXT, 'SavePoint', { timeOut: 10000 }); return; }
    if (!st || !(await confirmHere('리셋: 이 방의 기억을 모두 지울까요? 세이브 슬롯은 남아요. (⏪ 리와인드로 되돌릴 수 있어요)', () => !ui.run))) return;
    // v0.6.61: the loot queue kept is the one there at its turn.
    await transact(() => { setPageMem(freshState({ autoMark: chat().length - 1, lootQueue: clone(state()?.lootQueue || []) })); }, { undoable: true, undoKind: 'reset', verify: true });
}

// ───────── save slots (server files via vault.js) ─────────
//
// Slots and autosaves live as files in the SillyTavern server's user files folder. The server's
// savepoint-index.json is the list; settings.slotCache is only a copy of it for quick display.
// When the server cannot be written, a slot is kept in settings.localSaves (with its memory) and
// moved to the server later (v0.7.6-a3: after the next save that reaches the server, or on a later start).

function serverHeaders() {
    const c = ctx();
    return typeof c.getRequestHeaders === 'function' ? c.getRequestHeaders() : { 'Content-Type': 'application/json' };
}
function toBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
}
const serverIO = {
    async put(name, obj) {
        const r = await fetch('/api/files/upload', { method: 'POST', headers: serverHeaders(), body: JSON.stringify({ name, data: toBase64(JSON.stringify(obj)) }) });
        if (!r.ok) throw new Error(`서버에 ${name}을(를) 쓰지 못했어요 (${r.status})`);
    },
    async get(name) {
        const r = await fetch(`/user/files/${name}?t=${Date.now()}`, { cache: 'no-store', headers: serverHeaders() });
        if (r.status === 404) return null;
        if (!r.ok) throw new Error(`서버에서 ${name}을(를) 읽지 못했어요 (${r.status})`);
        try { return JSON.parse(await r.text()); } catch { return null; }
    },
    async del(name) {
        const r = await fetch('/api/files/delete', { method: 'POST', headers: serverHeaders(), body: JSON.stringify({ path: `user/files/${name}` }) });
        if (!r.ok && r.status !== 404) throw new Error(`서버에서 ${name}을(를) 지우지 못했어요 (${r.status})`);
    },
    async exists(names) {
        const urls = names.map(n => `user/files/${n}`);
        const r = await fetch('/api/files/verify', { method: 'POST', headers: serverHeaders(), body: JSON.stringify({ urls }) });
        if (!r.ok) throw new Error(`서버 파일 확인 실패 (${r.status})`);
        const res = await r.json();
        return Object.fromEntries(names.map((n, i) => [n, !!res[urls[i]]]));
    },
};
const vault = new Vault(serverIO, { onChange: list => { settings().slotCache = list; saveSettings(); render(); } });

function localSaves() { return settings().localSaves; }
function listSaves() {
    const listed = vault.ready && vault.online ? vault.entries : settings().slotCache;
    // A slot kept in settings after a failed server write is the newer copy of the same id
    // (a QUICK, or an overwritten FILE): show only that one, so every card acts on what it shows.
    const local = Object.values(localSaves()).map(r => ({ ...r, local: true }));
    const mine = new Set(local.map(r => r.id));
    return [...listed.filter(e => !mine.has(e.id)), ...local].sort((a, b) => b.updated - a.updated);
}
function findSave(id) { return listSaves().find(x => x.id === id) || null; }
async function readSave(entry) {
    if (entry.local) return localSaves()[entry.id];
    return vault.read(entry);
}
// v0.6.31: the last character message travels with a save, so a new room can start from it.
// "recorded" says whether that exact message was already in memory when the save was made; only
// then may a new room skip collecting it again.
function lastReplyOf(st) {
    if (!st || roomKey() !== st.roomKey) return null;
    const list = chat();
    for (let i = list.length - 1; i >= 0; i--) {
        const m = list[i];
        if (!eligible(m) || m.is_user) continue;   // eligible keeps our own hidden messages
        return { index: i, name: speaker(m), text: String(m.mes || ''),
            recorded: i <= st.lastIndex && st.hashes?.[i] === fingerprint(m),
            after: list.length - 1 - i, pending: Math.max(0, list.length - 1 - st.lastIndex) };
    }
    return null;
}
function saveRecord(st, name, id = newId(), auto = false, { quick = false } = {}) {
    const ci = charInfo();
    const prev = findSave(id);
    const reply = lastReplyOf(st);
    return {
        id, name, auto, ...(quick ? { quick: true } : {}), ...(reply ? { lastReply: reply } : {}), room: st.roomKey, roomHash: roomHash(st.roomKey), char: ci?.name || '', created: prev?.created || Date.now(), updated: Date.now(),
        stats: memStats(st.mem), msgCount: st.lastIndex + 1,
        pos: { lastIndex: st.lastIndex, digest: digest(st.hashes) }, mem: clone(st.mem), version: VERSION,
    };
}
// v0.7.6-a3: a page whose start could not use the server storage checks it again when a save comes (not on a timer):
// one read of the list at a time, and none within `gap` ms of a failed try (autosaves in a row make no burst of requests).
const vaultRetry = { gap: 30000, at: 0, p: null };
function vaultUsable() {
    if (vault.online) return Promise.resolve(true);
    if (!vault.ready) return Promise.resolve(false);
    if (vaultRetry.p) return vaultRetry.p;
    if (Date.now() - vaultRetry.at < vaultRetry.gap) return Promise.resolve(false);
    const p = vault.reconnect(settings().slotCache).catch(() => false).then(ok => {
        if (vaultRetry.p === p) vaultRetry.p = null;
        if (!ok) vaultRetry.at = Date.now();
        render();
        return ok;
    });
    vaultRetry.p = p;
    return p;
}
// v0.7.6-a3: once a save reached the server (or the storage came back), the copies left in settings move over in the
// background (vault.migrate keeps each one safe). One run at a time; a request during a run asks for one more after it.
// It starts only after the save that asked for it is stored and its own settings copies are dropped, so that save never
// meets an older copy of itself.
const migrating = { p: null, again: false };
function migrateSoon() {
    if (migrating.p) { migrating.again = true; return migrating.p; }
    if (!vault.online || !Object.keys(localSaves()).length) return Promise.resolve();
    migrating.p = (async () => {
        do { migrating.again = false; await migrateLocal(); } while (migrating.again && vault.online && Object.keys(localSaves()).length);
    })().catch(e => console.warn('[SavePoint] migrate', e)).finally(() => { migrating.p = null; });
    return migrating.p;
}
// Store on the server; if that fails, keep it in settings and say so.
async function storeSave(record) {
    try {
        if (!(await vaultUsable())) throw new Error(vault.error || '서버 저장소를 쓸 수 없어요');
        const meta = await vault.put(record, { keepRooms: num('autoKeep', 1, 500) });
        delete localSaves()[record.id];
        if (record.auto) for (const k of Object.keys(localSaves())) if (localSaves()[k].auto && localSaves()[k].roomHash === record.roomHash) delete localSaves()[k];
        saveSettings();
        migrateSoon();
        return { meta, local: false };
    } catch (e) {
        console.warn('[SavePoint] server save failed', e);
        if (record.auto) for (const k of Object.keys(localSaves())) if (localSaves()[k].auto && localSaves()[k].roomHash === record.roomHash) delete localSaves()[k];
        localSaves()[record.id] = record;
        saveSettings(); render();
        return { meta: record, local: true, error: e };
    }
}
// Old settings slots and slots kept locally because the server failed: move them to the server.
// v0.7.6-a1: vault.migrate reads the server list again and never replaces a save that is there (a different save in
// the same place, or any AUTO, is kept as a separate FILE slot). The settings copy is dropped only if it is still
// exactly what was moved (a rename or a newer save in the meantime keeps it for the next time).
async function migrateLocal() {
    if (!vault.online) return;
    let kept = 0;
    for (const [id, rec] of Object.entries(localSaves())) {
        const body = canon(rec);
        const still = () => localSaves()[id] === rec && canon(rec) === body;
        let res;
        try { res = await vault.migrate(rec, { keepRooms: num('autoKeep', 1, 500), still }); }
        catch (e) { console.warn('[SavePoint] migrate failed', id, e); break; }
        if (res.how === 'skip') continue;
        if (res.how === 'kept') kept++;
        if (still()) { delete localSaves()[id]; saveSettings(); }
    }
    if (kept) toastr.info(`설정에만 있던 세이브 ${kept}개를 서버의 다른 세이브를 덮지 않도록 따로 보관했어요(이름 끝 "설정에서 옮김"). 필요 없으면 지워 주세요.`, 'SavePoint', { timeOut: 12000 });
    render();
}
let autosaveTimer = null;
// v0.7.3-a1 (v0.7.1 step 5): which memory write an AUTO backs up: only a write of this room's memory that this page saw on the server
// (read when opened, or written and read back: not unread, no answer pending, the line not stopped) and that is the page's memory now.
function autoMarkOf(st) {
    const h = home, l = h.line;
    if (!homeHere() || h.status !== 'linked' || !h.id || !l?.seen || l.seen.missing || l.unread || l.pending || l.stop) return null;
    if (!st?.wid || l.seen.wid !== st.wid || !Number.isInteger(l.seen.rev)) return null;
    return { id: h.id, rev: l.seen.rev, wid: l.seen.wid };
}
// AUTOs this page made, with when (an AUTO made after a room opened is not checked against that opening).
const pageAutos = new Map();
// v0.7.3-a1 (v0.7.1 step 5): when a room's memory file is read on opening, this room's AUTOs (as this page lists them) marked with a
// write of that memory the file does not show: another device or a late request may have written over it. A hint only, once per
// opening and told once per tab (same room, memory and AUTOs); nothing read, saved or blocked for it.
const strayTold = new Set();
function strayCheck() {
    const h = home;
    if (!h.opened || h.strayDone || !homeHere() || h.status !== 'linked' || h.id !== h.opened.id || !vault.ready || !vault.online) return;
    h.strayDone = true;
    const rh = roomHash(h.key);
    const autos = vault.entries.filter(e => e.auto && e.roomHash === rh && !((pageAutos.get(e.id) ?? -Infinity) >= h.at));
    const stray = strayAutos(autos, h.opened);
    h.stray = stray.map(e => e.id);
    if (!stray.length) return;
    const told = JSON.stringify([h.key, h.opened.id, [...h.stray].sort()]);
    if (!strayTold.has(told)) {
        strayTold.add(told);
        toastr.warning(`⚠ 현재 기억 파일과 다른 저장본이 백업에 남아 있어요(AUTO ${stray.length}개). 다른 기기에서 거의 같은 때 저장했거나, 늦게 도착한 저장이 기억을 덮었을 수 있어요(확실하지는 않아요). 💾 세이브 탭에서 '다른 저장본' 표시가 붙은 AUTO를 확인해 보세요. 자동으로 바꾸지는 않았어요.`, 'SavePoint', { timeOut: 15000 });
    }
    if (ui.open) render();
}
function autosave(st) {
    if (!st || !hasMemory(st.mem) || roomKey() !== st.roomKey || gate.unsure || (gateHere() && gate.pending)) return;
    clearTimeout(autosaveTimer);
    const key = st.roomKey;
    // v0.6.86: the slot is made now, when the write it follows is confirmed (the memory and the last reply as they
    // are in the file). The timer stores that one as it is: a later change still waiting for its answer (or one
    // taken back) is never backed up, and the confirmed one is kept even when a later write is in doubt.
    const record = saveRecord(st, `오토세이브 · ${charInfo()?.name || ''}`, `auto_${roomHash(key)}_${Date.now().toString(36)}`, true);
    const mark = autoMarkOf(st);
    if (mark) record.memMark = mark;
    pageAutos.set(record.id, Date.now());
    // Bursts (several edits in a row) become one autosave: the last confirmed one.
    autosaveTimer = setTimeout(() => { storeSave(record); }, 1200);
}
// 📦 Items the user boxed that the story used again (box mode "notify"). Each return is announced
// once, after the save that recorded it; the notice stays on the card and in the status line.
const returnNotices = st => (st?.mem?.records || []).filter(r => r.type === 'item' && r.stored?.by === 'user' && r.returnNotice);
// Quests a save found, finished or failed (compared with the memory before it).
function questNews(before, after) {
    const prev = new Map((before?.records || []).filter(r => r.type === 'quest').map(r => [r.id, r]));
    let found = 0, added = 0, done = 0, failed = 0;
    for (const q of after.records) {
        if (q.type !== 'quest' || q.track === 'declined') continue;
        const p = prev.get(q.id);
        if (!p) { if (q.track === 'pending') found++; else added++; continue; }
        // v0.6.40: an untracked one whose terms or deadline really changed is found again.
        if (q.track === 'pending' && p.track !== 'pending') found++;
        if (p.status === 'open' && q.status === 'done') done++;
        if (p.status === 'open' && q.status === 'failed') failed++;
    }
    const parts = [found ? `❗ 발견한 퀘스트 ${found}` : '', added ? `❗ 새 퀘스트 ${added}` : '', done ? `✔ 완료 ${done}` : '', failed ? `✖ 실패 ${failed}` : ''].filter(Boolean);
    return { found, added, done, failed, text: parts.join(' · ') };
}
function announceReturns(st) {
    if (!st || roomKey() !== st.roomKey) return;
    const told = new Set(st.returnTold || []);
    const fresh = returnNotices(st).filter(r => !told.has(`${r.id}:${r.returnNotice.at}`));
    if (!fresh.length) return;
    toastr.info(`📦 보관함 물건 ${fresh.length}개가 이야기에서 다시 쓰였어요: ${fresh.map(r => entityName(st.mem, r.entity) || '?').join(', ')}. 인벤토리 보관함에서 꺼낼지 정해 주세요.`, 'SavePoint', { timeOut: 9000 });
    const keys = fresh.map(r => `${r.id}:${r.returnNotice.at}`), line = st.line;
    // v0.7.0-a: at its turn in the room's queue (plan P2-3).
    noteMem(cur => {
        if ((cur.line ?? null) !== (line ?? null)) return false;
        const had = new Set(cur.returnTold || []);
        if (keys.every(k => had.has(k))) return false;
        cur.returnTold = [...had, ...keys.filter(k => !had.has(k))].slice(-200);
    }, 'storage notice');
}
// QUICK: one per room, replaced only after a manual quicksave or scene clear finished completely.
// v0.6.61: QUICK replaces the room's backup, so it follows the room's rules too: it takes its turn in the
// room's queue, and is made only when the chat file then holds nothing the page lacks (another device went
// on, a message deleted elsewhere, another memory) and the room's state is still the one it was asked for.
function quickSaveChecked(st) {
    if (!gateOpen()) return Promise.resolve(null);
    const key = roomKey(), epoch = roomEpoch;
    const here = () => roomKey() === key && roomEpoch === epoch && gateOpen() && state() === st;
    const queue = saveQueue(key, epoch);
    const job = queue.chain.then(async () => {
        if (!here()) return null;
        const pre = await serverCovered();
        if (!here()) return null;
        if (!pre.ok) { blockRoom(pre.why, pre.at); toastr.warning(`${gateMessage()} QUICK 백업도 바꾸지 않았어요.`, 'SavePoint', { timeOut: 12000 }); return null; }
        return quickSave(st);
    });
    queue.chain = job.catch(() => {});
    return job;
}
async function quickSave(st) {
    // v0.6.58: QUICK keeps a confirmed save only.
    if (!st || !hasMemory(st.mem) || roomKey() !== st.roomKey || gate.unsure) return null;
    const res = await storeSave(saveRecord(st, `퀵세이브 · ${charInfo()?.name || ''}`, quickId(roomHash(st.roomKey)), false, { quick: true }));
    if (res.local) toastr.warning(`기록 완료 · QUICK 백업 실패 (설정에만 보관): ${res.error?.message || ''}`, 'SavePoint');
    render();
    return res;
}
async function saveNew() {
    const st = state();
    if (!st || !hasMemory(st.mem)) { toastr.info('저장할 기억이 없어요.'); return; }
    const name = await askText('세이브 슬롯 이름', `${charInfo()?.name || 'Save'} · ${memStats(st.mem).lastTitle || ''}`.slice(0, 60));
    if (!name) return;
    const res = await storeSave(saveRecord(st, name));
    linkSlot(st, res.meta.id);
    if (res.local) toastr.warning(`"${name}"을(를) 설정에만 저장했어요. 서버 백업 실패: ${res.error?.message || ''}`);
    else toastr.success(`"${name}"에 저장했어요.`);
}
async function overwriteSave(id) {
    const st = state(), old = findSave(id);
    if (!st || !old || old.auto || old.quick || !hasMemory(st.mem)) return;
    if (!(await confirmHere(`"${old.name}" 슬롯을 지금 기억으로 덮어쓸까요?`))) return;
    const res = await storeSave(saveRecord(st, old.name, id));
    linkSlot(st, id);
    if (res.local) toastr.warning(`설정에만 저장했어요. 서버 백업 실패: ${res.error?.message || ''}`);
    else toastr.success(`"${old.name}"에 저장했어요.`);
}
async function loadSave(id) {
    if (ui.run) return;
    const save = findSave(id);
    if (!save || !hasChat()) return;
    // Everything below belongs to the room the load was started in. Each wait (room check, file read,
    // questions) can outlast a room change; then nothing is changed anywhere.
    // v0.6.59: the room is taken before the first wait, not after it.
    const key = roomKey(), epoch = roomEpoch;
    const here = () => roomKey() === key && roomEpoch === epoch;
    const moved = () => { toastr.info('불러오는 동안 채팅방이 바뀌어서 아무것도 바꾸지 않았어요.', 'SavePoint'); };
    // v0.6.58: only into a room confirmed against its chat file (never one that is still opening).
    const ready = gateOpen() || await roomReady();
    if (!here()) return moved();
    if (!ready) { toastr.warning(gateMessage(), 'SavePoint', { timeOut: 10000 }); return; }
    let mem, sourceRoom, reply = null;
    try {
        const body = await readSave(save);
        mem = cleanMem(body?.mem);
        sourceRoom = typeof body?.room === 'string' ? body.room : typeof save.room === 'string' ? save.room : null;
        reply = validReply(body?.lastReply);
    } catch (e) { reportError(e); return; }
    if (!here()) return moved();
    const cur = state();
    // v0.6.62: the memory the questions are about is fixed here, before any question is shown (a title
    // edited while a question is open is then a change, and the load stops instead of replacing it).
    const memKey = s => s && hasMemory(s.mem) ? hashString(canon(s.mem)) : 'none', askedMem = memKey(cur);
    const memSame = () => memKey(state()) === askedMem;
    // v0.6.58: the whole room as the questions see it (every message with its swipes and data, and the
    // chat metadata). After the answers it must still be exactly this, or nothing is changed.
    const asked = pageSnap();
    // A new room can start from the save's last character message (see carryPlan).
    const plan = sourceRoom !== key ? carryPlan(reply) : null;
    const replaces = cur && hasMemory(cur.mem) ? ' 이 방의 지금 기억은 이 세이브로 바뀌어요(⏪ 리와인드 가능).' : '';
    if (plan?.kind === 'insert') {
        // v0.7.0-b1a (review P2-3): until b3 writes a new #0 with its memory (the chat file is written only for changed hide
        // marks now), a load does not put the saved message in as #0: the memory alone, or nothing.
        plan.use = false;
        if (!(await confirmBox(`메시지는 그대로 두고 기억만 불러올까요?${replaces}\n(저장 당시 메시지로 첫 메시지를 바꾸는 이어하기는 이 시험판에서 잠시 꺼 두었어요.)\n아니요를 누르면 아무것도 바꾸지 않아요.`))) return;
    } else if (cur && hasMemory(cur.mem) && !(await confirmBox('이 방의 지금 기억을 이 세이브 슬롯으로 바꿀까요? (⏪ 리와인드로 되돌릴 수 있어요)'))) return;
    if (!here()) return moved();
    const insert = plan?.kind === 'insert' && plan.use;
    // v0.6.58: after the answers — the room is still confirmed, the page is exactly what was asked about,
    // and the chat file on the server holds nothing the page lacks. A new #0 also needs the file to have
    // exactly the messages on the page (none, or the one greeting the question showed).
    const changedNote = '확인하는 사이 대화나 기억이 바뀌어서 아무것도 바꾸지 않았어요. 다시 불러와 주세요.';
    if (!gateOpen() || !samePage(asked, pageSnap(), MODULE) || !memSame()) { toastr.info(gateOpen() ? changedNote : gateMessage(), 'SavePoint', { timeOut: 10000 }); return; }
    const server = await serverCovered(pageSnap, [0], { adopt: false });
    if (!here()) return moved();
    if (!server.ok) { blockRoom(server.why, server.at); toastr.warning(`${gateMessage()} 이 방은 바꾸지 않았어요.`, 'SavePoint', { timeOut: 12000 }); return; }
    if (!gateOpen() || !samePage(asked, pageSnap(), MODULE) || !memSame()) { toastr.info(gateOpen() ? changedNote : gateMessage(), 'SavePoint', { timeOut: 10000 }); return; }
    if (insert && (server.count !== chat().length || chat().length > 1 || (chat().length === 1 && !(plan.greeting && sameText(chat()[0].mes, plan.greeting) && sameText(server.first?.mes, plan.greeting))))) {
        toastr.warning('서버의 채팅 파일에 이 방의 메시지가 더 있거나 첫 메시지가 달라서 이어하기를 하지 않았어요. 방을 다시 열어 주세요.', 'SavePoint', { timeOut: 12000 });
        return;
    }
    let undoMessage = null, st = null, exact = false, carried = false;
    // v0.6.60: checked again at the change's turn in the room's queue, right before it is applied: the
    // messages are still the ones the questions were about (a first message edited while the change waited
    // is never replaced), and a new #0 still has the file holding exactly the page's messages.
    // v0.6.61: the room's memory is still the one the questions were about too (whether it would be replaced
    // was part of the question); other parts of the room's state (the loot queue) are taken as they are then.
    const stillAsked = pre => memSame() && samePage(asked, pageSnap(), MODULE, { plain: true }) && (!insert || (chat().length <= 1 && pre?.count === chat().length
        && (!chat().length || (plan.greeting && sameText(chat()[0].mes, plan.greeting) && sameText(pre.first?.mes, plan.greeting)))));
    // The edited-chat mark is put back too if the load is undone (it must not outlive a cancelled load).
    // v0.6.59: on this room's own metadata object, never on whatever room is open when the undo runs.
    const meta0 = ctx().chatMetadata, hadTainted = Object.hasOwn(meta0, 'tainted'), oldTainted = meta0.tainted;
    const undoTainted = () => { const m = here() ? ctx().chatMetadata : meta0; if (hadTainted) m.tainted = oldTainted; else delete m.tainted; };
    // The new #0, the room's memory and the chat's "edited" mark are written by the same chat-file save,
    // so they are kept together or dropped together. The file is read back after the write (verify).
    try {
        const ok = await transact(() => {
            if (!here()) return false;
            const now = state();   // the room's state at this turn (a loot added while waiting stays)
            if (insert) { undoMessage = putCarried(reply); ctx().chatMetadata.tainted = true; }
            st = freshState({ mem, lootQueue: clone(now?.lootQueue || []), linkedSave: save.auto || save.quick ? null : id, autoMark: chat().length - 1 });
            const p = save.pos;
            if (p && Number.isInteger(p.lastIndex) && p.lastIndex >= 0 && p.lastIndex < chat().length) {
                const h = hashesTo(p.lastIndex);
                if (digest(h) === p.digest) { exact = true; st.lastIndex = p.lastIndex; st.hashes = h; st.floor = p.lastIndex; }
            }
            if (!exact) st.mem = detachMem(mem, sourceRoom);
            // #0 is the carried reply: when it was already in memory, the new room starts collecting at #1.
            carried = !exact && (plan?.kind === 'match' || insert) && carryMatches(reply);
            if (carried) {
                st.carry = { room: sourceRoom, index: reply.index, recorded: reply.recorded, at: Date.now() };
                if (reply.recorded) { st.lastIndex = 0; st.hashes = hashesTo(0); st.floor = 0; }
            }
            if (now) st.lootQueue = restoreLostLoot(now.lootQueue, now.mem, st.mem, { room: key, hashes: now.hashes, fallback: now.undo?.lootQueue });
            setPageMem(st);
        }, { undoable: true, undoKind: 'load', verify: true, grow: true, still: pre => !here() || stillAsked(pre), stale: changedNote });
        if (ok === false) return moved();
    } catch (e) {
        if (e instanceof Stale) { toastr.info(e.message, 'SavePoint', { timeOut: 10000 }); return; }
        if (e instanceof Unconfirmed) {
            // Not taken back: the file may already have it. The room stops saving until a read confirms it.
            if (insert && here()) await showCarried();
            toastr.warning(`${insert ? '이어하기' : '불러오기'}를 저장했지만 채팅 파일에 들어갔는지 확인하지 못했어요. 새로고침한 뒤 ${insert ? '첫 메시지와 ' : ''}기억이 맞는지 봐 주세요. 확인될 때까지 SavePoint는 저장하지 않아요.`, 'SavePoint', { timeOut: 15000 });
            return;
        }
        // v0.6.81: a write that may be in the file (kept: it landed, then the room was blocked) is not taken
        // back: the page stays as the file has it (the new #0 and the memory), with the room's warning.
        if (e?.kept) { if (insert && here()) await showCarried(); reportError(e); return; }
        // v0.6.86: the edited-chat mark goes back only with the first message. A #0 kept because it changed meanwhile
        // keeps the mark too (without it SillyTavern may put the card's greeting over a one-message room).
        let back = true;
        if (undoMessage) { back = undoMessage() !== false; if (back) undoTainted(); if (here()) { syncHide(); refreshInjection(); await showCarried(); render(); } }
        const keptNote = '첫 메시지는 그사이 바뀐 내용(번역·편집·숨김 등)이나 그 뒤에 새 메시지가 있어서 지금 화면 그대로 두었어요.';
        if (insert && !(e instanceof RoomBlocked)) toastr.error(back ? `채팅 파일에 저장되지 않아서 이어하기를 되돌렸어요. 첫 메시지와 기억은 불러오기 전 그대로예요. 잠시 뒤 다시 시도해 주세요. (${errorText(e)})`
            : `채팅 파일에 저장되지 않아서 이어하기를 되돌렸어요. 기억은 불러오기 전 그대로예요. ${keptNote} 잠시 뒤 다시 시도해 주세요. (${errorText(e)})`, 'SavePoint', { timeOut: 12000 });
        else { reportError(e); if (insert && !back) toastr.info(`이어하기를 되돌렸어요. 기억은 불러오기 전 그대로예요. ${keptNote}`, 'SavePoint', { timeOut: 12000 }); }
        return;
    }
    if (insert && here()) await showCarried();
    toastr.success(exact ? `저장 당시 위치(#${st.lastIndex})로 돌아갔어요. 그 뒤 메시지는 미저장이에요.`
        : carried && reply.recorded ? `이전 방 #${reply.index}에서 이어서 시작해요. #0은 이미 기록된 메시지라 새 기록은 #1부터예요.`
        : carried ? `이전 방 #${reply.index} 메시지로 시작했어요. 이 메시지는 아직 기록 전이라 다음 세이브 때 기록해요.`
        : `불러왔어요. 원문이 저장 당시와 달라서 기억만 가져왔고, 이 방의 메시지 ${pendingCount()}개는 미저장이에요.`, 'SavePoint');
}
const validReply = r => (r && typeof r === 'object' && !Array.isArray(r) && Number.isInteger(r.index) && typeof r.text === 'string' && r.text.trim()
    ? { index: r.index, name: String(r.name || ''), text: r.text, recorded: r.recorded === true, after: Number(r.after) || 0, pending: Number(r.pending) || 0 } : null);
const sameText = (a, b) => String(a || '').replace(/\r\n?/g, '\n').trim() === String(b || '').replace(/\r\n?/g, '\n').trim();
// What a load into another room can do with the carried reply:
// 'match'  — #0 here is a character message with exactly that text (the user pasted it);
// 'insert' — the room is empty or holds only the greeting, so the reply can become #0;
// null     — the room already has its own story; only the memory is loaded.
function carryPlan(reply) {
    if (!reply) return null;
    const list = chat(), first = list[0];
    if (first && !first.is_user && !first.is_system && sameText(first.mes, reply.text)) return { kind: 'match' };
    if (!list.length) return { kind: 'insert' };
    // v0.6.58: a one-message room is replaced only when that message is shown to be the character's
    // greeting (a system or user message, or any other text, is the room's own story).
    if (list.length === 1 && isGreeting(first)) return { kind: 'insert', greeting: first.mes };
    return null;
}
// The character card's first message or one of its alternative greetings (with {{user}}/{{char}} filled in).
function isGreeting(m) {
    if (!m || m.is_user || m.is_system || typeof m.mes !== 'string' || !m.mes.trim()) return false;
    const c = ctx();
    if (c.groupId !== undefined && c.groupId !== null && c.groupId !== '') return false;
    const ch = c.characters?.[c.characterId];
    if (!ch) return false;
    const fill = g => { try { return typeof c.substituteParams === 'function' ? c.substituteParams(g) : g; } catch { return g; } };
    const list = [ch.first_mes, ch.data?.first_mes, ...(Array.isArray(ch.data?.alternate_greetings) ? ch.data.alternate_greetings : [])].filter(g => typeof g === 'string' && g.trim());
    return list.some(g => sameText(g, m.mes) || sameText(fill(g), m.mes));
}
function carryMatches(reply) { const m = chat()[0]; return !!m && !m.is_user && !m.is_system && sameText(m.mes, reply.text); }
function carryGap(reply) {
    if (!reply.recorded) return `이 세이브는 마지막 메시지 ${reply.pending}개가 아직 기록되지 않은 상태예요.`;
    return `이 세이브의 마지막 캐릭터 메시지 뒤에 메시지 ${reply.after}개가 더 있었는데, 그건 가져가지 않아요.`;
}
// Put the reply in as #0 (in the page only; the caller's chat-file save writes it): an empty room
// gets a new message; a greeting-only room has its greeting replaced, including everything that
// belonged to the greeting's text (alternative greetings, their swipe info, images, translations).
// Returns a function that puts the room back exactly as it was if that save fails.
// v0.6.81: only while the new #0 is still as it was put in: one edited meanwhile stays.
// v0.6.84: "as put in" is the whole message but SavePoint's own marks (its hide flag and extra keys, on the
// message and its swipes): a translation or a hide made by hand meanwhile keeps it too, like an edit.
function putCarried(reply) {
    const list = chat();
    const fresh = () => ({ send_date: Date.now(), extra: {} });
    const own = [HIDE_KEY, VISIBLE_KEY, HELD_KEY, KEEP_KEY];
    const bare = x => { if (!x || typeof x !== 'object' || Array.isArray(x)) return x; const e = { ...x }; for (const k of own) delete e[k]; return e; };
    const asPut = m => {
        const c = { ...m, extra: bare(m.extra), swipe_info: Array.isArray(m.swipe_info) ? m.swipe_info.map(x => x && typeof x === 'object' ? { ...x, extra: bare(x.extra) } : x) : m.swipe_info };
        delete c.is_system;
        // Hidden without SavePoint's mark: hidden by hand.
        return JSON.stringify([c, !!m.is_system && !m.extra?.[HIDE_KEY]]);
    };
    if (!list.length) {
        const msg = { name: reply.name || charInfo()?.name || '', is_user: false, is_system: false, send_date: Date.now(), mes: reply.text, extra: {}, swipe_id: 0, swipes: [reply.text], swipe_info: [fresh()] };
        list.push(msg);
        const put = asPut(msg), len = list.length;
        // v0.6.59: SillyTavern keeps the same message list for the next room; only this message is taken out.
        // v0.6.86: true when the room was put back (false: the message changed meanwhile and stays).
        // v0.6.88: messages added after it meanwhile (a message sent while the write was on its way) were made on top of
        // it: it stays too (taking it out would also move every message after it, on the screen and in the list).
        return () => { const i = list.indexOf(msg); if (i < 0 || list.length > len || asPut(msg) !== put) return false; list.splice(i, 1); return true; };
    }
    const m = list[0], before = clone(m);
    m.mes = reply.text; m.swipes = [reply.text]; m.swipe_id = 0; m.swipe_info = [fresh()];
    // Only our own visibility marks are kept; any content-bound data of the old greeting goes.
    const keep = Object.fromEntries([HIDE_KEY, VISIBLE_KEY, HELD_KEY, KEEP_KEY].filter(k => m.extra && Object.hasOwn(m.extra, k)).map(k => [k, m.extra[k]]));
    m.extra = keep;
    const put = asPut(m), len = list.length;
    return () => { if (list.length > len || asPut(m) !== put) return false; for (const k of Object.keys(m)) delete m[k]; Object.assign(m, before); return true; };
}
// Show the new #0 after the memory is in place: redraw that message when SillyTavern offers it.
// v0.6.86: only the screen is drawn: the drawn #0 again (updateMessageBlock), or a new one on an empty chat view
// (addOneMessage). The chat is never reloaded from the file here: that is opening the room again, which reads a
// file a write with no answer may still overwrite and lets SavePoint write again (gate.pending).
async function showCarried() {
    const c = ctx(), m = chat()[0], doc = typeof document !== 'undefined' ? document : null;
    if (!m || !doc) return;
    if (typeof c.updateMessageBlock === 'function' && doc.querySelector('#chat .mes[mesid="0"]')) c.updateMessageBlock(0, m);
    else if (typeof c.addOneMessage === 'function' && !doc.querySelector('#chat .mes')) c.addOneMessage(m);
    // v0.6.88: messages sent while the continue was on its way are drawn from #1 (SillyTavern numbers them by the list,
    // which already has the new #0): #0 goes in front of them, with its own number.
    else if (typeof c.addOneMessage === 'function' && doc.querySelector('#chat .mes')?.getAttribute('mesid') === '1') c.addOneMessage(m, { forceId: 0, insertBefore: 1, scroll: false });
}
async function renameSave(id) {
    const save = findSave(id);
    if (!save) return;
    // AUTO and QUICK cards: "사본 저장" keeps the original and makes a named FILE slot from it.
    const copy = save.auto || save.quick;
    const name = await askText(copy ? '다른 이름으로 저장' : '새 이름', copy ? `${save.char || 'Save'} · ${save.stats?.lastTitle || ''}`.slice(0, 60) : save.name);
    if (!name) return;
    try {
        if (save.local) {
            const r = localSaves()[id];
            if (copy) { const nid = newId(); localSaves()[nid] = { ...clone(r), id: nid, name, auto: false, quick: false, created: Date.now(), updated: Date.now() }; delete localSaves()[nid].roomHash; }
            else r.name = name;
            saveSettings(); render();
        } else await vault.rename(id, name, newId());
        if (copy) toastr.success(`"${name}" FILE 슬롯으로 저장했어요. 원래 카드는 그대로예요.`);
    } catch (e) { reportError(e); }
}
async function deleteSave(id) {
    const save = findSave(id);
    if (!save || !(await confirmBox(`"${save.name}"을(를) 삭제할까요? 서버 파일도 지워지고 되돌릴 수 없어요.`))) return;
    try {
        if (save.local) { delete localSaves()[id]; saveSettings(); }
        else await vault.remove(id);
    } catch (e) { reportError(e); return; }
    if (state()?.linkedSave === id) linkSlot(state(), null, id);
    render();
}
// v0.6.61: which slot the room is linked to is part of its memory: changed through the room's queue like
// everything else (in a room not confirmed yet the link is just not changed; the slot itself is saved).
function linkSlot(st, id, was) {
    render();
    return transact(() => {
        const cur = state();
        if (cur !== st || (was !== undefined && cur.linkedSave !== was) || cur.linkedSave === id) return false;
        cur.linkedSave = id;
    }, { undoable: false, autosave: false }).catch(e => console.warn('[SavePoint] slot link not saved', e)).finally(() => render());
}

// ───────── 세이브 내보내기 / 가져오기 / 백업 찾기 / 복구 ─────────

function download(obj, name) {
    const blob = new Blob([JSON.stringify(obj, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
const safe = t => String(t || 'save').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40);
async function exportSave(id) {
    const save = findSave(id);
    if (!save) return;
    try {
        const rec = await readSave(save);
        download({ format: 'savepoint', version: VERSION, saves: [rec] }, `savepoint_${safe(save.name)}_${stamp()}.json`);
    } catch (e) { reportError(e); }
}
function exportRoom() {
    const st = state();
    if (!st || !hasMemory(st.mem)) { toastr.info('내보낼 기억이 없어요.'); return; }
    const rec = saveRecord(st, `${charInfo()?.name || ''} ${new Date().toLocaleString()}`);
    download({ format: 'savepoint', version: VERSION, saves: [rec] }, `savepoint_${safe(charInfo()?.name)}_${stamp()}.json`);
}
async function importFile(file) {
    let data;
    try { data = JSON.parse(await file.text()); } catch { toastr.error('JSON 파일을 읽지 못했어요.'); return; }
    if (data?.format !== 'savepoint' || !Array.isArray(data.saves)) { toastr.error('SavePoint 세이브 파일이 아니에요.'); return; }
    let n = 0, local = 0;
    for (const raw of data.saves) {
        try {
            const mem = cleanMem(raw.mem);
            const { roomHash: _r, k: _k, file: _f, ...rest } = raw;
            const res = await storeSave({ ...rest, id: newId(), auto: false, quick: false, mem, name: String(raw.name || '가져온 세이브'), updated: Date.now(), created: raw.created || Date.now(), stats: memStats(mem), version: raw.version || VERSION });
            n++; if (res.local) local++;
        } catch (e) { console.warn('[SavePoint] import skipped', e); }
    }
    render();
    if (!n) toastr.error('가져올 수 있는 세이브가 없었어요.');
    else toastr[local ? 'warning' : 'success'](`세이브 슬롯 ${n}개를 가져왔어요.${local ? ` (${local}개는 서버 백업 실패로 설정에만 저장)` : ''}`);
}
const FOUND_SOURCE = { index: '목록', prev: '이전 목록', room: '이 방 오토세이브·QUICK 이름' };
// v0.7.1-a3: the search belongs to the room it was started in (its key and opening): a room left while it runs drops its result,
// and a result is never drawn in another room (onChatChanged also closes it). A second search started meanwhile wins.
async function findBackups() {
    if (!vault.online) { toastr.warning('서버 저장소에 연결할 수 없어요.'); return; }
    const key = hasChat() ? roomKey() : null, epoch = roomEpoch;
    const f = ui.found = { loading: true, list: [], mem: null, key, epoch }; ui.tab = 'saves'; render(true);
    const mine = () => ui.found === f && roomEpoch === epoch && (hasChat() ? roomKey() : null) === key;
    try {
        const list = await vault.find(key ? roomHash(key) : null);
        if (!mine()) return;
        // v0.7.1-a4 (review of a3, P2): the memory search failing never takes the slots found away (its part says it failed).
        let mem = null;
        if (key) { try { mem = await findMemFiles(key); } catch (e) { console.warn('[SavePoint] memory file search', e); mem = { files: [], failed: [], error: true }; } }
        if (!mine()) return;
        ui.found = { loading: false, list, mem, key, epoch, at: Date.now() };
    } catch (e) { if (!mine()) return; ui.found = null; reportError(e); }
    render(true);
}
const foundHere = f => !!f && f.epoch === roomEpoch && f.key === (hasChat() ? roomKey() : null);
// v0.7.1-a3 (v0.7.1 step 2): this room's memory files, found by this room's own clues only: the memory linked now, its name tag,
// its entry in the integrity hint, its moved and move-start marks, and the ids its own rules give (a missing one of those is not
// shown: most rooms never had it). Reads only: nothing is written, decided or linked, and nothing here can be put back.
// Each file: 'now' (the memory linked now), 'ok', 'missing' (a clue names it, the server has none), 'fail' (could not be read).
const MEM_SOURCE = { now: '지금 연결', tag: '이 방 이름표', clue: '고유값 단서', moved: '옮긴 표시', start: '옮기기 시작 표시', rule: '이 방 이름 규칙' };
const CLUE_LABEL = { tag: '이 방 이름표', clue: '고유값 단서', moved: '옮긴 표시', start: '옮기기 시작 표시' };
async function findMemFiles(addr) {
    const meta = ctx().chatMetadata || {}, here = homeHere() && home.key === addr;
    const integrity = here && home.integrity ? home.integrity : typeof meta.integrity === 'string' && meta.integrity ? meta.integrity : null;
    const old = meta[MODULE], copy = old !== undefined && old !== null ? copyHash(old) : null;
    const read = async (name, valid) => { try { return checked(await readUserFile(fetch, name, { headers: serverHeaders() }), valid); } catch { return { kind: 'error' }; } };
    const ids = new Map(), failed = [];
    const add = (id, src) => { if (typeof id !== 'string' || !id) return; if (!ids.has(id)) ids.set(id, new Set()); ids.get(id).add(src); };
    const clue = async (src, name, valid, pick) => {
        const res = await read(name, valid);
        if (res.kind === OK) pick(res.data); else if (res.kind !== MISSING) failed.push(src);
    };
    const linked = here && home.status === 'linked' && home.id ? home.id : null;
    add(linked, 'now');
    await clue('tag', tagName(addr), validTag(addr), d => add(d.mem, 'tag'));
    if (integrity) await clue('clue', clueName(integrity), validClue(integrity), d => d.rooms.forEach(x => { if (x?.addr === addr) add(x.mem, 'clue'); }));
    if (copy) await clue('moved', movedName(addr, copy), validMoved(addr, copy), d => add(d.mem, 'moved'));
    await clue('start', startName(addr), validStart(addr), d => add(d.mem, 'start'));
    if (integrity) add(homeId(addr, integrity), 'rule');
    if (copy) add(migrateId(addr, copy), 'rule');
    const files = [];
    for (const [id, srcs] of ids) {
        const res = await read(memName(id), validMem(id));
        const only = [...srcs].every(x => x === 'rule');
        if (res.kind === MISSING) { if (!only) files.push({ id, srcs: [...srcs], kind: 'missing' }); continue; }
        if (res.kind !== OK) { files.push({ id, srcs: [...srcs], kind: 'fail' }); continue; }
        // v0.7.1-a4 (review of a3, P2): a file that passes the shape check but breaks the numbers (a null in a list) is that one row's
        // 읽지 못함; the other files are still looked at.
        const d = res.data, st = d.state;
        let stats;
        try { stats = memStats(st.mem); } catch { files.push({ id, srcs: [...srcs], kind: 'fail' }); continue; }
        files.push({ id, srcs: [...srcs], kind: id === linked ? 'now' : 'ok', rev: d.rev, scenes: stats.scenes, title: stats.lastTitle,
            last: Number.isFinite(st.lastRecord?.at) ? st.lastRecord.at : null, msgs: st.lastIndex + 1, other: d.home.addr !== addr ? d.home.addr : null });
    }
    return { files, failed };
}
async function restoreBackup(file) {
    const item = ui.found?.list.find(x => x.file === file);
    if (!item) return;
    const same = vault.entries.find(e => e.id === item.id || e.file === item.file);
    if (same && !(await confirmBox(`"${same.name}" 슬롯이 이미 있어요. 백업 내용으로 바꿀까요?`))) return;
    try {
        await vault.restore(item);
        item.listed = true;
        toastr.success(`"${item.name}"을(를) 복구했어요. 💾 목록에서 불러올 수 있어요.`);
    } catch (e) { reportError(e); }
    render(true);
}

// ───────── 🔖 원문 유지 (v0.6.52) ─────────
// A message the user marks in its "…" menu is never hidden by SavePoint, in either hide mode; it is
// still recorded as usual. The mark sits on the message (and on every swipe of it, so a swipe keeps
// it), and is written with the chat file; if that write fails, the mark and the hide state go back.

function setKeep(m, on) {
    m.extra ||= {};
    if (on) m.extra[KEEP_KEY] = 1; else delete m.extra[KEEP_KEY];
    for (const x of Array.isArray(m.swipe_info) ? m.swipe_info : []) {
        if (!x || typeof x !== 'object') continue;
        if (on) { x.extra ||= {}; x.extra[KEEP_KEY] = 1; } else if (x.extra) delete x.extra[KEEP_KEY];
    }
}
const keptCount = () => chat().filter(kept).length;
async function toggleKeep(index) {
    if (!hasChat() || !settings().enabled) return;
    const m = chat()[index];
    if (!m) return;
    const on = !kept(m);
    // v0.7.0-b3d: a 🔖 pressed by hand takes the place of a repair still asked for this message (and of its protection).
    keepAsks.delete(m);
    // v0.6.81: the message's flags and its swipes' marks come back with the change itself (restoreEntry),
    // and only when the write surely failed: one that may be in the file (unconfirmed, kept) stays.
    try {
        await transact(() => { setKeep(m, on); }, { undoable: false, autosave: false, snapshot: true, grow: true });
    } catch (e) { paintKeep(); throw e; }
    paintKeep(); if (ui.open) render(true);
    toastr.info(on ? '🔶 하이드 제외: SavePoint가 이 메시지를 하이드하지 않아요. 기록은 평소처럼 해요.'
        : hideModeOf(settings()) === 'manual' ? '🔶 하이드 제외를 껐어요. 다음에 👻 하이드를 누를 때 함께 숨겨요.' : '🔶 하이드 제외를 껐어요.', 'SavePoint');
}
// A swipe (or a new reply in place) brings that swipe's own extra; a kept message gets its mark back.
// v0.7.0-b3d (b3d design, GPT 1·2차): the mark is put back at the room's turn, not at once. Asked here (the room open, the message not kept,
// a 🔖 left on one of its swipes: the rule as before), it waits as one ask per message (`keepAsks`: the last swipe asked wins until its turn
// starts) and goes to the queue once no reply is being made. Until then the message is kept out of SavePoint's new hides (keepWait), so a
// reply made meanwhile still gets its original. At its turn (keepTurn) everything is looked at again; only the chat file is written (the
// memory file is read only). A stopped room asks nothing, and an ask whose room stopped meanwhile is dropped (not run when it opens again).
const keepAsks = new Map();
// v0.7.0-b3d1 (review of b3d, P2): a room that stopped and could save again (resumed: `다시 확인`, a fit ended, a write confirmed, the chat
// file checked again) drops what was asked before: `keepEra` goes up there, an ask holds only in the era it was made in. A wait for a reply
// (busy) is not a stop and leaves it.
let keepEra = 0;
function resumed() { keepEra++; }
const keepProof = m => Array.isArray(m?.swipe_info) && m.swipe_info.some(x => x?.extra?.[KEEP_KEY]);
// The ask still holds: this room and opening, open; the same message object still in the chat, on the swipe asked, a 🔖 left on a swipe.
function keepPlace(a) {
    const m = a.m;
    return roomKey() === a.key && roomEpoch === a.epoch && a.era === keepEra && gateOpen() && chat().includes(m) && m.swipe_id === a.swipe && keepProof(m);
}
const keepAsked = a => keepPlace(a) && !kept(a.m);
// Kept out of new hides while its ask holds; an ask that no longer holds goes (and its protection with it).
function keepWait(m) {
    const a = keepAsks.get(m);
    if (!a) return false;
    if (a.started ? keepPlace(a) : keepAsked(a)) return true;
    keepAsks.delete(m);
    return false;
}
function repairKeep(index) {
    // v0.7.0-b3b1: not even on the page while the room may not be saved (a stopped room: the mark would wait for a later save).
    if (!gateOpen()) return false;
    const m = chat()[Number(index)];
    if (!m || kept(m) || !keepProof(m)) return false;
    const was = keepAsks.get(m);
    if (was && !was.started && was.key === roomKey() && was.epoch === roomEpoch && was.era === keepEra) { was.swipe = m.swipe_id; return false; }
    const a = { m, key: roomKey(), epoch: roomEpoch, era: keepEra, swipe: m.swipe_id, started: false, queued: false, timer: null };
    keepAsks.set(m, a);
    keepSoon(a, 0);
    // No change on the page now (false: nothing for the caller to hide or show).
    return false;
}
// To the room's queue once no reply is being made (as the background save before b3d waited).
function keepSoon(a, ms) {
    clearTimeout(a.timer);
    a.queued = false;
    a.timer = setTimeout(function go() {
        if (keepAsks.get(a.m) !== a) return;
        if (!keepAsked(a)) { keepAsks.delete(a.m); return; }
        if (mainBusy()) { a.timer = setTimeout(go, 1500); return; }
        a.queued = true;
        const queue = saveQueue(a.key, a.epoch);
        const job = queue.chain.then(() => keepTurn(a));
        queue.chain = job.catch(() => {});
    }, ms);
}
const userHid = x => !!x?.is_system && !x.extra?.[HIDE_KEY];
// The message's 🔖 as the page will send it (the message and every swipe), its SavePoint hide taken away (a hide of the user's own stays),
// as syncHide does for a kept message. What it had is kept to take a refused write back.
function keepApply(m, i) {
    const x = m.extra || {}, has = (o, k) => o && Object.hasOwn(o, k) ? o[k] : undefined;
    const c = { m, keep: has(x, KEEP_KEY), swipes: (Array.isArray(m.swipe_info) ? m.swipe_info : []).map(s => has(s?.extra, KEEP_KEY)),
        sys: !!m.is_system, hide: has(x, HIDE_KEY), held: has(x, HELD_KEY), vis: has(x, VISIBLE_KEY), live: has(x, LIVE_KEY), tok: liveTok.get(m) };
    setKeep(m, true);
    if (m.extra[HIDE_KEY]) { if (m.is_system) setHidden(m, i, false); delete m.extra[HIDE_KEY]; }
    delete m.extra[VISIBLE_KEY]; delete m.extra[HELD_KEY]; dropLive(m);
    c.after = !!m.is_system;
    return c;
}
// Still as this turn left it: kept, hidden or shown as it left it, no SavePoint hide on it.
const keepUntouched = c => kept(c.m) && !!c.m.is_system === c.after && !c.m.extra?.[HIDE_KEY];
// A write shown not to be in the file: the message goes back to what it had, where nothing touched it since.
function keepBack(a, c) {
    if (!c || roomKey() !== a.key || roomEpoch !== a.epoch || !keepUntouched(c)) return;
    const m = c.m, i = chat().indexOf(m);
    if (i < 0) return;
    const put = (o, k, v) => { if (v === undefined) delete o[k]; else o[k] = v; };
    m.extra ||= {};
    put(m.extra, KEEP_KEY, c.keep);
    const info = Array.isArray(m.swipe_info) ? m.swipe_info : [];
    if (info.length === c.swipes.length) info.forEach((s, k) => { if (s && typeof s === 'object') { s.extra ||= {}; put(s.extra, KEEP_KEY, c.swipes[k]); } });
    put(m.extra, HIDE_KEY, c.hide); put(m.extra, HELD_KEY, c.held); put(m.extra, VISIBLE_KEY, c.vis); put(m.extra, LIVE_KEY, c.live);
    if (c.tok !== undefined) liveTok.set(m, c.tok);
    if (c.sys !== !!m.is_system) setHidden(m, i, c.sys);
    paintKeep(); refreshInjection(); render();
}
// Does a message of the chat file still carry the 🔖 (on itself or a swipe)? A 🔖 turned off elsewhere takes them all away (setKeep).
const keepIn = f => kept(f) || keepProof(f);
// v0.7.0-b3d1 (review of b3d, P1): the 🔖 found turned off in the chat file (another tab or device) goes from the page too, the message
// and every swipe, so no later save of this page sends the old one back. Nothing is written.
function keepOff(a) {
    const m = a.m;
    if (roomKey() !== a.key || roomEpoch !== a.epoch || !chat().includes(m) || !(kept(m) || keepProof(m))) return;
    setKeep(m, false);
    paintKeep(); refreshInjection(); render();
}
async function keepTurn(a) {
    const m = a.m, mine = () => keepAsks.get(m) === a;
    if (!mine()) return;
    if (!keepAsked(a)) { keepAsks.delete(m); return; }
    // A reply started while it waited in the queue: back to waiting for it (still asked, still kept out of new hides).
    if (mainBusy()) { keepSoon(a, 1500); return; }
    a.started = true;
    const here = () => mine() && keepPlace(a);
    let c = null, again = false, off = false;
    try {
        await stIdle();
        if (!here()) return;
        // As guardedSave: the memory file is still the one this room last saw (read only), then the chat file.
        const memStill = async () => {
            const still = await homeStill();
            if (!here()) return false;
            if (!still.ok) { console.warn('[SavePoint] 🔖 repair held: the memory file changed or could not be read'); render(); return false; }
            return true;
        };
        if (!(await memStill())) return;
        for (let k = 0; k < 3 && await stIdle(); k++) { if (!here() || !(await memStill())) return; }
        if (!here()) return;
        const pre = await serverCovered();
        if (!here()) return;
        if (pre.ok && pre.released?.length) { render(); return; }
        // A reply being made explains the difference: nothing is blocked; the ask waits for the reply and takes its turn again.
        if (!pre.ok && pre.why === 'busy') { a.started = false; again = true; keepSoon(a, 1500); return; }
        if (!pre.ok) { blockRoom(pre.why, pre.at); warnBlocked(); return; }
        if (kept(m)) return;
        const i = chat().indexOf(m), msgs = pre.messages || [], f = msgs[i];
        // v0.7.0-b3d2 (review of b3d1, P2): the message of the chat file there is this one (keepSame: text, speaker, swipes; SavePoint's
        // marks and hides left out), or nothing is told from it.
        const plain = x => snapshot(null, [x], OWN_KEYS).plain[0];
        const keepSame = x => !!x && plain(x) === plain(m);
        // The 🔖 taken away in the chat file (another tab or device turned it off): nothing on the page, nothing written.
        // v0.7.0-b3d2: taken off the page only when that is this message; another one there writes nothing and leaves the page as it is.
        if (f && !keepIn(f)) { if (keepSame(f)) keepOff(a); return; }
        // A hide of the user's own made elsewhere that the page does not have: not written over.
        if (userHid(f) && !m.is_system) return;
        // The chat file has it already as it would be sent (the same message, kept, no SavePoint hide): the page only.
        const done = !!f && kept(f) && !(f.is_system && f.extra?.[HIDE_KEY]) && plain(f) === plain(m);
        c = keepApply(m, i);
        paintKeep(); refreshInjection(); render();
        if (done) return;
        const written = sendSnap(pre.meta), rev = state()?.rev ?? null, tick = delTick;
        // Right before the request and before every copy sent again: the ask still holds, the page as this turn left it, and the chat file
        // just read (or the turn's read) still has the 🔖 there and no hide of the user's own the page lacks (the content comparison leaves
        // both out).
        // v0.7.0-b3d2 (review of b3d1, P2): the 🔖 is taken off the page (`off`) only from a file read for this check: the turn's read before
        // the first request, the round's read (`file`) before a copy sent again — never the turn's read for a copy sent again (a call with
        // no file there: a message deleted since moves the others) — and only when the message there is this one (keepSame). Anything
        // else that does not hold the 🔖 stops what is sent and leaves the page's 🔖.
        // v0.7.0-b3d3 (review of b3d2, P2): never from a file that is this write's own copy sent last (`own`: it landed after SillyTavern's
        // newer save): a message deleted since moves the others there, and a message of the same text before this one is no 🔖 turned off.
        // Nothing more is sent ('stop', as before) and the page keeps its 🔖; SillyTavern's next save takes the deleted message away.
        const guard = ({ sent, file, own }) => {
            const g = (file ? file.messages : sent ? null : msgs)?.[chat().indexOf(m)];
            if (g && !keepIn(g) && keepSame(g) && !own) off = true;
            const go = here() && keepUntouched(c) && (!g || keepIn(g)) && !(userHid(g) && !m.is_system);
            return go ? true : sent ? 'stop' : false;
        };
        try { await persist(pre.meta, guard, 'user'); }
        catch (e) {
            // Stopped before a copy sent again: what went stays (it may be in the file), nothing more is sent.
            if (e?.fitHeld) { if (roomKey() === a.key && roomEpoch === a.epoch) toastr.warning(KEEP_HELD_TEXT, 'SavePoint', { timeOut: 10000 }); return; }
            if (e?.nothingSent || e?.noTarget || (e?.released || e?.memMoved) && !e.sents?.length) { keepBack(a, c); return; }
            let err = await settleWrite(e, { written, rev, proof: null, pre, key: a.key, epoch: a.epoch, tick });
            if (err === 'revert') { keepBack(a, c); err = e; }
            if (err && roomKey() === a.key && roomEpoch === a.epoch) reportError(err);
        }
    } finally {
        // v0.7.0-b3d1 (review of b3d, P1): the 🔖 the chat file had turned off is taken from the page last, after any taking back (keepBack
        // would put the old 🔖 back otherwise).
        if (off && mine()) keepOff(a);
        if (!again && mine()) keepAsks.delete(m);
    }
}
const KEEP_HELD_TEXT = '🔖를 다시 붙이는 저장 중에 이 메시지나 서버의 🔖·숨김이 바뀌어서 더 보내지 않았어요. 이미 보낸 저장은 그대로예요.';
// v0.6.57: the 🔖 list in the status area — go to a message, turn one off, or turn all off.
function keepListHtml() {
    const rows = chat().map((m, i) => kept(m) ? i : -1).filter(i => i >= 0);
    return `<div class="sp-keeplist"><div class="sp-scroll">${rows.map(i => {
        const m = chat()[i], t = String(msgText(m) ?? "").trim().replace(/\s+/g, ' ');
        return `<div class="sp-keep-row"><span class="grow"><b>#${i}</b> ${esc(speaker(m))}: <span class="sp-dim">${esc(t.length > 60 ? t.slice(0, 60) + '…' : t)}</span></span>${btn('keep-go', String(i), '이동', '채팅에서 이 메시지로 가요')}${btn('keep-off', String(i), '해제', '하이드 제외 끄기')}</div>`;
    }).join('')}</div>${rows.length > 1 ? `<div class="sp-row sp-keep-foot">${btn('keep-off-all', '', `모두 해제 (${rows.length})`)}</div>` : ''}</div>`;
}
function goToMessage(i) {
    const el = typeof document !== 'undefined' && document.querySelector(`#chat .mes[mesid="${i}"]`);
    if (!el) return toastr.info(`#${i}은 지금 채팅 화면에 불러오지 않은 메시지예요. 위로 올려서 불러온 뒤 다시 눌러 주세요.`, 'SavePoint');
    closeWindow();
    el.scrollIntoView?.({ block: 'center' });
    el.classList.add('sp-focus'); setTimeout(() => el.classList.remove('sp-focus'), 1800);
}
async function keepOffAll() {
    if (!hasChat() || !settings().enabled) return;
    const list = chat().filter(kept);
    if (!list.length) return;
    if (!(await confirmHere(`🔶 하이드 제외 ${list.length}개를 모두 해제할까요? ${hideModeOf(settings()) === 'manual' ? '다음에 👻 하이드를 누를 때 함께 숨겨요.' : '저장된 원문은 바로 하이드돼요.'}`,
        () => chat().filter(kept).length === list.length && list.every(kept)))) return;
    try {
        await transact(() => { for (const m of list) setKeep(m, false); }, { undoable: false, autosave: false, snapshot: true, grow: true });
    } catch (e) { paintKeep(); render(); throw e; }
    paintKeep(); ui.keepList = false; render(true);
    toastr.info(`🔶 하이드 제외 ${list.length}개를 해제했어요.`, 'SavePoint');
}
const KEEP_BUTTON = '<div class="mes_button sp-keep-btn interactable" role="button" tabindex="0" title="🔶 하이드 제외 (SavePoint가 하이드하지 않기)">🔶</div>';
// The "…" menu button (on the message template for new messages, and on those already shown) and
// the small 🔖 beside the name of each kept message.
function paintKeep() {
    if (typeof document === 'undefined' || !globalThis.$) return;
    const on = settings().enabled;
    for (const host of [...document.querySelectorAll('#message_template .extraMesButtons, #chat .mes .extraMesButtons')]) {
        const b = host.querySelector('.sp-keep-btn');
        if (!on) { b?.remove(); continue; }
        if (!b) host.insertAdjacentHTML('afterbegin', KEEP_BUTTON);
    }
    const list = chat();
    for (const el of [...document.querySelectorAll('#chat .mes[mesid]')]) {
        const m = list[Number(el.getAttribute('mesid'))], k = on && kept(m);
        const b = el.querySelector('.sp-keep-btn');
        if (b) { b.classList.toggle('sp-on', k); b.title = k ? '🔶 하이드 제외 끄기' : '🔶 하이드 제외 (SavePoint가 하이드하지 않기)'; }
        let mark = el.querySelector('.sp-keep-mark');
        if (k && !mark) {
            const name = el.querySelector('.name_text') || el.querySelector('.ch_name');
            mark = document.createElement('span'); mark.className = 'sp-keep-mark'; mark.title = '하이드 제외 · SavePoint가 하이드하지 않아요 (직접 숨기는 건 막지 않아요)'; mark.textContent = '🔶';
            if (name) name.insertAdjacentElement('afterend', mark); else el.prepend(mark);
        } else if (!k && mark) mark.remove();
    }
}
let keepPaintTimer = null;
function paintKeepSoon() { clearTimeout(keepPaintTimer); keepPaintTimer = setTimeout(paintKeep, 30); }

// ───────── small helpers ─────────

function esc(t) { return String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function reportError(e) {
    // v0.7.0-b1h (review of b1g, P3): another memory linked during a change (Relinked) is a notice, not an error.
    if (e?.name === 'Relinked') { toastr.info(e.message, 'SavePoint', { timeOut: 8000 }); return; }
    console.error('[SavePoint]', e); toastr.error(errorText(e), 'SavePoint');
}
async function askText(title, value = '') {
    const c = ctx();
    const r = await c.callGenericPopup(esc(title), c.POPUP_TYPE.INPUT, value);
    return typeof r === 'string' ? r.trim() : '';
}
// v0.6.56: a question about this room's memory. `false` when it was declined, or when the room, the
// room's state or what the question was about (`still()`) changed while it was open — then nothing is
// done and the person is told to press again.
async function confirmHere(text, still = () => true) {
    const at = { key: roomKey(), epoch: roomEpoch, st: state() };
    if (!(await confirmBox(text))) return false;
    if (roomKey() !== at.key || roomEpoch !== at.epoch || state() !== at.st || !still()) {
        toastr.info('확인하는 사이 채팅방이나 기억이 바뀌어서 하지 않았어요. 다시 눌러 주세요.', 'SavePoint');
        return false;
    }
    return true;
}
async function confirmBox(text) {
    const c = ctx();
    // Without SillyTavern's popup (an old version or a bare page) the browser's own question is used.
    if (typeof c.callGenericPopup !== 'function' || !c.POPUP_TYPE) return typeof globalThis.confirm === 'function' ? !!globalThis.confirm(text) : true;
    return !!(await c.callGenericPopup(esc(text), c.POPUP_TYPE.CONFIRM));
}
const fmtDate = ts => { try { return new Date(ts).toLocaleString(); } catch { return ''; } };
const showKo = () => !!settings().showKo;
function langButton(st, busy) {
    // v0.6.38: in Korean view the main button always goes back to the original; filling missing
    // translations is a small separate button next to it (a failed or partial translation used to
    // leave only "번역 N", with no way back to the original inside the window).
    // v0.6.55: no "+N"; the button is lit while the Korean view is on. Missing translations are filled
    // when the Korean view is turned on (and from the 🧿 / settings as before).
    const missing = showKo() && st && hasMemory(st.mem) ? translationTargets(st.mem).length : 0;
    const main = showKo()
        ? btn('lang', '', '🌐 원문', `영어 원문 보기로 바꿔요${missing ? ` · 한국어 보기가 없는 항목 ${missing}개는 원문으로 보여요` : ''}`, 'sp-langbtn sp-on')
        : btn('lang', '', '🌐 번역', '한국어 보기로 바꿔요 (번역이 없는 항목은 번역해요)', 'sp-langbtn' + (busy ? ' sp-disabled' : ''));
    return `<span class="sp-langwrap">${main}</span>`;
}
const T = (en, ko) => (showKo() && ko ? ko : en);

// ───────── UI ─────────

// v0.6.38: each room keeps the tab it was left on (in this page session). The "first tab" setting
// applies only to a room seen for the first time; render() records the tab of the room on screen.
function restoreRoomTab() {
    if (!hasChat()) return;
    ui.roomTabs ||= new Map();
    ui.tab = ui.roomTabs.get(roomKey()) || (settings().firstTab in FIRST_TABS ? settings().firstTab : 'main');
    ui.roomTabs.set(roomKey(), ui.tab); ui.tabRoom = roomKey();
}
function openWindow() {
    if (!$('#sp_overlay').length) $('body').append('<div id="sp_overlay" class="sp-overlay"><div class="sp-window"></div></div>');
    restoreRoomTab();
    ui.open = true;
    $('#sp_overlay').css('display', 'flex');
    render(true);
}
function closeWindow() { tabResizeObserver?.disconnect(); ui.open = false; ui.edit = null; ui.checkEdit = null; ui.revealFailure = false; $('#sp_overlay').hide(); updateSaveBanner(); }

// Checks one excerpt against its message and builds the queue item. The excerpt may come from the
// original or, when a translator shows a translation instead, from that on-screen translation.
function prepareLoot(index, excerpt, note = '', source = {}) {
    const message = chat()[index];
    if (source.room && source.room !== roomKey() || source.hash && source.hash !== fingerprint(message))
        throw new Error(`#${index}: 창을 연 뒤 원문이나 방이 바뀌었어요. 창을 닫고 다시 루팅해 주세요.`);
    if (!eligible(message) || message.is_user) throw new Error(`#${index}은(는) 담을 수 있는 AI 답변이 아니에요.`);
    const pick = (full, raw) => {
        let quote = String(raw || '').trim();
        if (!quote || !full) return '';
        if (full.includes(quote)) return quote;
        const match = findQuote(full, quote);
        return match ? full.slice(match.start, match.end) : '';
    };
    const full = msgText(message), shown = viewText(message);
    let quote = pick(full, excerpt), view = false;
    if (!quote && shown) { quote = pick(shown, excerpt); view = !!quote; }
    if (!quote) throw new Error(`#${index}: 원문이나 화면의 번역문에서 이 구절을 찾지 못했어요. 이어진 구절인지 확인하고, 아주 짧다면 주변 문장까지 조금 더 넓게 선택해 주세요.`);
    return { id: newId(), room: roomKey(), msg: index, text: quote, note: String(note || '').trim(),
        hash: fingerprint(message), at: Date.now(), ...(view ? { view: true, viewHash: viewHash(message) } : {}) };
}
async function addLootItems(items) {
    if (!hasChat() || ui.run) throw new Error('기록이 끝난 뒤 루팅해 주세요.');
    let added = 0;
    // v0.6.60: the room's state is taken at the change's turn (before the room is confirmed it is only a copy).
    await transact(() => {
        const st = ensureState();
        st.lootQueue ||= [];
        for (const item of items) {
            if (st.lootQueue.some(x => x.room === item.room && x.msg === item.msg && x.text === item.text && x.hash === item.hash && x.note === item.note)) continue;
            st.lootQueue.push(item); added++;
        }
        if (!added) return false;
    }, { undoable: false, autosave: false });
    return added;
}
async function addLoot(index, excerpt, note = '', source = {}) {
    if (!hasChat() || ui.run) throw new Error('기록이 끝난 뒤 루팅해 주세요.');
    return addLootItems([prepareLoot(index, excerpt, note, source)]);
}
const lootable = m => eligible(m) && !m.is_user;
function nearLootable(from, step) {
    for (let i = from; i >= 0 && i < chat().length; i += step) if (lootable(chat()[i])) return i;
    return -1;
}
// parts: [{ index, text }] from a selection. With a selection the dialog has two tabs: the selected
// passages (one item per message) and the whole reply, starting at the selected message. Without one
// it opens on the whole latest AI reply. ◀ ▶ step through AI replies. The dialog wears the status
// window's theme. Submitting takes what the open tab shows.
function openLootDialog(parts = null) {
    if (ui.run || mainBusy()) { toastr.info('진행 중인 생성이나 기록이 끝난 뒤 루팅해 주세요.'); return; }
    if (!hasChat()) { toastr.warning('채팅방을 먼저 열어 주세요.'); return; }
    if (typeof parts === 'number') parts = [{ index: parts, text: '' }];
    const picked = (Array.isArray(parts) ? parts : []).filter(p => lootable(chat()[p.index]) && String(p.text || '').trim());
    if (Array.isArray(parts) && parts.length && !picked.length) { toastr.info('선택한 구절이 AI 답변에 없어요. AI 답변에서 골라 주세요.'); return; }
    const start = picked.length ? picked[0].index : nearLootable(chat().length - 1, -1);
    if (start < 0) { toastr.info('담을 AI 답변이 없어요.'); return; }
    document.querySelector('#sp_loot_dialog')?.remove();
    const source = i => ({ room: roomKey(), hash: fingerprint(chat()[i]) });
    const full = i => msgText(chat()[i]);
    // v0.7.5-a20: a reply shown through a translator opens on the translation, with a switch to the original.
    // Each side keeps its own edits; submitting takes the side on screen (prepareLoot accepts either).
    const pickWhole = i => { const view = viewText(chat()[i]); return { index: i, text: view || full(i), sides: view ? { view, orig: full(i) } : null, side: view ? 'view' : 'orig', source: source(i) }; };
    const rows = t => Math.min(9, Math.max(2, Math.ceil(t.length / 32) + 1));
    const sel = picked.map(p => ({ index: p.index, text: p.text.trim(), source: source(p.index) }));
    const whole = pickWhole(start);
    let tab = sel.length ? 'sel' : 'full';
    const theme = settings().theme in THEMES ? settings().theme : 'jrpg';
    const dialog = document.createElement('dialog');
    dialog.id = 'sp_loot_dialog'; dialog.className = 'sp-loot-dialog sp-window';
    dialog.setAttribute('data-theme', theme);
    const selHtml = () => `<p class="sp-dim">${sel.length > 1 ? `선택이 메시지 ${sel.length}개에 걸쳐 있어서 메시지별로 나눠 담아요.` : '선택한 구절을 담아요. 고쳐서 담을 수도 있어요.'}</p>` +
        sel.map((b, k) => `<div class="sp-loot-part"><div class="sp-loot-head"><b>#${b.index}</b></div>
            <textarea name="excerpt" data-k="${k}" rows="${rows(b.text)}" required>${esc(b.text)}</textarea></div>`).join('');
    const fullHtml = () => `<p class="sp-dim">${!whole.sides ? (sel.length ? '선택한 메시지의 원문 전체예요.' : '가장 최근 AI 답변이에요.')
            : whole.side === 'view' ? '화면에 보이는 번역문이에요. [원문]으로 바꿔 볼 수 있어요.' : '번역 전 원문이에요.'} ◀ ▶로 다른 답변을 고르거나, 필요한 부분만 남겨 주세요.</p>
        <div class="sp-loot-part"><div class="sp-loot-head"><b>#${whole.index}</b>${whole.sides ? `<span class="sp-loot-side">
        <button type="button" class="sp-btn sp-mini${whole.side === 'view' ? ' sp-primary' : ''}" data-side="view" aria-pressed="${whole.side === 'view'}">번역문</button><button type="button" class="sp-btn sp-mini${whole.side === 'orig' ? ' sp-primary' : ''}" data-side="orig" aria-pressed="${whole.side === 'orig'}">원문</button></span>` : ''}<span class="sp-loot-nav">
        <button type="button" class="sp-btn sp-mini sp-loot-prev" title="이전 AI 답변">◀</button><button type="button" class="sp-btn sp-mini sp-loot-next" title="다음 AI 답변">▶</button></span></div>
        <textarea name="excerpt" data-k="full" rows="9" required>${esc(whole.text)}</textarea></div>`;
    dialog.innerHTML = `<form><div class="sp-loot-title">💎 루팅</div>
        ${sel.length ? `<div class="sp-tabs sp-loot-tabs"><button type="button" class="sp-tab" data-tab="sel">선택한 구절 <em>${sel.length}</em></button><button type="button" class="sp-tab" data-tab="full">답변 전체</button></div>` : ''}
        <div class="sp-loot-body"></div>
        <label class="sp-loot-note">메모 (선택)<input name="note" type="text" placeholder="왜 중요한지 적어 주세요"></label>
        <p class="sp-dim sp-loot-hint">다음 세이브 때 반영해요.</p>
        <p class="sp-loot-error" role="alert"></p><div class="sp-loot-actions"><button type="button" class="sp-btn sp-loot-cancel">취소</button><button type="submit" class="sp-btn sp-primary">⏳ 대기열에 담기</button></div></form>`;
    const body = dialog.querySelector('.sp-loot-body');
    const draw = () => {
        body.innerHTML = tab === 'sel' ? selHtml() : fullHtml();
        dialog.querySelectorAll('.sp-loot-tabs .sp-tab').forEach(t => t.classList.toggle('sp-active', t.getAttribute('data-tab') === tab));
        body.querySelectorAll('textarea').forEach(t => {
            t.oninput = () => {
                const k = t.getAttribute('data-k');
                if (k !== 'full') { sel[Number(k)].text = t.value; return; }
                whole.text = t.value; if (whole.sides) whole.sides[whole.side] = t.value;
            };
        });
        body.querySelectorAll('.sp-loot-side [data-side]').forEach(b => {
            b.onclick = () => { const side = b.getAttribute('data-side'); if (side === whole.side) return; whole.side = side; whole.text = whole.sides[side]; draw(); };
        });
        const go = step => () => {
            const i = nearLootable(whole.index + step, step);
            if (i < 0) return;
            Object.assign(whole, pickWhole(i)); draw();
        };
        const prev = body.querySelector('.sp-loot-prev'), next = body.querySelector('.sp-loot-next');
        if (prev) { prev.onclick = go(-1); next.onclick = go(1); }
    };
    dialog.querySelectorAll('.sp-loot-tabs .sp-tab').forEach(t => { t.onclick = () => { tab = t.getAttribute('data-tab'); draw(); }; });
    draw();
    dialog.querySelector('.sp-loot-cancel').onclick = () => dialog.close();
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.querySelector('form').onsubmit = async e => {
        e.preventDefault();
        const submit = dialog.querySelector('[type=submit]'); submit.disabled = true;
        try {
            const note = dialog.querySelector('[name=note]').value;
            const items = (tab === 'sel' ? sel : [whole]).map(b => prepareLoot(b.index, b.text, note, b.source));
            const added = await addLootItems(items);
            dialog.close();
            const n = state().lootQueue?.length || 0;
            toastr.success(added ? `⏳ 대기열에 담았어요 (${n}개)` : '이미 대기열에 있는 구절이에요.', 'SavePoint', { timeOut: 2000 });
        } catch (err) { dialog.querySelector('.sp-loot-error').textContent = errorText(err); submit.disabled = false; }
    };
    document.body.append(dialog); dialog.showModal();
}
// ───────── 💎 in the chat bar ─────────
// One button next to the extensions wand. With text selected in AI replies it opens the looting
// form with that selection (split per message); without a selection, with the latest reply.
// Selections are remembered, because on phones tapping a button can clear the selection first.
let lootSelection = null;   // { parts, clearedAt }
function selectionParts() {
    const sel = globalThis.getSelection?.();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const box = document.getElementById('chat');
    if (!box || !(box.contains(sel.anchorNode) || box.contains(sel.focusNode))) return null;
    const parts = [];
    for (let r = 0; r < sel.rangeCount; r++) {
        const range = sel.getRangeAt(r);
        for (const el of box.querySelectorAll('.mes[mesid] .mes_text')) {
            if (!range.intersectsNode(el)) continue;
            const sub = document.createRange();
            sub.selectNodeContents(el);
            if (range.compareBoundaryPoints(Range.START_TO_START, sub) > 0) sub.setStart(range.startContainer, range.startOffset);
            if (range.compareBoundaryPoints(Range.END_TO_END, sub) < 0) sub.setEnd(range.endContainer, range.endOffset);
            const text = sub.toString().trim();
            if (text) parts.push({ index: Number(el.closest('.mes').getAttribute('mesid')), text });
        }
    }
    return parts.length ? parts.sort((x, y) => x.index - y.index) : null;
}
function trackSelection() {
    const parts = selectionParts();
    if (parts) lootSelection = { parts, clearedAt: 0 };
    else if (lootSelection && !lootSelection.clearedAt) lootSelection.clearedAt = Date.now();
}
function lootFromBar() {
    const now = selectionParts();
    const recent = lootSelection && (!lootSelection.clearedAt || Date.now() - lootSelection.clearedAt < 1500) ? lootSelection.parts : null;
    const parts = now || recent;
    lootSelection = null;
    openLootDialog(parts);
    if (parts) globalThis.getSelection?.()?.removeAllRanges?.();
}
function installLootBar() {
    if (typeof document === 'undefined' || !document.getElementById) return;
    let button = document.getElementById('sp_loot_bar');
    if (!settings().enabled) { button?.remove(); return; }
    const host = document.getElementById('leftSendForm') || document.getElementById('send_form');
    if (!host) return;
    if (!button) {
        button = document.createElement('div');
        button.id = 'sp_loot_bar'; button.className = 'sp-loot-bar interactable';
        button.textContent = '💎';
        button.title = '💎 루팅 · 드래그한 구절이 있으면 그 구절, 없으면 최근 AI 답변'; button.setAttribute('aria-label', '💎 루팅');
        button.setAttribute('role', 'button'); button.tabIndex = 0;
        // Keep the text selection when the button is pressed.
        button.addEventListener('pointerdown', e => e.preventDefault());
        button.addEventListener('mousedown', e => e.preventDefault());
        button.onclick = e => { e.preventDefault(); e.stopPropagation(); lootFromBar(); };
        button.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); lootFromBar(); } };
    }
    const wand = document.getElementById('extensionsMenuButton');
    if (wand && host.contains(wand)) {
        // SillyTavern orders the wand with flex order; DOM placement alone puts 💎 first.
        button.style.order = globalThis.getComputedStyle(wand).order;
        if (wand.nextElementSibling !== button) wand.insertAdjacentElement('afterend', button);
    } else if (button.parentElement !== host) host.append(button);
}
// What happens to a queued item next, by its state. Automatic retry is promised only where it happens.
function lootNextStep(st, item, changed) {
    if (!item.error && !changed) return '';
    if (item.room !== roomKey()) return '<div class="sp-dim">다른 방에서 담은 항목이라 이 방에서는 반영하지 않아요. 필요 없으면 삭제해 주세요.</div>';
    if (changed) return '<div class="sp-dim">원문이 담을 때와 달라져서 자동으로 반영하지 않아요. 바뀐 원문을 확인하고 💎로 다시 담은 뒤 이 항목을 삭제해 주세요.</div>';
    if (item.msg > st.lastIndex) return `<div class="sp-dim">아직 기록되지 않은 메시지예요. 다음 퀵세이브·체크포인트 때 함께 보내요. ${btn('run', '', '⏺ 퀵세이브로 반영', '', ui.run ? 'sp-disabled' : '')}</div>`;
    if (!lootTarget(st.mem, item.msg)) return '<div class="sp-dim">이 메시지가 들어간 장면이 없어서 반영할 수 없어요. 삭제해 주세요.</div>';
    return `<div class="sp-dim">다음 세이브 때 저널 보충으로 다시 시도해요. 지금 바로 하려면 ${btn('loot-retry', item.id, '↻ 다시 반영', '이 항목만 해당 장면 저널에 보충해요 (현재 상태는 바꾸지 않아요)', ui.run ? 'sp-disabled' : '')}</div>`;
}
// One failed item, on demand: journal supplement only, never the current state. Removed from the
// queue only after the memory is saved; the run blocks a second click.
async function retryLoot(id) {
    if (ui.run) { toastr.info('이미 기록 중이에요.'); return; }
    let st = state(); if (!st) return;
    let item = (st.lootQueue || []).find(x => x.id === id); if (!item) return;
    // v0.6.59: the source check below can change the room's memory: only in a confirmed room.
    const key = roomKey(), epoch = roomEpoch;
    const ready = (gateOpen() || await roomReady()) && await queueIdle();
    if (roomKey() !== key || roomEpoch !== epoch || ui.run) return;
    if (!ready) { toastr.warning(gateMessage(), 'SavePoint', { timeOut: 10000 }); return; }
    // v0.7.0-a2 (review P2-2): on the page's own memory (a tidied copy is written first).
    // A copy that became the page's memory (its tidy-up written meanwhile) is the same memory line; anything else is not.
    const cur = state();
    if (!cur || (cur !== st && (!st.line || cur.line !== st.line))) return;
    if (cur !== st || st !== pageMem()) {
        st = await pageState('루팅 다시 반영을');
        if (!st || roomKey() !== key || roomEpoch !== epoch || ui.run) return;
        item = (st.lootQueue || []).find(x => x.id === id); if (!item) return;
    }
    if (!(await reconcileNow())) { render(); toastr.warning('예전 원문이 바뀌었어요. 창 위쪽 안내에서 먼저 처리해 주세요.'); return; }
    if (roomKey() !== key || roomEpoch !== epoch || state() !== st || ui.run) return;
    if (lootStatus(item, roomKey(), chat(), fingerprint, viewHash) || item.msg > st.lastIndex || !lootTarget(st.mem, item.msg)) { render(true); return; }
    if (!settings().profileId && mainBusy()) { toastr.info('본편 생성이 끝난 뒤 눌러 주세요.'); return; }
    const run = newRun(st, chat().length - 1, 'other');
    let result = { saved: 0, failed: 0 };
    try {
        ui.progress = '루팅한 기억 다시 반영'; render();
        result = await supplementLoot(run, [item], checkpoint(st));
        if (result.saved && !result.failed) toastr.success('루팅한 구절을 저널에 반영했어요.', 'SavePoint');
        else toastr.warning(`⚠ 다시 반영하지 못했어요.${lootFailNote(state() || st)}`, 'SavePoint', { timeOut: 10000 });
    } catch (e) {
        if (!(e instanceof Cancelled)) { console.error('[SavePoint]', e); toastr.error(errorText(e), 'SavePoint'); }
    } finally {
        endRun(run);
        if (result.saved && run.key === roomKey()) autosave(state());
    }
}
function lootFailNote(st) {
    const first = lootShown(st).find(x => x.error?.startsWith('반영 실패'));
    return first ? ` (${first.error.replace(/^반영 실패 · /, '')})` : '';
}
function sceneTimeGaps(s) {
    return s.segs.filter(g => g.time).flatMap(g => [...(g.time.start?.certainty === 'unconfirmed' ? [{ g, edge: 'start' }] : []),
        ...(g.time.end?.certainty === 'unconfirmed' && g.time.start?.certainty !== 'unconfirmed' ? [{ g, edge: 'end' }] : [])]);
}
// ───────── 💠 메인 (STATUS) ─────────
// A screen-only summary of what is already saved: nothing is injected or collected from here.
// Everything is "as of the last record", which the first line says.
const firstSentenceKo = t => (String(t || '').match(/^.*?[.!?。](\s|$)/)?.[0] || String(t || '')).trim();
// v0.6.53: what one save run changed, for the result banner and the NEW badges of 💠 메인 (the same
// numbers in both). From the run's history, first "before" and last "after" per record, so a record
// changed in several parts of one run counts once, and one changed and changed back not at all.
// 🎒 = items changed (added, updated, gone, deleted), one per item; 👥 = people whose relation or
// condition changed, plus new people, one per person; quests = added, or whose status or tracking
// changed. NEW stays until the next save that records something.
// v0.6.54: what a record says, without bookkeeping (evidence, order, translation, when it was boxed),
// so an update that repeats the same thing, or a change undone in the same run, is not NEW.
const BOOKKEEPING = new Set(['src', 'msgs', 'seq', 'ko', 'koText', 'koOutline', 'oldEvidence', 'storedUpdated', 'questEvents', 'returnNotice']);
function contentOf(r) {
    if (!r || typeof r !== 'object') return r ?? null;
    const out = {};
    for (const k of Object.keys(r).sort()) {
        if (BOOKKEEPING.has(k)) continue;
        out[k] = k === 'stored' && r.stored ? { by: r.stored.by, reason: r.stored.reason ?? null, lock: !!r.stored.lock } : r[k];
    }
    return out;
}
function runChanges(st, runId = st?.lastRecord?.run) {
    if (!st || !runId) return null;
    const runs = (st.history || []).filter(h => h.run === runId);
    if (!runs.length) return null;
    const first = new Map(), last = new Map();
    for (const h of runs) for (const c of h.diff.changes) { const k = `${c.kind}:${c.id}`; if (!first.has(k)) first.set(k, c.before); last.set(k, c.after); }
    const items = new Set(), people = new Set(), records = new Set(), quests = new Set();
    for (const [k, after] of last) {
        const before = first.get(k), kind = k.split(':')[0];
        if (JSON.stringify(contentOf(before)) === JSON.stringify(contentOf(after))) continue;
        if (kind === 'entities') { if (!before && after?.type === 'person') people.add(after.id); continue; }
        if (kind !== 'records') continue;
        const r = after || before;
        if (r.type === 'item') { items.add(r.entity || r.id); if (after) records.add(after.id); }
        else if (r.type === 'party') { people.add(r.entity || r.id); if (after) records.add(after.id); }
        else if (r.type === 'quest' && after && (!before || before.status !== after.status || before.track !== after.track)) quests.add(after.id);
    }
    return { items, people, records, quests };
}
// The second line of a save's result: `NEW 🎒 2 · 👥 1 · ❗ 수락 대기 1 · 완료 1`; '' when nothing changed.
function saveNews(st, runId, qn) {
    const c = st?.lastRecord?.run === runId ? runChanges(st, runId) : null;
    const parts = [];
    if (c?.items.size) parts.push(`🎒 ${c.items.size}`);
    if (c?.people.size) parts.push(`👥 ${c.people.size}`);
    const q = qn ? [qn.found && `수락 대기 ${qn.found}`, qn.added && `자동 수락 ${qn.added}`, qn.done && `완료 ${qn.done}`, qn.failed && `실패 ${qn.failed}`].filter(Boolean) : [];
    if (q.length) parts.push(`❗ ${q.join(' · ')}`);
    return parts.length ? `NEW ${parts.join(' · ')}` : '';
}
const newBadge = '<span class="sp-new" title="마지막 저장에서 새로 생기거나 바뀜">NEW</span>';
function recentChanges(st) {
    const lr = st.lastRecord;
    if (!lr?.run) return null;
    const runs = (st.history || []).filter(h => h.run === lr.run);
    if (!runs.length) return null;
    const first = new Map(), last = new Map();
    for (const h of runs) for (const c of h.diff.changes) { const k = `${c.kind}:${c.id}`; if (!first.has(k)) first.set(k, c.before); last.set(k, c.after); }
    const mem = st.mem, lines = [];
    const rec = r => `${r.type === 'quest' ? (KIND_KO[r.kind] || '퀘스트') + ' ' : r.type === 'item' ? (entityName(mem, r.entity) || '아이템') + ': ' : r.type === 'party' ? (entityName(mem, r.entity) || '') + ' ' + (r.aspect === 'condition' ? '상태' : '관계') + ': ' : ''}${T(r.text, r.ko)}`;
    for (const [k, after] of last) {
        const before = first.get(k), kind = k.split(':')[0];
        if (kind === 'scenes') {
            if (!before && after) lines.push(['add', `새 장면 ${T(after.title, after.koTitle)}`]);
            else if (after) lines.push(['mod', `장면 이어 기록 ${T(after.title, after.koTitle)}`]);
        } else if (kind === 'entities') {
            if (!before && after?.type === 'person') lines.push(['add', `새 인물 ${after.name}`]);
        } else if (kind === 'records') {
            if (!before && after) lines.push(['add', rec(after)]);
            else if (before && !after) lines.push(['del', rec(before)]);
            else if (after?.type === 'item' && after.gone && !before.gone) lines.push(['del', `${entityName(mem, after.entity) || '아이템'} (${T(after.text, after.ko)} → 📦)`]);
            else if (after?.type === 'quest' && after.status !== before.status) lines.push([after.status === 'open' ? 'mod' : 'done', `${KIND_KO[after.kind] || '퀘스트'} ${after.status === 'done' ? '완료' : after.status === 'failed' ? '실패' : '다시 진행'}: ${T(after.text, after.ko)}`]);
            else if (after) lines.push(['mod', rec(after)]);
        }
    }
    return { lr, lines };
}
function mainHtml(st) {
    const mem = st.mem;
    // v0.6.53: NEW on what the last save added or changed (the same set as the result banner).
    const fresh = runChanges(st) || { items: new Set(), people: new Set(), records: new Set(), quests: new Set() };
    const pending = pendingCount();
    const time = storyTimeContext(mem, 'ko');
    const go = (tab, label) => `<button class="sp-st-more" data-act="tab" data-id="${tab}">${label} ›</button>`;
    const head = (title, tab, label, extra = '') => `<div class="sp-st-h"><span>${title}</span>${extra}${tab ? go(tab, label) : ''}</div>`;
    const basis = `<div class="sp-st-title">STATUS</div><div class="sp-st-basis">${Number.isInteger(st.lastIndex) && st.lastIndex >= 0 ? `마지막 저장 기준 <b>#${st.lastIndex}</b>` : '아직 저장 전이에요'}${time ? ` · 이야기 시간 ${esc(time)}` : ''}${pending ? ` · 미저장 <b>${pending}</b>개 — 그 뒤 대화는 아직 반영 전이에요` : ' · 미저장 없음'}</div>`;
    // Alerts: only what needs a decision.
    const queue = lootShown(st);
    const returns = returnNotices(st);
    const found = foundQuests(mem);
    const alerts = [
        queue.length ? `<details class="sp-st-alert ${queue.some(x => x.error) ? 'warn' : ''}" data-group="main-queue" ${ui.savesOpen.get('main-queue') || ui.focus === 'main-queue' ? 'open' : ''}><summary>${queue.some(x => x.error) ? '<span class="sp-st-dot"></span>' : ''}<span class="grow"><b>⏳ 대기열 ${queue.length}</b> · 다음 세이브에 반영</span><span class="sp-dim">▾</span></summary>${queueHtml(st)}</details>` : '',
        found.length ? `<details class="sp-st-alert" data-group="main-quests" ${ui.savesOpen.get('main-quests') ? 'open' : ''}><summary><span class="grow"><b>❗ 발견한 퀘스트 ${found.length}</b> · 근거를 보고 수락·거절</span><span class="sp-dim">▾</span></summary><div class="sp-qcands">${found.map(q => questCandidate(st, q)).join('')}</div></details>` : '',
        ...returns.map(r => `<div class="sp-st-alert"><span>📦</span><span class="grow"><b>${esc(entityName(mem, r.entity) || '?')}</b> — ${esc(T(r.text, r.ko))}</span>${btn('item-unstore', r.id, '꺼내기')}${btn('item-keep', r.id, '그대로 두기')}</div>`),
    ].filter(Boolean);
    // Scene: the last recorded one.
    const sc = openScene(mem) || mem.scenes.at(-1);
    let scene = '';
    if (sc) {
        const no = mem.scenes.indexOf(sc) + 1, segs = sc.segs.filter(g => g.outline);
        const firstS = segs[0] ? firstSentenceKo(T(segs[0].outline, segs[0].koOutline)) : '';
        const lastS = segs.length > 1 ? firstSentenceKo(T(segs.at(-1).outline, segs.at(-1).koOutline)) : '';
        const short = [firstS, lastS && lastS !== firstS ? lastS : ''].filter(Boolean).join(' … ');
        const range = sceneTimeRange(sc, mem.timeAnchors, 'ko');
        scene = `<div class="sp-st-hero" data-act="tl-goto" data-id="${esc(`${sc.id}|${sc.segs.at(-1)?.id || ''}`)}" title="저널에서 보기"><div class="k">SCENE ${String(no).padStart(2, '0')} · ${sc.status === 'open' ? '진행 중' : '끝남'}</div>
            <div class="t">${esc(T(sc.title, sc.koTitle))}</div>
            <div class="m">${sc.where ? `<span>📍 ${esc(sc.where)}</span>` : ''}${range ? `<span>📅 ${esc(range)}</span>` : ''}</div>
            ${short ? `<div class="sp-st-out">${esc(short)}</div>` : ''}</div>`;
    }
    // Open threads, the most pressing first.
    const rank = q => { const d = dueStatus(mem, q); return d?.kind === 'past' ? 0 : d?.kind === 'today' ? 1 : d?.kind === 'left' ? 2 + (d.left || 0) / 1000 : 3; };
    const open = mem.records.filter(r => r.type === 'quest' && r.status === 'open' && !r.track).sort((a, b) => rank(a) - rank(b));
    const quests = open.length ? head(`❗ 진행 중 ${open.length}`, 'quests', '퀘스트') + open.slice(0, 5).map(q => {
        const d = dueStatus(mem, q), hot = d && ['past', 'today'].includes(d.kind);
        return `<div class="sp-st-q ${hot ? 'urgent' : ''}" data-act="tl-quest" data-id="${esc(q.id)}"><span class="kind">${KIND_KO[q.kind] || q.kind}</span>${fresh.quests.has(q.id) ? newBadge : ''}<span class="txt">${roleText(mem, q) ? `<b class="sp-role">${esc(roleText(mem, q))}</b> ` : ''}${esc(T(q.text, q.ko))}</span>${q.due ? `<span class="due ${hot ? 'hot' : ''}">${esc(formatDue(mem, q, 'ko'))}</span>` : ''}</div>`;
    }).join('') + (open.length > 5 ? `<div class="sp-st-sub">${open.length - 5}개 더</div>` : '') : '';
    // People in the last recorded scene (and the open one), excluding nobody: standby is about injection.
    const present = [...new Set([...(openScene(mem)?.who || []), ...(sc?.who || [])])].map(id => mem.entities.find(e => e.id === id)).filter(e => e?.type === 'person');
    const newest = (id, aspect) => newestParty(mem, id, aspect);
    const people = present.length ? head('👥 현재 파티', 'party', '파티') + `<div class="sp-st-grid">${present.map(e => {
        const c = newest(e.id, 'condition'), r = newest(e.id, 'relation');
        const more = mem.records.filter(x => x.type === 'party' && x.entity === e.id).length - (c ? 1 : 0) - (r ? 1 : 0);
        // v0.6.39: state and relation are clamped; tapping the card shows them in full.
        const full = ui.savesOpen.get('stp:' + e.id);
        return `<div class="sp-st-p ${full ? 'full' : ''}" data-act="st-p" data-id="${esc(e.id)}" title="${full ? '접기' : '눌러서 전부 보기'}"><div class="n"><span class="av">${esc((e.name || '?').slice(0, 1))}</span>${esc(e.name)}${fresh.people.has(e.id) ? newBadge : ''}${e.standby ? ` <span class="sp-badge">${e.standby === 'standby' ? '대기' : '주입 제외'}</span>` : ''}</div>
            ${c ? `<div class="c">${esc(T(c.text, c.ko))}</div>` : ''}${r ? `<div class="r">${esc(T(r.text, r.ko))}</div>` : ''}${more > 0 ? `<div class="sp-st-sub">+${more}</div>` : ''}${!c && !r ? '<div class="r">기록된 변화 없음</div>' : ''}</div>`;
    }).join('')}</div>` + (() => { const b = mem.entities.filter(e => e.type === 'person' && e.standby); return b.length ? `<div class="sp-st-sub">대기 ${b.filter(e => e.standby === 'standby').length}명 · 주입 제외 ${b.filter(e => e.standby === 'exclude').length}명</div>` : ''; })() : '';
    // Items held by the people above, and items left at the scene's place.
    const live = mem.records.filter(r => r.type === 'item' && !r.stored);
    const rows = present.map(e => [e.name, live.filter(r => r.holder === e.id)]).filter(([, l]) => l.length);
    const where = String(sc?.where || '').toLowerCase();
    const places = mem.entities.filter(e => e.type === 'place' && where && [e.name, ...(e.aliases || [])].some(n => n && where.includes(String(n).toLowerCase())));
    rows.push(...places.map(p => [`📍 ${p.name}`, live.filter(r => r.holder === p.id)]).filter(([, l]) => l.length));
    // v0.6.39: one block per holder (name on top, one item per line with its state) so a long list
    // never runs into the next person's row.
    const items = rows.length ? head('🎒 아이템', 'items', '인벤토리') + `<div class="sp-st-items">${rows.map(([who, l]) => `<div class="grp"><div class="who">${esc(who)}<span class="cnt">${l.length}</span></div>${l.map(r => `<div class="it"><b>${esc(entityName(mem, r.entity) || '?')}</b>${fresh.records.has(r.id) ? newBadge : ''}${r.gone ? '<span class="sp-badge">사라짐</span>' : ''}<span class="st">${esc(T(r.text, r.ko))}</span></div>`).join('')}</div>`).join('')}</div>` : '';
    // What the last save changed, folded by default.
    const ch = recentChanges(st);
    const kindKo = { checkpoint: '체크포인트', quicksave: '퀵세이브', sceneclear: '기록하고 장면 닫기', supplement: '루팅 보충' };
    const changes = ch?.lines.length ? `<details class="sp-st-changes" data-group="main-changes" ${ui.savesOpen.get('main-changes') ? 'open' : ''}><summary class="sp-st-h"><span>🆕 최근 변화 · ${kindKo[ch.lr.kind] || '저장'} #${ch.lr.from}–#${ch.lr.to}${ch.lr.partial ? ' (일부 저장)' : ''} · ${ch.lines.length}개</span><span class="sp-dim">▾</span></summary>
        <div class="sp-st-log">${ch.lines.slice(0, 14).map(([k, t]) => `<div><i class="${k === 'add' ? 'a' : k === 'del' ? 'd' : 'm'}">${k === 'add' ? '+' : k === 'del' ? '−' : k === 'done' ? '✓' : '~'}</i>${esc(t)}</div>`).join('')}${ch.lines.length > 14 ? `<div class="sp-dim">${ch.lines.length - 14}개 더</div>` : ''}</div></details>` : '';
    const parts = [alerts.length ? `<div class="sp-st-alerts">${alerts.join('')}</div>` : '', scene, quests && `<div>${quests}</div>`, people && `<div>${people}</div>`, items && `<div>${items}</div>`, changes].filter(Boolean);
    return basis + (parts.length > 0 ? `<div class="sp-st">${parts.join('')}</div>` : '<div class="sp-empty">세이브하면 지금 장면, 진행 중인 일, 현재 파티와 아이템이 여기에 모여요.</div>');
}
function queueHtml(st) {
    const items = lootShown(st);
    if (!items.length) return '<div class="sp-empty">⏳ 대기열이 비었어요.<br>채팅창의 💎로 담아 주세요. 구절을 드래그한 뒤 누르면 그 구절만 담겨요.</div>';
    return `<p class="sp-dim">다음 퀵세이브·체크포인트 때 반영해요. 선택한 내용은 기억 주입에 우선 반영해요.</p>` + items.map(item => {
        // A changed original blocks reflection; a re-translated on-screen text is only a warning.
        const blocked = lootStatus(item, roomKey(), chat(), fingerprint, viewHash), warned = lootWarning(item, chat(), viewHash), changed = blocked || warned;
        return `<div class="sp-card sp-queued"><div class="sp-row"><b>${item.room === roomKey() ? '' : '이전 방 '}#${item.msg}</b>${tools([btn('loot-delete', item.id, '🗑', '대기열에서 삭제', ui.run ? 'sp-disabled' : '')])}</div>
            ${changed ? `<div class="sp-warn">${esc(changed)}</div>` : ''}${item.error && item.error !== changed ? `<div class="sp-warn">⚠ ${esc(item.error)}${item.fails > 1 ? ` · ${item.fails}번째 실패` : ''}</div>` : ''}${lootNextStep(st, item, blocked)}
            <blockquote>${esc(item.text)}</blockquote>${item.note ? `<p class="sp-dim">메모: ${esc(item.note)}</p>` : ''}</div>`;
    }).join('');
}

// Message numbers as compact ranges (#50–54), shown on their own line under the text.
function evidenceText(msgs) {
    const nums = [...new Set((msgs || []).filter(Number.isInteger))].sort((x, y) => x - y);
    const refs = (msgs || []).filter(m => !Number.isInteger(m));
    const out = [];
    for (let i = 0; i < nums.length; i++) {
        let j = i;
        while (j + 1 < nums.length && nums[j + 1] <= nums[j] + 2) j++;
        out.push(j > i ? `#${nums[i]}–${nums[j]}` : `#${nums[i]}`);
        i = j;
    }
    return [...out, ...refs.map(String)];
}
function priorRoomLabel(room) {
    if (!room) return '이전 방·출처 미상';
    const mem = state()?.mem;
    const rooms = [...new Set((mem?.scenes || []).flatMap(s => s.segs.flatMap(g => [g.source?.room, ...g.points.flatMap(p => (p.oldEvidence || []).map(e => e.room))]))
        .concat((mem?.records || []).flatMap(r => [r.terms?.source?.room, ...(r.oldEvidence || []).map(e => e.room)])).filter(Boolean))];
    if (!rooms.includes(room)) rooms.push(room);
    return rooms.length > 1 ? `이전 방 ${rooms.indexOf(room) + 1}` : '이전 방';
}
function priorTermsLabel(terms) {
    return terms.source ? `${priorRoomLabel(terms.source.room)}${Number.isInteger(terms.source.msg) ? ' #' + terms.source.msg : ''}` : `#${terms.msg}`;
}
function evidenceChips(msgs, oldEvidence = []) {
    const list = [...evidenceText(msgs), ...oldEvidence.flatMap(e => evidenceText(e.msgs).map(t => `${priorRoomLabel(e.room)} ${t}`))];
    if (!list.length) return '';
    const shown = list.slice(0, 3).map(x => `<span class="sp-ev">${esc(x)}</span>`).join('');
    return `<span class="sp-evs" title="근거 메시지: ${esc(list.join(', '))}">${shown}${list.length > 3 ? `<span class="sp-ev">+${list.length - 3}</span>` : ''}</span>`;
}
function whoChips(mem, ids) {
    return (ids || []).map(id => `<span class="sp-chip">${esc(entityName(mem, id))}</span>`).join('');
}
function tools(btns) { return `<span class="sp-tools">${btns.join('')}</span>`; }
function btn(act, id, label, title = '', extra = '') {
    return `<button class="sp-btn sp-mini ${extra}" data-act="${act}" data-id="${esc(id)}" title="${esc(title)}">${label}</button>`;
}
function rangeOf(s) {
    const local = s.segs.filter(g => !g.external && !g.source);
    if (!local.length) return '이전 방 기록';
    const a = local[0]?.from, b = local[local.length - 1]?.to;
    return Number.isInteger(a) && Number.isInteger(b) ? `${local.length < s.segs.length ? '이전 방 구간 포함 · ' : ''}#${a}–#${b}` : '';
}
function editForm() {
    const e = ui.edit, v = e.values;
    const st = state();
    const field = (k, label, rows = 1) => rows > 1
        ? `<label class="sp-f"><span>${label}</span><textarea data-edit="${k}" rows="${rows}">${esc(v[k])}</textarea></label>`
        : `<label class="sp-f"><span>${label}</span><input data-edit="${k}" value="${esc(v[k])}"></label>`;
    const select = (k, label, opts) => `<label class="sp-f"><span>${label}</span><select data-edit="${k}">${opts.map(([val, txt]) => `<option value="${esc(val)}" ${String(v[k] ?? '') === String(val) ? 'selected' : ''}>${esc(txt)}</option>`).join('')}</select></label>`;
    const ents = type => [['', '(없음)'], ...st.mem.entities.filter(x => !type || x.type === type).map(x => [x.id, x.name])];
    let body = '';
    if (e.kind === 'scene') body = field('title', '제목') + field('where', '장소');
    else if (e.kind === 'segtime') body = `<p class="sp-dim">${v.edge === 'start' ? '구간 시작' : '구간 끝'} 시간을 직접 지정해요.</p>` + field('date', '이야기 속 날짜 (작품 표현 그대로)') + field('day', '해당 기준 일 수 (1 이상, 미상은 빈칸)') + select('period', '시간대', [['', '미상'], ...PERIODS.map((p, i) => [p, ['새벽', '아침', '낮', '오후', '저녁', '밤'][i]])]) + field('clock', '정확한 시각 (HH:mm, 선택)') + select('mode', '구간 종류', [['present', '현재 진행'], ['flashback', '회상 장면']]) + '<p class="sp-dim">직접 지정한 값은 보존하고, 이후 연결된 시간만 다시 계산해요. 비어 있던 일 수는 1일째로 채우지 않아요. 과거 구간의 원문은 이 방 번호로 다시 조회하지 않아요.</p>';
    else if (e.kind === 'segoutline') body = field('outline', '이 구간 개요 (영어)', 3);
    else if (e.kind === 'point') body = field('text', '포인트 (영어)', 3);
    else if (e.kind === 'notes') body = field('notes', '상세 노트 (영어)', 7);
    else if (e.kind === 'entity') body = field('name', '이름 (영어)') + field('aliases', '별칭 (쉼표로 구분, 원문 표기 그대로)') + select('type', '종류', ENTITY_TYPES.map(t => [t, KIND_KO[t]]));
    else if (e.kind === 'record') {
        const t = v.type;
        if (t === 'party') body = select('entity', '인물', ents('person')) + select('aspect', '항목', [['relation', '관계'], ['condition', '상태']]);
        if (t === 'item') body = select('entity', '물건', ents('item')) + select('holder', '가진 사람', ents('person'));
        if (t === 'quest') body = select('kind', '종류', QUEST_KINDS.map(k => [k, KIND_KO[k]])) + select('status', '상태', [['open', '진행 중'], ['done', '완료'], ['failed', '실패']]);
        if (t === 'quest' && ['promise', 'debt'].includes(v.kind)) {
            const nowLabel = storyTimeContext(state()?.mem || {}, 'ko');
            const people = ents('person').slice(1), multi = k => (v[k] || '').includes(',');
            body += select('by', '지킬 사람', [['', '(모름)'], ...(multi('by') ? [[v.by, '그대로 (여러 명)']] : []), ...people])
                + select('to', '받는 사람', [['', '(없음·서로·모름)'], ...(multi('to') ? [[v.to, '그대로 (여러 명)']] : []), ...people]);
            body += field('dueExpr', '기한 (원문 표현, 예: 내일·사흘 안에)') +
                field('dueDay', nowLabel ? `기한 직접 지정 (지금: ${nowLabel} · 실제 날짜면 YYYY-MM-DD, 아니면 같은 기준의 N일째 · 비우면 원문으로 계산)` : '기한 직접 지정 (지금 이야기 시간이 확인되지 않아 지정할 수 없어요)');
        }
        if (t === 'world') body = select('kind', '종류', WORLD_KINDS.map(k => [k, KIND_KO[k]]));
        body += field('text', '내용 (영어)', 3);
    }
    return `<div class="sp-edit">${body}<div class="sp-row">${btn('edit-save', '', '저장', '', 'sp-primary')}${btn('edit-cancel', '', '취소')}</div></div>`;
}
const isEditing = (kind, id) => ui.edit && ui.edit.kind === kind && ui.edit.id === id;

function journalHtml(st) {
    const mem = st.mem;
    if (!mem.scenes.length) return `<div class="sp-empty">아직 기록된 장면이 없어요.<br>장면이 끝나면 <b>체크포인트</b>에서 자동으로 기록되고, <b>퀵세이브</b>로 바로 기록할 수도 있어요.</div>`;
    return [...mem.scenes].map((s, i) => ({ s, no: i + 1 })).reverse().map(({ s, no }) => {
        const pts = s.segs.flatMap(g => g.points.map((p, j) => ({ g, p, j })));
        const head = `<div class="sp-scene-head"><span class="sp-no">SCENE ${String(no).padStart(2, '0')}</span><span class="sp-range">${esc(rangeOf(s))}</span>
            ${s.status === 'open' ? '<span class="sp-badge sp-live">진행 중</span>' : ''}
            ${tools([btn('star', s.id, s.star ? '★' : '☆', '메인 사건 표시', s.star ? 'sp-on' : ''), btn('pin', s.id, '⚓', '항상 핵심 한 줄 주입', s.pin ? 'sp-on' : ''),
                btn('edit-scene', s.id, '✎', '제목·장소 편집'), btn('del-scene', s.id, '🗑', '삭제')])}</div>`;
        if (isEditing('scene', s.id)) return `<div class="sp-card sp-scene">${head}${editForm()}</div>`;
        const pointHtml = ({ g, p, j }) => isEditing('point', `${s.id}|${g.id}|${j}`) ? editForm()
            : `<li class="sp-pt sp-${p.kind} ${pointInjected(p) ? 'sp-inj' : 'sp-stored'} ${p.pin ? 'sp-point-pinned' : ''}">${btn('key-toggle', `${s.id}|${g.id}|${j}`, pointSymbol(p),
                p.pin ? '우선 주입 고정 · 누르면 고정 전 선택으로 돌아가요' : (pointInjected(p) ? '선택됨 · 누르면 선택 해제' : '선택 안 함 · 누르면 선택'), 'sp-key')}<span class="sp-pk" title="${p.kind === 'change' ? '상태 변화' : '기억할 순간'}">${p.kind === 'change' ? '◆' : '◇'}</span>
                <div class="sp-pt-t">${p.loot?.length ? `<details class="sp-point-detail" data-group="point:${g.id}:${j}" ${ui.savesOpen.get('point:' + g.id + ':' + j) ? 'open' : ''}><summary>${esc(T(p.text, p.ko))}</summary><div class="sp-dim">출처: 루팅</div></details>` : esc(T(p.text, p.ko))}${(() => { const d = pointInjected(p) && !p.pin ? dupState(s, p) : null; return d === 'exact' && p.keyUser !== true ? '<span class="sp-dup" title="개요에 같은 문장이 있어서 이번 주입에서는 빼요 (직접 선택하면 넣어요)">개요와 같음 · 주입 생략</span>' : d === 'near' ? '<span class="sp-dup" title="개요와 많이 겹쳐요. 필요 없으면 ○로 바꿔 주세요">중복 후보</span>' : ''; })()}${evidenceChips(p.msgs, p.oldEvidence)}</div>
                ${tools([...(p.pin ? [] : [btn('pin-point', `${s.id}|${g.id}|${j}`, '⚓', '이 포인트를 고정 주입 (전체 토큰 상한 내에서 우선 유지)')]), btn('edit-point', `${s.id}|${g.id}|${j}`, '✎'), btn('del-point', `${s.id}|${g.id}|${j}`, '🗑')])}</li>`;
        // One block per part: its own outline (never rewritten later), its points, its notes.
        const segHtml = s.segs.map(g => {
            const list = g.points.map((p, j) => pointHtml({ g, p, j })).join('');
            const outline = isEditing('segoutline', `${s.id}|${g.id}`) ? editForm()
                : g.outline ? `<div class="sp-seg-outline">${esc(T(g.outline, g.koOutline))}${g.outlinePending ? ' <small class="sp-dim">임시 개요</small>' : ''} ${tools([btn('edit-segoutline', `${s.id}|${g.id}`, '✎', '이 구간 개요 편집')])}</div>` : '';
            const notes = !g.notes ? '' : isEditing('notes', `${s.id}|${g.id}`) ? editForm()
                : `<details class="sp-notes" data-group="notes:${esc(g.id)}" ${ui.savesOpen.get('notes:' + g.id) ? 'open' : ''}><summary>상세 노트 ${tools([btn('edit-notes', `${s.id}|${g.id}`, '✎')])}</summary><p>${esc(T(g.notes, g.koNotes))}</p></details>`;
            const time = g.time ? formatSegmentTime(g.time, mem.timeAnchors, 'ko') : '시간 미상';
            const levels = { explicit: '원문에 명시됨', linked: '기준에서 연결됨', manual: '직접 지정', unconfirmed: '미확인' };
            const proof = g.time?.end?.evidence;
            const startProof = g.time?.start?.evidence;
            const timeHtml = (ui.edit?.kind === 'segtime' && ui.edit.id.split('|')[0] === s.id && ui.edit.id.split('|')[1] === g.id) ? editForm() : `<div class="sp-seg-time"><span>📅 ${esc(time)}</span> ${tools([btn('edit-segtime-start', `${s.id}|${g.id}`, '시작 ✎', '구간 시작 날짜·시간 편집', ui.run ? 'sp-disabled' : ''), btn('edit-segtime', `${s.id}|${g.id}`, '끝 ✎', '구간 끝 날짜·시간 편집', ui.run ? 'sp-disabled' : '')])}<details><summary>시작: ${levels[g.time?.start?.certainty] || '시간 미상'} · 끝: ${levels[g.time?.end?.certainty] || '시간 미상'}</summary>${startProof ? `<div class="sp-dim">시작 근거 · ${startProof.room === roomKey() ? '현재 방' : '이전 방'} #${startProof.msg} · ${esc(startProof.quote)}</div>` : ''}${proof ? `<div class="sp-dim">${proof.room === roomKey() ? '현재 방' : '이전 방'} #${proof.msg} · ${esc(proof.quote)}</div>` : '<div class="sp-dim">시간 근거 인용 없음</div>'}</details></div>`;
            return `<div class="sp-seg" id="sp-seg-${esc(g.id)}"><div class="sp-seg-h">${esc(g.id)} ${g.source ? esc(priorRoomLabel(g.source.room)) + (Number.isInteger(g.source.from) ? ` #${g.source.from}–#${g.source.to}` : '') : Number.isInteger(g.from) ? `#${g.from}–#${g.to}` : ''}</div>${timeHtml}${outline}<ul class="sp-pts">${list}</ul>${notes}</div>`;
        }).join('');
        const outlineText = sceneOutlineParts(s).length ? '' : '<p class="sp-dim">개요 없음</p>';
        return `<div class="sp-card sp-scene ${s.status === 'open' ? 'sp-open' : ''} ${s.star ? 'sp-star' : ''}">${head}
            <div class="sp-title">${esc(T(s.title, s.koTitle))}${s.titlePending ? ' <small class="sp-dim">임시 제목</small>' : ''}${s.where ? ` <small>@ ${esc(s.where)}</small>` : ''}</div>
            ${sceneTimeRange(s, mem.timeAnchors, 'ko') ? `<div class="sp-scene-time">📅 ${esc(sceneTimeRange(s, mem.timeAnchors, 'ko'))} ${tools([btn('edit-scenetime', s.id, '✎', '시간 편집 (미확인 구간부터 열어요)', ui.run ? 'sp-disabled' : '')])}</div>` : ''}
            ${ui.timeGaps === s.id && !ui.edit ? `<div class="sp-gap-pick"><span class="sp-dim">시간 미확인 구간 ${sceneTimeGaps(s).length}곳 · 고칠 곳을 골라 주세요</span> ${sceneTimeGaps(s).map(x => btn(x.edge === 'start' ? 'edit-segtime-start' : 'edit-segtime', `${s.id}|${x.g.id}`, `${esc(x.g.id)} ${x.edge === 'start' ? '시작' : '끝'} ✎`)).join('')}</div>` : ''}
            ${s.who.length ? `<div class="sp-who">${whoChips(mem, s.who)}</div>` : ''}
            <div class="sp-outline">${s.segs.filter(g => g.outline).map(g => `<p>${esc(T(g.outline, g.koOutline))}</p>`).join('')}</div>${outlineText}
            ${s.status === 'open' ? `<div class="sp-row sp-scene-close">${btn('run-close', '', '■ 기록하고 장면 닫기', '마지막 메시지까지 기록하고 이 장면을 닫아요. 다음 기록은 새 장면으로 시작해요', ui.run ? 'sp-disabled' : '')}</div>` : ''}
            <details class="sp-more" data-group="scene:${esc(s.id)}" ${(ui.edit && String(ui.edit.id).startsWith(s.id + '|')) || ui.savesOpen.get('scene:' + s.id) ? 'open' : ''}><summary>구간 ${s.segs.length} · 포인트 ${pts.length} (주입 ${pts.filter(x => pointInjected(x.p)).length})</summary>
                <div class="sp-dim sp-keyhelp">● 주입 후보 / ○ 저장만 / ⚓ 우선 주입 고정. ●는 남는 주입 상한 안에서 최신 장면부터 들어가고, ○와 상세 노트는 최근 대화와 관련될 때 회상으로 들어와요. ${btn('rekey-scene', s.id, '⟳ 주입 고르기', '개요와 상태 목록에 없는 중요한 포인트만 AI가 다시 골라요 (직접 지정·고정은 유지)')}</div>
                ${segHtml}</details></div>`;
    }).join('');
}
function recordRow(st, r, extraTools = []) {
    if (isEditing('record', r.id)) return `<div class="sp-rec">${editForm()}</div>`;
    return `<div class="sp-rec sp-record-row ${r.pin ? 'sp-pinned' : ''}"><span class="sp-rec-t">${esc(T(r.text, r.ko))}</span>${evidenceChips(r.msgs, r.oldEvidence)}
        ${tools([...extraTools, btn('pin-rec', r.id, '⚓', '항상 주입', r.pin ? 'sp-on' : ''), btn('edit-rec', r.id, '✎'), btn('del-rec', r.id, '🗑')])}</div>`;
}
// 📅 Timeline: newest recorded parts first, grouped by time reference, with days, flashbacks,
// unknown times and the promises made in each part. Screen only: nothing extra is injected.
// A reference without a date can be given one: "its first recorded day = YYYY-MM-DD". Only the
// chosen reference; a later vague jump starts its own reference and is never linked automatically.
function refHeaderHtml(mem, rows, row) {
    const r = row.ref, inRef = rows.filter(x => !x.flashback && x.ref?.key === r.key && Number.isInteger(x.day?.index));
    const first = inRef.reduce((m, x) => (m === null || x.day.index < m.day.index ? x : m), null);
    if (!r.linkable || !first) return `<div class="sp-tl-ref">${esc(r.label)}</div>`;
    if (ui.edit?.kind === 'reflink' && ui.edit.id === r.anchor)
        return `<div class="sp-tl-ref">${esc(r.label)}<div class="sp-edit"><label class="sp-f"><span>이 기준의 첫 날(${esc(ui.edit.values.label)})의 날짜 · YYYY-MM-DD, 비우면 연결 해제</span><input data-edit="date" value="${esc(ui.edit.values.date)}"></label>
            <div class="sp-dim">저장된 일 수와 메시지 번호는 그대로예요. 표시와 기한 계산에만 쓰고, 원문에 적힌 날짜는 바꾸지 않아요. 뒤에 ‘몇 주 뒤’처럼 새로 시작된 기준은 따로 연결해야 해요.</div>
            <div class="sp-row">${btn('edit-save', '', '저장')}${btn('edit-cancel', '', '취소')}</div></div></div>`;
    const linked = r.link ? ` <span class="sp-dim">· 날짜 연결됨</span>` : '';
    return `<div class="sp-tl-ref">${esc(r.label)}${linked} ${tools([btn('ref-link', `${r.anchor}|${first.day.index}`, r.link ? '📅 연결 수정' : '📅 날짜 연결', '이 기준의 첫 날에 실제 날짜를 연결해요', ui.run ? 'sp-disabled' : '')])}</div>`;
}
function timelineHtml(st) {
    const mem = st.mem, sourceRows = timelineRows(mem);
    if (!sourceRows.length) return '<div class="sp-empty">기록된 구간이 생기면 여기에 최근 기록부터 보여요.</div>';
    // Resolve grouping in recording order before reversing the display. Unknown times and
    // flashbacks keep their original context, never that of a later time jump above them.
    let groupRef = null, groupDay = null;
    const rows = sourceRows.map(row => {
        if (!row.flashback && row.ref) groupRef = row;
        if (!row.flashback && row.day) groupDay = row.day;
        return { ...row, groupRef, groupDay };
    }).reverse();
    const quests = mem.records.filter(r => r.type === 'quest' && r.due && ['promise', 'debt'].includes(r.kind));
    const open = quests.filter(r => r.status === 'open');
    const dueLine = r => `<div class="sp-tl-due sp-due-${dueStatus(mem, r)?.kind || 'closed'}">⏰ <span class="sp-kind">${KIND_KO[r.kind]}</span> ${esc(T(r.text, r.ko))} · ${esc(formatDue(mem, r, 'ko'))} ${btn('tl-quest', r.id, '퀘스트 보기')}</div>`;
    let html = `<p class="sp-dim">기록된 구간을 최근 기록부터 보여 줘요. 서로 다른 시간 기준은 합치지 않아요. 타임라인은 화면용이라 AI에게 따로 주입하지 않아요.</p>`;
    if (open.length) html += `<div class="sp-card"><div class="sp-aspect">진행 중인 약속·빚의 기한</div>${open.map(dueLine).join('')}</div>`;
    const conflicts = linkConflicts(mem);
    if (conflicts.length) html += `<div class="sp-warn">연결한 날짜와 원문 날짜가 어긋나는 곳이 있어요. 기록은 바꾸지 않았어요.<ul>${conflicts.map(c => `<li>${esc(c.segId)} ${esc(c.date)} — 앞 구간 ${esc(c.beforeSeg)} ${esc(c.before)}보다 이른 날짜예요</li>`).join('')}</ul></div>`;
    let ref = null, day = null, scene = null;
    for (const row of rows) {
        const sc = mem.scenes.find(x => x.id === row.sceneId), g = sc.segs.find(x => x.id === row.segId);
        if ((row.groupRef?.ref.key || null) !== ref) {
            if (row.groupRef) html += refHeaderHtml(mem, sourceRows, row.groupRef);
            ref = row.groupRef?.ref.key || null; day = null; scene = null;
        }
        if (row.groupDay && row.groupDay.key !== day) { html += `<div class="sp-tl-day">${esc(row.groupDay.label)}</div>`; day = row.groupDay.key; scene = null; }
        if (row.sceneId !== scene) { html += `<div class="sp-tl-scene">${esc(T(sc.title, sc.koTitle))}${sc.status === 'open' ? ' <small class="sp-dim">진행 중</small>' : ''}</div>`; scene = row.sceneId; }
        const made = quests.filter(r => r.due?.seg === row.segId);
        html += `<div class="sp-tl-row ${row.flashback ? 'sp-tl-flash' : ''} ${row.unknown ? 'sp-tl-unknown' : ''}">
            <div class="sp-row"><span class="sp-tl-time">${row.flashback ? '↩ ' : ''}${esc(row.time || '시간 표시 없음')}</span>
            <span class="sp-dim">${esc(row.segId)}${Number.isInteger(row.from) ? ` #${row.from}–#${row.to}` : ''}</span>
            ${tools([btn('tl-goto', `${row.sceneId}|${row.segId}`, '저널에서 보기'), ...(row.timed ? [btn('tl-edit', `${row.sceneId}|${row.segId}`, '✎ 시간', '이 구간의 시간을 편집해요', ui.run ? 'sp-disabled' : '')] : [])])}</div>
            ${g.outline ? `<div class="sp-tl-text">${esc(T(g.outline, g.koOutline))}</div>` : ''}${made.map(dueLine).join('')}</div>`;
    }
    return html;
}
// ───────── found quests (v0.6.39) ─────────
// v0.6.39: "Ari → 나" for a promise or debt whose direction the messages showed. The user persona
// reads as 나; "A · B 서로" only for a promise the messages call mutual (v0.6.40).
function roleText(mem, q) {
    if (!q.by?.length) return '';
    const me = String(ctx().name1 || '').trim().toLowerCase();
    const nm = id => { const n = entityName(mem, id) || '?'; return me && n.trim().toLowerCase() === me ? '나' : n; };
    return q.to?.length ? `${q.by.map(nm).join(' · ')} → ${q.to.map(nm).join(' · ')}` : q.mutual ? `${q.by.map(nm).join(' · ')} 서로` : q.by.map(nm).join(' · ');
}
function foundQuests(mem) { return mem.records.filter(r => r.type === 'quest' && r.track === 'pending'); }
const STATUS_KO = { open: '진행 중', done: '완료', failed: '실패' };
// Why the quest was picked up: the checked quote of a promise/debt, else the sentence of its first
// message that shares the most words with it (or the start of that message).
function questWhy(st, q) {
    if (q.terms?.quote) return { msg: q.terms.msg, text: q.terms.quote, quote: true };
    const n = (q.msgs || []).filter(Number.isInteger).sort((a, b) => a - b)[0];
    const m = Number.isInteger(n) ? chat()[n] : null;
    if (!m) return Number.isInteger(n) ? { msg: n, text: '' } : null;
    const body = String(msgText(m) || '').replace(/\s+/g, ' ').trim();
    const words = new Set(String(q.text).toLowerCase().split(/[^a-z0-9\u00c0-\uffff]+/).filter(w => w.length > 3));
    const sentences = body.split(/(?<=[.!?。…])\s+|\n/).filter(Boolean);
    let best = '', score = 0;
    for (const x of sentences) { const k = x.toLowerCase().split(/[^a-z0-9\u00c0-\uffff]+/).filter(w => words.has(w)).length; if (k > score) { score = k; best = x; } }
    const text = best || body;
    return { msg: n, text: text.length > 180 ? text.slice(0, 180) + '…' : text };
}
function questCandidate(st, q) {
    const mem = st.mem, why = questWhy(st, q);
    const meta = [`<span class="sp-kind">${KIND_KO[q.kind] || q.kind}</span>`, roleText(mem, q) ? `<b class="sp-role">${esc(roleText(mem, q))}</b>` : '', q.due ? `⏰ ${esc(formatDue(mem, q, 'ko'))}` : '',
        q.status !== 'open' ? `<span class="sp-badge ${q.status === 'failed' ? 'sp-badge-warn' : 'sp-badge-on'}">이미 ${STATUS_KO[q.status]}</span>` : ''].filter(Boolean).join(' · ');
    return `<div class="sp-qcand" id="sp-quest-${esc(q.id)}"><div class="h"><span class="sp-qi">${QUEST_ICON[q.kind] || '•'}</span><b>${esc(T(q.text, q.ko))}</b></div>
        <div class="meta">${meta}${q.who?.length && !roleText(mem, q) ? ' ' + whoChips(mem, q.who) : ''}</div>
        ${why ? `<div class="why"><span class="sp-dim">근거${Number.isInteger(why.msg) ? ` #${why.msg}` : ''}</span> ${why.text ? (why.quote ? `“${esc(why.text)}”` : esc(why.text)) : '<span class="sp-dim">원문을 찾을 수 없어요</span>'}</div>` : ''}
        <div class="sp-row">${btn('quest-accept', q.id, '수락', '퀘스트 목록에 올려 추적해요', 'sp-primary')}${btn('quest-decline', q.id, '거절', '퀘스트로 관리하지 않아요. 원문과 기존 저널은 유지돼요')}</div></div>`;
}
function questsHtml(st) {
    const all = st.mem.records.filter(r => r.type === 'quest');
    const qs = all.filter(q => !q.track);
    const group = (status, label) => {
        const list = qs.filter(q => q.status === status);
        if (!list.length) return '';
        return `<div class="sp-group"><div class="sp-group-h">${label} <span>${list.length}</span></div>${list.map(q => {
            if (isEditing('record', q.id)) return `<div class="sp-quest">${editForm()}</div>`;
            const flow = [...(status === 'open' ? [btn('quest-done', q.id, '완료'), btn('quest-fail', q.id, '실패')] : [btn('quest-open', q.id, '다시 진행')]),
                btn('quest-decline', q.id, '추적 안 함', '퀘스트 목록에서 빼요(주입도 빠져요). 원문과 기존 저널은 유지돼요')];
            return `<div class="sp-quest sp-q-${status}" id="sp-quest-${esc(q.id)}"><span class="sp-qi">${QUEST_ICON[q.kind] || '•'}</span><div class="sp-qb"><div><span class="sp-kind">${KIND_KO[q.kind]}</span>${roleText(st.mem, q) ? ` <b class="sp-role">${esc(roleText(st.mem, q))}</b>` : ''} ${esc(T(q.text, q.ko))}</div>
                ${questEventTimes(st.mem, q).map(at => `<div class="sp-sub sp-quest-time">📅 ${esc(at.label)}: ${esc(at.text)}</div>`).join('')}
                <div class="sp-sub">${whoChips(st.mem, q.who)}${evidenceChips(q.msgs, q.oldEvidence)}</div>${(() => { if (!q.due) return ''; const d = dueStatus(st.mem, q); return `<div class="sp-due sp-due-${d?.kind || 'closed'}">⏰ ${esc(formatDue(st.mem, q, 'ko'))}${q.due.manual ? ' <small class="sp-dim">직접 지정</small>' : ''}</div>`; })()}${q.terms ? `<details class="sp-terms" data-group="terms:${esc(q.id)}" ${ui.savesOpen.get('terms:' + q.id) ? 'open' : ''}><summary>근거 원문 ${esc(priorTermsLabel(q.terms))}</summary><div class="sp-terms-q">“${esc(q.terms.quote)}”</div><div class="sp-excerpt">${esc(q.terms.context)}</div></details>` : ''}</div>${tools([...flow, btn('pin-rec', q.id, '⚓', '항상 주입', q.pin ? 'sp-on' : ''), btn('edit-rec', q.id, '✎'), btn('del-rec', q.id, '🗑')])}</div>`;
        }).join('')}</div>`;
    };
    const found = foundQuests(st.mem), declined = all.filter(q => q.track === 'declined');
    const foundBox = found.length ? `<div class="sp-group sp-found"><div class="sp-group-h">❗ 발견한 퀘스트 <span>${found.length}</span></div><div class="sp-qcands">${found.map(q => questCandidate(st, q)).join('')}</div></div>` : '';
    const declinedBox = declined.length ? `<details class="sp-more" data-group="quests-declined" ${ui.savesOpen.get('quests-declined') ? 'open' : ''}><summary>추적하지 않는 퀘스트 ${declined.length}</summary>
        <div class="sp-dim">퀘스트 목록과 주입에서만 빠져 있어요. 원문과 기존 저널은 유지돼요. 이야기 속 진행은 계속 기록해요.</div>
        ${declined.map(q => `<div class="sp-quest sp-q-declined"><span class="sp-qi">${QUEST_ICON[q.kind] || '•'}</span><div class="sp-qb"><div><span class="sp-kind">${KIND_KO[q.kind]}</span> ${esc(T(q.text, q.ko))} <span class="sp-dim">· ${STATUS_KO[q.status]}</span></div>${q.autoDeclined ? '<div class="sp-sub sp-dim">거절한 퀘스트와 비슷해서 자동으로 넘겼어요</div>' : ''}</div>${tools([btn('quest-accept', q.id, '다시 추적'), btn('del-rec', q.id, '🗑')])}</div>`).join('')}</details>` : '';
    const body = group('open', '진행 중') + group('done', '완료') + group('failed', '실패');
    return addBar('quest') + foundBox + (body || (found.length ? '' : '<div class="sp-empty">약속·목표·빚·수수께끼가 생기면 여기에 나타나요.</div>')) + declinedBox;
}
function addBar(type) {
    return isEditing('record', 'new') && ui.edit.values.type === type ? `<div class="sp-card">${editForm()}</div>`
        : `<div class="sp-addbar">${btn('add-rec', type, '＋ 직접 추가')}</div>`;
}
function entityHead(st, e) {
    if (isEditing('entity', e.id)) return editForm();
    return `<div class="sp-ent-h"><span class="sp-ent-n">${esc(e.name)}</span>${e.aliases?.length ? `<span class="sp-alias">${esc(e.aliases.join(' · '))}</span>` : ''}${tools([btn('edit-ent', e.id, '✎', '이름·별칭 편집')])}</div>`;
}
function partyHtml(st) {
    const mem = st.mem;
    const people = mem.entities.filter(e => e.type === 'person');
    // v0.6.36: 활성 / 대기 / 관계·상태 주입 제외 per person. Recording goes on in every mode.
    const modeBtns = e => `<div class="sp-row sp-party-mode">${[['', '활성', '관계·상태를 일반 주입 후보로'], ['standby', '대기', '평소엔 빼고, 다시 등장하면 전부 · 최근 대화에 이름만 나오면 최신 기록 한 줄만'], ['exclude', '주입 제외', '관련돼도 이 인물의 관계·상태 기록은 주입하지 않아요 (저널·퀘스트·캐릭터 시트는 그대로)']]
        .map(([m, label, tip]) => btn('person-mode', `${e.id}|${m}`, label, tip, (e.standby || '') === m ? 'sp-on' : '')).join('')}</div>`;
    const card = e => {
        const recs = mem.records.filter(r => r.type === 'party' && r.entity === e.id);
        const rows = a => recs.filter(r => r.aspect === a).map(r => recordRow(st, r)).join('');
        const rel = rows('relation'), cond = rows('condition');
        return `<div class="sp-card sp-person ${e.standby ? 'sp-person-' + e.standby : ''}">${entityHead(st, e)}${modeBtns(e)}
            ${rel ? `<div class="sp-aspect">관계</div>${rel}` : ''}${cond ? `<div class="sp-aspect">상태</div>${cond}` : ''}
            ${!rel && !cond ? '<div class="sp-dim">기록된 변화 없음</div>' : ''}</div>`;
    };
    const resting = people.filter(e => e.standby);
    const cards = people.filter(e => !e.standby).map(card).join('') + (resting.length
        ? `<details class="sp-more sp-bench" data-group="bench" ${ui.savesOpen.get('bench') ? 'open' : ''}><summary>🪑 대기 ${resting.filter(e => e.standby === 'standby').length} · 주입 제외 ${resting.filter(e => e.standby === 'exclude').length}</summary>
            <div class="sp-dim">대기·제외여도 대화에서 생긴 변화는 계속 기록해요. 바뀌는 건 본편 주입뿐이에요.</div>${resting.map(card).join('')}</details>` : '');
    const orphan = mem.records.filter(r => r.type === 'party' && !people.some(p => p.id === r.entity)).map(r => recordRow(st, r)).join('');
    return addBar('party') + (cards || orphan ? cards + orphan : '<div class="sp-empty">인물의 관계 변화와 상태가 여기에 쌓여요.</div>');
}
// The scene a message belongs to (for "마지막 기록" on stored items).
function sceneOfMsg(mem, n) {
    if (!Number.isInteger(n)) return null;
    const k = mem.scenes.findIndex(sc => sc.segs.some(g => !g.external && !g.source && n >= g.from && n <= g.to));
    return k < 0 ? null : { no: k + 1, title: mem.scenes[k].title };
}
function itemsHtml(st) {
    const mem = st.mem;
    const recs = mem.records.filter(r => r.type === 'item');
    const card = r => {
        if (isEditing('record', r.id)) return `<div class="sp-card">${editForm()}</div>`;
        const last = r.msgs?.length ? Math.max(...r.msgs.filter(Number.isInteger)) : null, sc = sceneOfMsg(mem, last);
        // v0.6.40: what the story put away is one "자동 보관" with its reason: 사라짐 (used up, broken,
        // lost) or 정리됨 (a scene prop that needs no more following).
        const auto = r.stored?.by === 'story' ? (r.gone ? '사라짐' : r.stored.reason === 'retired' ? '정리됨' : '사라짐') : '';
        const badges = [r.stored ? (r.stored.by === 'user' ? '<span class="sp-badge">보관</span>'
                : `<span class="sp-badge" title="${auto === '정리됨' ? '그 장면에서 쓰고 끝난 물건이라 추적을 끝냈어요. 마지막 상태는 남아 있어요. 새로 챙기거나 쓸 이유가 생기면 돌아와요' : '다 쓰거나 깨지거나 잃어버린 물건이에요. 되찾거나 고치면 돌아와요'}">자동 보관 · ${auto}</span>`) : '',
            r.gone && !r.stored ? '<span class="sp-badge">사라짐</span>' : '',
            r.storedUpdated ? '<span class="sp-badge sp-badge-on" title="보관함에 있는 동안 이야기에서 다시 언급돼 기록이 갱신됐어요">보관 중 갱신됨</span>' : '',
            r.returnNotice ? '<span class="sp-badge sp-badge-warn" title="이야기에서 다시 쓰이거나 지니게 됐어요. 꺼낼지 정해 주세요">복귀 확인</span>' : '',
            r.stored?.lock ? '<span class="sp-badge" title="직접 보관 유지: 보관함 방식과 상관없이 보관함에 두고 알림도 띄우지 않아요">🔒</span>' : ''].join('');
        const move = r.stored ? btn('item-unstore', r.id, '꺼내기', '현재 상태 주입 대상으로 돌려요. 이야기 속 소지자·위치는 바뀌지 않아요')
            + (r.returnNotice ? btn('item-keep', r.id, '그대로 두기', '복귀 확인을 닫고 보관함에 둬요') : '')
            + (r.stored.by === 'user' ? btn('item-lock', r.id, r.stored.lock ? '🔓' : '🔒', r.stored.lock ? '직접 보관 유지 풀기' : '직접 보관 유지 · 보관함 방식과 상관없이 보관함에 두고 알림도 띄우지 않아요') : '')
            : btn('item-store', r.id, '📦', '보관함에 넣기 · 이 물건의 상태 기록을 주입에서 빼요(과거 사건 기록은 유지). 이야기 속 소지자·위치는 바뀌지 않아요');
        return `<div class="sp-card sp-item ${r.stored ? 'sp-stored-item' : ''}"><div class="sp-item-h"><span class="sp-ent-n">${r.stored ? '📦' : '🎒'} ${esc(entityName(mem, r.entity) || '?')}</span>${badges}
            ${r.holder ? `<span class="sp-holder">소지: <b>${esc(entityName(mem, r.holder))}</b></span>` : '<span class="sp-holder sp-dim">소지자 없음</span>'}</div>
            ${r.stored && sc ? `<div class="sp-dim sp-item-last">마지막 기록: SCENE ${String(sc.no).padStart(2, '0')} · ${esc(sc.title)}</div>` : ''}
            ${recordRow(st, r, [move])}</div>`;
    };
    const live = recs.filter(r => !r.stored), boxed = recs.filter(r => r.stored);
    const box = boxed.length ? `<details class="sp-more sp-box" data-group="itembox" ${ui.savesOpen.get('itembox') ? 'open' : ''}><summary>📦 보관함 ${boxed.length}</summary>
        <div class="sp-dim">보관한 물건의 상태 기록은 주입에서 제외해요. 그 물건이 나온 과거 사건(저널·포인트)은 그대로 유지돼요. 기록하는 AI는 같은 물건을 알아보도록 이름과 마지막 상태만 봐요. 꺼내면 현재 상태 주입 대상으로 돌아오고, 이야기 속 소지자·위치는 바뀌지 않아요. '자동 보관'은 이야기가 넣은 것이에요: <b>사라짐</b>(다 쓰거나 깨지거나 잃어버림 · 되찾거나 고치면 돌아옴), <b>정리됨</b>(그 장면에서 쓰고 끝난 소품 · 다시 언급되거나 조금 쓰인 정도로는 돌아오지 않고, 새로 챙기거나 쓸 이유가 생기면 돌아옴).</div>
        ${boxed.map(card).join('')}</details>` : '';
    const rows = live.map(card).join('');
    const itemEnts = mem.entities.filter(e => e.type === 'item' || e.type === 'place');
    const names = itemEnts.length ? `<details class="sp-more" data-group="itemnames" ${ui.savesOpen.get('itemnames') ? 'open' : ''}><summary>물건·장소 이름 ${itemEnts.length}개 (별칭 편집)</summary>${itemEnts.map(e => `<div class="sp-card">${entityHead(st, e)}</div>`).join('')}</details>` : '';
    return addBar('item') + (rows || '<div class="sp-empty">누가 무엇을 가지고 있는지, 물건이 어떤 상태인지 여기에 나타나요.</div>') + box + names;
}
const WORLD_ICON = { place: '📍', rule: '📜', name: '🏷', secret: '🔒' };
function worldHtml(st) {
    const recs = st.mem.records.filter(r => r.type === 'world');
    // v0.6.43: one group per kind with its icon; cards carry the kind for a coloured edge.
    const body = WORLD_KINDS.map(k => {
        const list = recs.filter(r => r.kind === k);
        if (!list.length) return '';
        return `<div class="sp-group sp-wgroup" data-kind="${k}"><div class="sp-group-h"><span class="sp-wicon">${WORLD_ICON[k] || '•'}</span>${KIND_KO[k]} <span>${list.length}</span></div>${list.map(r => recordRow(st, r, r.knownBy?.length ? [`<span class="sp-known" title="아는 사람">👁 ${esc(r.knownBy.map(id => entityName(st.mem, id)).join(', '))}</span>`] : [])).join('')}</div>`;
    }).join('');
    return addBar('world') + (body ? `<div class="sp-world">${body}</div>` : '<div class="sp-empty">장소, 규칙, 별명, 비밀이 여기에 모여요.</div>');
}
function vaultLine() {
    if (!vault.ready) return '<div class="sp-dim">서버 백업 확인 중…</div>';
    if (!vault.online) return `<div class="sp-warn">서버 백업을 쓸 수 없어요. 세이브는 설정에만 저장되고, 다음 세이브 때 다시 연결해 봐요. (${esc(vault.error || '')})</div>`;
    if (vault.error) return `<div class="sp-warn">마지막 서버 백업 실패: ${esc(vault.error)}</div>`;
    const local = Object.keys(localSaves()).length;
    return `<div class="sp-dim">서버 백업 ${vault.lastBackup ? `마지막 ${new Date(vault.lastBackup).toLocaleTimeString()}` : '사용 중'} · 슬롯 ${vault.entries.length}개${local ? ` · <span class="sp-warn">설정에만 있는 슬롯 ${local}개</span>` : ''}</div>`;
}
function foundHtml() {
    const f = ui.found;
    if (!foundHere(f)) return '';
    if (f.loading) return '<div class="sp-card"><span class="sp-spin">◐</span> 백업 찾는 중…</div>';
    const rows = f.list.map(x => `<div class="sp-rec"><span class="sp-rec-t"><span class="sp-slot ${x.auto ? 'sp-slot-auto' : ''}">${x.auto ? 'AUTO' : 'FILE'}</span> <b>${esc(x.name)}</b>
        <span class="sp-dim">${esc(x.char || '')} · ${fmtDate(x.updated)} · 장면 ${x.stats?.scenes ?? 0} · ${FOUND_SOURCE[x.source]}에서 찾음${x.exists ? '' : ' · 파일 없음'}</span></span>
        ${x.listed ? '<span class="sp-badge">목록에 있음</span>' : x.exists ? btn('restore', x.file, '↩ 복구', '이 백업을 세이브 목록에 되살려요', 'sp-primary') : ''}</div>`).join('');
    return `<div class="sp-card sp-found"><div class="sp-group-h">🔍 찾은 백업 <span>${f.list.length}</span> ${btn('found-close', '', '닫기')}</div>
        ${rows || '<div class="sp-dim">찾은 백업이 없어요.</div>'}
        <div class="sp-dim">목록 파일 두 개가 모두 없으면 직접 만든 슬롯은 자동으로 찾을 수 없어요. 서버 폴더(data/사용자/user/files)에서 savepoint-slot-….json을 내 기기로 옮긴 뒤 📥 세이브 가져오기로 불러와 주세요.</div>${foundMemHtml(f.mem)}</div>`;
}
// v0.7.1-a3: the room's memory files under the backups, shown only (no button).
function foundMemHtml(m) {
    if (!m) return '';
    const badge = x => x.kind === 'now' ? '<span class="sp-badge sp-badge-on">현재 연결된 기억</span>'
        : x.kind === 'missing' ? '<span class="sp-badge sp-badge-warn">파일 없음</span>'
        : x.kind === 'fail' ? '<span class="sp-badge sp-badge-warn">읽지 못함</span>' : '';
    const src = x => `${x.srcs.map(s => MEM_SOURCE[s]).join('·')}에서 찾음`;
    const rows = m.files.map(x => {
        const info = x.kind === 'now' || x.kind === 'ok'
            ? `저장 번호 ${x.rev} · 장면 ${x.scenes} · 메시지 ${x.msgs}개 기록${x.last ? ` · 마지막 기록 ${fmtDate(x.last)}` : ''} · ${src(x)}`
            : x.kind === 'missing' ? `${src(x)} · 단서는 있지만 서버에 이 파일이 없어요` : `${src(x)} · 잠시 뒤 다시 찾아 주세요`;
        return `<div class="sp-rec sp-found-mem" data-kind="${x.kind}"><span class="sp-rec-t"><span class="sp-slot">MEM</span> <b>${esc(x.title || `기억 ${x.id.slice(0, 6)}`)}</b>
        <span class="sp-dim">${esc(info)}</span>${x.other ? `<span class="sp-dim sp-warn">다른 방(${esc(roomLabel(x.other))})의 기억으로 기록됨</span>` : ''}</span>${badge(x)}</div>`;
    }).join('');
    if (m.error) return `<div class="sp-group-h">🧠 이 방의 기억 파일</div><div class="sp-warn">기억 파일을 찾지 못했어요. 잠시 뒤 다시 찾아 주세요.</div>`;
    const fail = m.failed.length ? `<div class="sp-warn">${m.failed.map(s => CLUE_LABEL[s]).join('·')}을(를) 읽지 못해서 그 단서로는 찾지 못했어요. 잠시 뒤 다시 찾아 주세요.</div>` : '';
    return `<div class="sp-group-h">🧠 이 방의 기억 파일 <span>${m.files.length}</span></div>
        ${rows || '<div class="sp-dim">이 방의 단서로 찾은 기억 파일이 없어요.</div>'}${fail}
        <div class="sp-dim">기억 파일은 보여 주기만 해요. 여기서 바꾸거나 되살리지 않아요.</div>`;
}
// "Theo - 2026-10-12@20h10m27s159ms" -> "2026-10-12 20:10 채팅"
function roomLabel(room) {
    let chatName = '';
    try { chatName = String(JSON.parse(room)[1] || ''); } catch { chatName = String(room || ''); }
    const m = chatName.match(/(\d{4}-\d{2}-\d{2})@(\d{1,2})h(\d{2})m/);
    return m ? `${m[1]} ${m[2].padStart(2, '0')}:${m[3]} 채팅` : (chatName || '알 수 없는 방');
}
function roomChar(room) { try { return String(JSON.parse(room)[0] || ''); } catch { return ''; } }
const slotKind = sv => (sv.quick ? 'QUICK' : sv.auto ? 'AUTO' : 'FILE');
// The scene title at the time the save was made (old saves may not have one).
const saveTitle = sv => String(sv?.stats?.lastTitle || '').trim();
function saveCard(sv, st, { showRoom = false, autoRank = 0 } = {}) {
    const s = sv.stats || {};
    const linked = st?.linkedSave === sv.id;
    const kind = slotKind(sv);
    const genLabel = sv.auto ? ['최신', '이전', '그 전'][autoRank] || '' : '';
    const title = saveTitle(sv);
    const copy = kind !== 'FILE';
    // v0.7.3-a1 (v0.7.1 step 5): an AUTO of this room the memory file (as read on opening) does not show.
    const stray = sv.auto && homeHere() && (home.stray || []).includes(sv.id);
    return `<div class="sp-card sp-save sp-save-${kind.toLowerCase()} ${sv.auto ? 'sp-auto' : ''} ${linked ? 'sp-linked' : ''}">
        <div class="sp-save-h"><span class="sp-slot">${kind}</span><span class="sp-save-n">${esc(sv.name)}</span>${genLabel ? `<span class="sp-badge">${genLabel}</span>` : ''}${stray ? '<span class="sp-badge sp-badge-warn sp-stray" title="방을 열 때 읽은 기억 파일에는 없는 저장이에요. 다른 기기나 늦게 도착한 저장이 덮었을 수 있어요(확실하지는 않아요). 필요하면 불러오기나 사본 저장으로 살릴 수 있어요">⚠ 다른 저장본</span>' : ''}${linked ? '<span class="sp-badge sp-badge-on" title="이 방에서 마지막으로 저장하거나 불러온 슬롯이에요">▶ 플레이 중</span>' : ''}${sv.local ? '<span class="sp-badge sp-badge-warn" title="서버에 쓰지 못해 설정에만 있어요">설정에만</span>' : ''}</div>
        ${title ? `<div class="sp-save-title" title="저장 당시 장면">🎬 ${esc(title)}</div>` : ''}
        <div class="sp-save-meta">${showRoom ? `🗝️ ${esc(roomLabel(sv.room))} · ` : ''}${esc(sv.char || '')} · ${fmtDate(sv.updated)}</div>
        <div class="sp-save-stats"><span>장면 ${s.scenes ?? 0}</span><span>메시지 ${sv.msgCount ?? 0}</span><span>❗ ${s.openQuests ?? 0}</span>${s.place ? `<span>📍 ${esc(s.place)}</span>` : ''}</div>
        <div class="sp-row">${slotLinkable(sv) ? btn('slot-link', sv.id, '이 방에 연결', '연결 보류된 이 방에, 확인을 받은 뒤 이 슬롯의 기억으로 새 기억을 만들어 붙여요(슬롯과 다른 방의 기억은 그대로)', 'sp-primary') : ''}${btn('load', sv.id, '불러오기', '이 방의 기억을 이 슬롯으로 바꿔요. 슬롯은 저장을 누를 때만 덮어써요', 'sp-primary')}
            ${copy ? btn('save-rename', sv.id, '사본 저장', '이 시점을 이름 붙인 FILE 슬롯으로 따로 저장해요. 이 카드는 그대로예요')
                : btn('save-over', sv.id, '저장', '이 슬롯을 지금 기억으로 덮어써요') + btn('save-rename', sv.id, '이름', '이 슬롯의 이름을 바꿔요')}${btn('save-export', sv.id, '📤', '이 슬롯을 .json 파일로 내보내기')}${btn('save-del', sv.id, '삭제', '', 'sp-danger')}</div></div>`;
}
function cardsOf(list, st, opts) {
    const rank = {};
    return list.map(sv => saveCard(sv, st, { ...opts, autoRank: sv.auto ? (rank[sv.roomHash] = (rank[sv.roomHash] ?? -1) + 1) : 0 })).join('');
}
// A room folder: its name plus the scene title of the newest save made in it.
function roomTitle(room, list) {
    const newest = [...list].sort((a, b) => b.updated - a.updated).find(x => saveTitle(x));
    return `🗝️ ${esc(roomLabel(room))}${newest ? ` · ${esc(saveTitle(newest))}` : ''}`;
}
function byRoom(list) {
    const rooms = new Map();
    for (const sv of list) { if (!rooms.has(sv.room)) rooms.set(sv.room, []); rooms.get(sv.room).push(sv); }
    // Rooms with the newest save first.
    return [...rooms.entries()].sort((a, b) => Math.max(...b[1].map(x => x.updated)) - Math.max(...a[1].map(x => x.updated)));
}
function groupBox(key, title, count, body, openByDefault) {
    const open = ui.savesOpen.has(key) ? ui.savesOpen.get(key) : openByDefault;
    return `<details class="sp-savegroup" data-group="${esc(key)}" ${open ? 'open' : ''}><summary><span class="sp-group-h">${title} <span>${count}</span></span></summary>${body}</details>`;
}
// Other characters: one folder per character card.
// Other characters: one folder per character; inside it one folder per room when there are several.
function otherCharsHtml(list, st, order) {
    const byChar = new Map();
    for (const sv of list) { const k = roomChar(sv.room) || sv.char || '?'; if (!byChar.has(k)) byChar.set(k, []); byChar.get(k).push(sv); }
    return [...byChar.entries()].map(([k, l]) => {
        const rooms = byRoom(l);
        const body = rooms.length > 1
            ? rooms.map(([room, rl]) => groupBox(`room:${room}`, roomTitle(room, rl), rl.length, cardsOf(order(rl), st, {}), false)).join('')
            : cardsOf(order(l), st, { showRoom: true });
        return groupBox('char:' + k, `👾 ${esc(l[0].char || k)}`, l.length, body, false);
    }).join('');
}
function savesHtml(st) {
    const saves = listSaves();
    const notice = vault.notice === 'index-missing' && !ui.found ? '<div class="sp-alert">서버의 세이브 목록 파일이 없어요. 🔍 백업 찾기로 이전 목록을 확인해 주세요.</div>' : '';
    const top = `<div class="sp-addbar">${btn('save-new', '', '＋ 새 세이브 슬롯')}${btn('export-room', '', '📤 세이브 내보내기', '이 방 기억을 .json 파일로 내려받아요')}
        ${btn('import', '', '📥 세이브 가져오기', '.json 파일에서 슬롯으로 불러와요')}${btn('find', '', '🔍 백업 찾기', '서버에 남은 백업을 찾아 보여 줘요 (아무것도 바꾸지 않아요)')}
        ${btn('clear-room', '', '리셋', '이 방의 기억을 모두 지워요 (세이브 슬롯은 남아요)', 'sp-danger')}</div>${vaultLine()}${notice}${foundHtml()}`;
    if (!saves.length) return top + '<div class="sp-empty">세이브 슬롯이 없어요. 퀵세이브하면 방마다 QUICK이, 기억이 바뀔 때마다 오토세이브가 생겨요(최근 3개).</div>';
    const here = roomKey(), charKey = charInfo()?.key || '';
    // QUICK first, then manual slots in the order they were made (renaming or saving does not move
    // them), then autosaves, newest first.
    const order = list => [...list.filter(x => x.quick),
        ...list.filter(x => !x.auto && !x.quick).sort((a, b) => (b.created || 0) - (a.created || 0)),
        ...list.filter(x => x.auto).sort((a, b) => b.updated - a.updated)];
    const thisRoom = order(saves.filter(x => sameRoom(x.room)));
    const sameChar = saves.filter(x => !sameRoom(x.room) && roomChar(x.room) === charKey);
    const others = saves.filter(x => !sameRoom(x.room) && roomChar(x.room) !== charKey);
    const roomBoxes = byRoom(sameChar).map(([room, list]) =>
        groupBox('room:' + room, roomTitle(room, list), list.length, cardsOf(order(list), st, {}), false)).join('');
    // A room without memory yet (a new chat): offer the newest QUICK of this character's other rooms first.
    const resume = !hasMemory(st?.mem) ? sameChar.filter(x => x.quick).sort((a, b) => b.updated - a.updated).slice(0, 3) : [];
    const resumeBox = resume.length ? `<div class="sp-resume"><div class="sp-aspect">이어하기 · 다른 방의 최근 QUICK</div>
        <div class="sp-dim">불러오면 저장 당시 마지막 캐릭터 메시지로 이 방을 시작할 수 있어요.</div>${cardsOf(resume, st, { showRoom: true })}</div>` : '';
    return top + resumeBox
        + groupBox('here', '이 방', thisRoom.length, thisRoom.length ? cardsOf(thisRoom, st, {}) : '<div class="sp-dim">이 방에서 만든 세이브가 아직 없어요.</div>', true)
        + (sameChar.length ? groupBox('char', `${esc(charInfo()?.name || '이 캐릭터')}의 다른 방`, sameChar.length, roomBoxes, false) : '')
        + (others.length ? groupBox('others', '다른 캐릭터', others.length, otherCharsHtml(others, st, order), false) : '');
}
const LEVEL_KO = { full: '자세히', points: '개요+포인트 일부', outline: '개요', short: '짧은 개요', title: '제목만', omitted: '빠짐', recalled: '회상만' };
function injectLevelsHtml(st, inj) {
    const levels = Object.values(inj.levels || {});
    if (!levels.length) return '';
    const count = k => levels.filter(l => l === k).length;
    const line = Object.keys(LEVEL_KO).filter(k => count(k)).map(k => `${LEVEL_KO[k]} ${count(k)}`).join(' · ');
    const reduced = levels.some(l => l !== 'full' && l !== 'outline' && l !== 'points');
    // Second figure: what it takes for every scene to carry all its ● points too. Both are worked out after
    // the tab is drawn (v0.6.73); until then the line says so.
    const waitOutline = reduced && ui.injNeed === undefined, waitPoints = !!inj.pointsLeft && ui.injNeedPoints === undefined;
    if ((waitOutline || waitPoints) && ui.injOpts) startNeedJob(st, { outline: waitOutline, points: waitPoints });
    const calc = '<div class="sp-dim sp-need-wait">필요한 주입 상한을 계산하고 있어요…</div>';
    const budget = num('budget', 300, 100000), titleCap = num('titleCap', 0, 20000);
    const why = !inj.omittedScenes ? '' : inj.omittedBy === 'titleCap'
        ? `<div class="sp-warn">‘오래된 장면 제목 목록 상한’(${titleCap.toLocaleString()}토큰) 때문에 제목도 넣지 못한 장면이 ${inj.omittedScenes}개 있어요. 그 상한을 늘리면 제목이 들어가요.</div>`
        : `<div class="sp-warn">주입 상한(${budget.toLocaleString()}토큰)이 차서 제목도 넣지 못한 장면이 ${inj.omittedScenes}개 있어요.</div>`;
    const need = (!reduced ? '' : waitOutline ? calc : ui.injNeed
        ? `<div class="sp-dim">모든 장면의 개요까지 넣으려면 주입 상한 약 <b>${ui.injNeed.toLocaleString()}</b>토큰이 필요해요.</div>`
        : '<div class="sp-dim">주입 상한을 최대로 늘려도 모든 장면의 개요를 넣을 수는 없어요.</div>')
        + (!inj.pointsLeft ? '' : waitPoints ? (waitOutline ? '' : calc) : ui.injNeedPoints
            ? `<div class="sp-dim">● 포인트까지 모두 넣으려면 약 <b>${ui.injNeedPoints.toLocaleString()}</b>토큰이 필요해요 (지금 ${inj.pointsLeft}개 장면의 포인트가 일부 빠져 있어요). 상세 노트와 ○ 포인트는 회상으로만 들어가요.</div>`
            : `<div class="sp-dim">● 포인트가 일부 빠진 장면이 ${inj.pointsLeft}개 있어요. 상한을 최대로 늘려도 모두 넣을 수는 없어요.</div>`);
    return `<div class="sp-dim">장면 ${levels.length}개 · ${line}</div>${why}${need}${reduced ? '<div class="sp-dim">줄어든 장면도 저장된 기록·포인트는 그대로예요. 자세한 내용은 최근 대화와 관련될 때 회상 후보가 되지만, 회상은 검색 결과와 회상 몫 안에서 골라요.</div>' : ''}`;
}
function injectHtml(st) {
    const inj = ui.inj;
    if (!inj || !inj.text) return '<div class="sp-empty">지금 주입되는 기억이 없어요.</div>';
    const u = inj.used;
    const rec = inj.recalled.length ? inj.recalled.map(r => `<div class="sp-rec"><b>${esc(r.title)}</b> <span class="sp-dim">← ${esc(r.reasons.join(' / '))} · ${({ full: '주입에 빠진 포인트·노트', outline: '포인트·노트', oneliner: '개요 나머지·포인트·노트', none: '장면 전체' })[r.form] || ''}</span></div>`).join('')
        : '<div class="sp-dim">최근 대화와 연결된 예전 장면을 찾지 못해서 회상하지 않았어요.</div>';
    return `<div class="sp-card"><div class="sp-meters">
        <span>전체 <b>${inj.tokens.toLocaleString()}</b> / ${num('budget', 300, 100000).toLocaleString()}</span>
        <span>상태 ${Math.round(u.state)}</span><span>저널 ${Math.round(u.journal)}</span><span>회상 ${Math.round(u.recall)}</span><span>제목 목록 ${Math.round(u.titles)}</span></div>
        ${injectLevelsHtml(st, inj)}
        ${inj.pinOverflow ? `<div class="sp-warn">⚓ 고정 항목 ${inj.pinMissing}개가 주입 상한 안에 들어가지 못해 빠졌어요. 고정을 줄이거나 상한을 늘려 주세요.</div>` : ''}
        <div class="sp-aspect">회상한 장면과 이유</div>${rec}
        </div>
        <pre class="sp-pre">${esc(inj.text)}</pre>
        <div class="sp-dim">마지막 메시지를 기준으로 계산했어요. 실제 생성 직전에 한 번 더 계산해요.</div>`;
}
// v0.6.49: the manual hide button, beside the record bar. Shown only in manual mode with something to hide;
// it waits while a save runs or a change is still being written, so it never hides what the file lacks.
function writesPending() { return !!saveQueues.get(`${roomKey()}|${roomEpoch}`)?.pending.length; }
// v0.6.55: in the button row, always there in manual mode; the count has a fixed width so the row
// never moves, and pressing it with nothing to hide says so.
function hideButton(st, busy) {
    const s = settings();
    if (!s.enabled || hideModeOf(s) !== 'manual') return '';
    const count = st && !st.review && hasMemory(st.mem) ? manualHidePlan(st).count : 0;
    const wait = busy || writesPending();
    const n = count > 999 ? '999+' : String(count);
    return `<button class="sp-btn sp-mini sp-hide-btn${wait ? ' sp-disabled' : ''}" data-act="hide-now" data-id="" title="${esc(wait ? '저장이 끝나면 누를 수 있어요' : count ? `저장된 원문 ${count}개를 숨겨요. 미저장 메시지와 최근 ${num('keepRecent', 0, 200)}개는 남겨요.` : '지금 숨길 저장된 원문이 없어요')}">👻 하이드 <span class="sp-hide-n">${n}</span></button>`;
}
async function hideRecorded() {
    const st = state();
    if (hideModeOf(settings()) !== 'manual') return;
    if (ui.run || writesPending()) { toastr.info('저장이 끝난 뒤 눌러 주세요.', 'SavePoint'); return; }
    if (!st || st.review || !hasMemory(st.mem) || !manualHidePlan(st).count) { toastr.info('지금 숨길 저장된 원문이 없어요. 다음 세이브 뒤에 숨길 수 있어요.', 'SavePoint'); return; }
    // v0.6.50: what the question names is what gets hidden. If the room, the records or the chat
    // changed while it was open (a checkpoint finished, a message came in), nothing is hidden.
    const asked = { key: roomKey(), epoch: roomEpoch, last: st.lastIndex, len: chat().length, ...manualHidePlan(st) };
    if (!asked.count) return;
    if (!(await confirmBox(`저장된 원문 ${asked.count}개를 하이드할까요? 미저장 메시지와 최근 ${num('keepRecent', 0, 200)}개는 남겨요. 기억은 그대로 주입돼요.`))) return;
    const now = state(), plan = now ? manualHidePlan(now) : null;
    if (roomKey() !== asked.key || roomEpoch !== asked.epoch) return;
    if (!now || ui.run || writesPending() || hideModeOf(settings()) !== 'manual' || now.lastIndex !== asked.last || chat().length !== asked.len || plan.to !== asked.to || plan.count !== asked.count) {
        toastr.info('확인하는 사이 기록이나 대화가 바뀌어서 하이드하지 않았어요. 👻 버튼을 다시 눌러 주세요.', 'SavePoint');
        return render();
    }
    await transact(() => { const cur = state(); if (!cur) return false; cur.hideManual = { to: asked.to, at: Date.now() }; }, { undoable: false, autosave: false, rehide: 'button' });
}
function hudHtml(st) {
    const open = st ? openScene(st.mem) : null;
    const total = chat().length;
    const covered = st ? st.lastIndex + 1 : 0;
    const pending = pendingCount();
    const injectionStatus = `주입 ${ui.inj ? ui.inj.tokens.toLocaleString() : 0} / ${num('budget', 300, 100000).toLocaleString()} 토큰`;
    const pct = total ? Math.round(covered / total * 100) : 0;
    const busy = !!ui.run;
    const review = st?.review ? `<div class="sp-alert">이미 기억에 반영된 예전 원문 #${st.review.at}이(가) 바뀌었어요. 저장 기록 이전이라 자동으로 되감을 수 없어요.
        <div class="sp-row">${btn('review-accept', '', '지금 원문 기준으로 인정')}${btn('clear-room', '', '리셋', '이 방의 기억을 모두 지워요 (세이브 슬롯은 남아요)', 'sp-danger')}</div></div>` : '';
    const every = num('autoEvery', 5, 500);
    const autoLine = !settings().auto ? '<span class="sp-dim">체크포인트 꺼짐</span>'
        : `<span>다음 체크포인트까지 <b>${Math.max(0, every - autoCount(st))}</b>개</span>`;
    const attemptAt = st?.autoAttemptAt || st?.autoLast?.at;
    const autoLast = attemptAt ? `<span class="${st.autoFail ? 'sp-warn' : 'sp-dim'}">마지막 자동 저장 시도 ${new Date(attemptAt).toLocaleTimeString()} · ${esc(ui.run?.auto ? '체크포인트 저장 중…' : st.autoAttemptAt && (!st.autoLast || st.autoLast.at < st.autoAttemptAt) ? '이번 시도 결과 없음 또는 중단됨 · 다음 간격에 다시' : st.autoLast?.result || '결과 대기')}</span>` : '';
    const lastRecord = st?.lastRecord ? `<span class="sp-dim">마지막 저장 ${new Date(st.lastRecord.at).toLocaleTimeString()} · ${st.lastRecord.kind === 'supplement' ? '루팅 보충 ' : ''}#${st.lastRecord.from}–#${st.lastRecord.to}${st.lastRecord.supplement ? ` · 루팅 보충 #${st.lastRecord.supplement.from}–#${st.lastRecord.supplement.to}` : ''}</span>` : st?.lastIndex >= 0 ? `<span class="sp-dim">마지막 저장 · 시각 정보 없음 · #0–#${st.lastIndex}</span>` : '<span class="sp-dim">마지막 저장 없음</span>';
    // v0.7.7-a1 (real use: on PC the open status area grew past the window with the same errors twice): when the last
    // failure is the checkpoint failure shown above, its box is left out (the checkpoint box has the same lines).
    const err = ui.lastError && !sameAutoFail(st) ? `<details class="sp-err" data-group="hud-err" ${ui.savesOpen.get('hud-err') ? 'open' : ''}><summary>마지막 실패 ${esc(ui.lastError.range)} — 자세히</summary><ul class="sp-scroll">${groupErrors(ui.lastError.detail).map(d => `<li>${esc(d)}</li>`).join('')}</ul></details>` : '';
    // Folded by default on narrow screens: one status line stands for the rest, and turns to a warning
    // colour when something failed or needs checking, so a folded panel never hides a problem.
    const openHud = hudOpen();
    // A checkpoint failure is also the last failure; the same one is counted once.
    const sameFailure = sameAutoFail(st);
    const fails = (st?.autoFail ? 1 : 0) + (ui.lastError && !sameFailure ? 1 : 0), lootFails = (st?.lootQueue || []).filter(x => x.error?.startsWith('반영 실패')).length;
    const issues = st?.check && st.check.status !== 'running' && settings().check ? st.check.status === 'failed' ? 1 : st.check.issues.filter(x => !x.ignored && !x.fixed).length : 0;
    const interrupted = interruptedNote(st);
    const alerting = fails || lootFails || issues || ui.inj?.pinOverflow || interrupted;
    const chip = [`미저장 ${pending}`, injectionStatus, ...(st?.lootQueue?.length ? [`⏳ ${st.lootQueue.length}`] : []), ...(fails ? [`⚠ 실패 ${fails}`] : []),
        ...(lootFails ? [`💎 반영 실패 ${lootFails}`] : []), ...(issues ? [`확인 필요 ${issues}`] : []), ...(interrupted ? ['저장 중단됨'] : []),
        ...(ui.inj?.pinOverflow ? ['⚓ 주입 못 함'] : [])].join(' · ');
    return `<div class="sp-hud ${openHud ? 'sp-hud-open' : 'sp-hud-folded'}">${hudResultHtml()}
        <div class="sp-scene-now">${open ? `<span class="sp-cursor">▶</span> <b>${esc(T(open.title, open.koTitle))}</b>${open.where ? ` <span class="sp-dim">@ ${esc(open.where)}</span>` : ''}` : '<span class="sp-dim">▷ 진행 중인 장면 없음</span>'}</div>
        <div class="sp-barline"><div class="sp-bar" title="저장된 메시지 비율"><div class="sp-bar-fill" style="width:${pct}%"></div><span>저장 ${covered} / ${total}</span></div></div>
        <button type="button" class="sp-hud-chip ${alerting ? 'sp-alerting' : ''}" data-act="hud-toggle" aria-expanded="${openHud}" title="${openHud ? '자세한 상태 접기' : '자세한 상태 펼치기'}"><span>${esc(chip)}</span><span class="sp-hud-caret">${openHud ? '▴' : '▾'}</span></button>
        ${retryHtml()}
        ${review}
        ${homeAlert()}
        <div class="sp-hud-more">
        ${storyTimeContext(st?.mem || {}, 'ko') ? `<div class="sp-hud-time">마지막 저장 기준 · ${esc(storyTimeContext(st.mem, 'ko'))}</div>` : ''}
        <div class="sp-hud-meta"><span>미저장 <b>${pending}</b></span>${btn('tab', 'queue', `⏳ 대기열 ${st?.lootQueue?.length || 0}개`)}${returnNotices(st).length ? btn('tab', 'main', `📦 복귀 확인 ${returnNotices(st).length}`, '보관함 물건이 이야기에서 다시 쓰였어요', 'sp-on') : ''}<span>${esc(injectionStatus)}</span><span>요약 AI: ${esc(profileLabel())}</span>${keptCount() ? btn('keep-list', '', `🔶 하이드 제외 ${keptCount()}개 ${ui.keepList ? '▴' : '▾'}`, 'SavePoint가 하이드하지 않는 메시지 · 눌러서 목록 보기·해제', ui.keepList ? 'sp-on' : '') : ''}${ui.inj?.pinOverflow ? `<span class="sp-warn">⚓ ${ui.inj.pinMissing}개 주입 못 함</span>` : ''}</div>
        ${ui.keepList && keptCount() ? keepListHtml() : ''}
        <div class="sp-hud-meta sp-auto-line">${autoLine}${autoLast}${lastRecord}</div>
        ${interrupted && !busy ? `<div class="sp-hud-meta"><span class="sp-warn">⚠ 지난 저장이 방을 옮기면서 중간에 멈췄어요 (#${interrupted.from}부터 미저장)</span>${btn('run', '', '퀵세이브로 이어서')}</div>` : ''}
        ${autoFailHtml(st)}
        ${checkHtml(st)}
        ${ui.lastFix ? `<div class="sp-hud-meta"><span class="sp-dim">자동 보정 ${esc(ui.lastFix.range)}: ${esc(ui.lastFix.text)} · ${new Date(ui.lastFix.at).toLocaleTimeString()}</span></div>` : ''}
        ${(ui.lastError || ui.lastSplit || st?.autoFail || st?.lootQueue?.some(x => x.error) || (st?.check && st.check.status !== 'running' && !checkRunning())) && !busy ? `<div class="sp-row sp-copyrow">${btn('copy-report', '', '📋 결과 복사', '마지막 실패와 기록 확인 결과를 글로 복사해요 (캡처 대신)')}</div>` : ''}
        ${err}
        </div>
        <div class="sp-row sp-actions">
            ${busy ? btn('stop', '', '■ 중지', '저장을 멈춰요 (끝난 구간은 남아요)', 'sp-danger')
                : btn('run', '', '⏺ 퀵세이브', '마지막 메시지까지 바로 기록하고, 끝나지 않은 장면은 열어 둬요', 'sp-primary')}
            ${btn('undo', '', '⏪ 리와인드', st?.undo ? `${undoLabel(st)} 전으로 되돌려요` : '되돌릴 작업이 없어요 (마지막 저장·리셋·세이브 불러오기를 되돌려요)', st?.undo && !busy ? '' : 'sp-disabled')}
            ${hideButton(st, busy)}
            ${langButton(st, busy)}
        </div>
        ${ui.copyText ? `<div class="sp-copybox"><textarea readonly rows="8">${esc(ui.copyText)}</textarea>${btn('copy-close', '', '닫기')}</div>` : ''}
        ${busy ? `<div class="sp-progress"><span class="sp-spin">◐</span> ${esc(ui.progress)}${ui.req ? ` · <span class="sp-req">${esc(reqText())}</span>` : ''}</div>` : ''}
    </div>`;
}
// Whether the details under the status line are shown: the user's last choice, else open on wide
// screens and folded on phones.
// A checkpoint failure is also the last failure (same failureId).
function sameAutoFail(st) { return !!(st?.autoFail?.failureId && st.autoFail.failureId === ui.lastError?.failureId); }
function hudOpen() {
    if (ui.revealFailure) return true;
    // v0.6.57: editing from a check folds the status area for a while (the saved choice is untouched).
    if (ui.checkEdit) return false;
    const v = settings().hudOpen;
    return typeof v === 'boolean' ? v : !(typeof window !== 'undefined' && window.innerWidth <= 700);
}
let tabResizeObserver = null;
const TAB_EDGE = 44;
function installTabNavigation(strip, previousScroll) {
    tabResizeObserver?.disconnect();
    if (!strip) return;
    const nav = strip.parentElement;
    const prev = nav.querySelector('[data-tab-scroll=prev]'), next = nav.querySelector('[data-tab-scroll=next]');
    const update = () => {
        nav.classList.toggle('sp-overflow', strip.scrollWidth > nav.clientWidth + 1);
        const max = Math.max(0, strip.scrollWidth - strip.clientWidth);
        const left = strip.scrollLeft > 1, right = strip.scrollLeft < max - 1;
        nav.classList.toggle('sp-more-left', left); nav.classList.toggle('sp-more-right', right);
        prev.disabled = !left; next.disabled = !right;
    };
    strip.scrollLeft = previousScroll;
    const active = strip.querySelector('.sp-active');
    // v0.6.68: a redraw keeps where the bar was scrolled to; the chosen tab is brought into view only when
    // the tab changed since it was last shown (a tab click, a jump to another tab). While the bar is hidden
    // (phone quick settings) that waits until it shows again (the resize observer calls this then).
    const reveal = () => {
        const key = active?.dataset.id ?? null;
        if (active && key !== ui.tabShown && strip.getClientRects().length && strip.clientWidth > 0) {
            ui.tabShown = key;
            // v0.6.70: a side with more tabs beyond it is covered by its arrow and fade (TAB_EDGE, style.css
            // .sp-tab-nav mask); the chosen tab is kept clear of it. A side scrolled to its end has neither.
            const a = active.getBoundingClientRect(), b = strip.getBoundingClientRect();
            const max = Math.max(0, strip.scrollWidth - strip.clientWidth), cw = strip.clientWidth;
            const start = a.left - b.left + strip.scrollLeft, end = a.right - b.left + strip.scrollLeft;
            let s = strip.scrollLeft;
            const padL = s > 1 ? TAB_EDGE : 0, padR = s < max - 1 ? TAB_EDGE : 0;
            if (start < s + padL) s = start - TAB_EDGE;
            else if (end > s + cw - padR) s = end + TAB_EDGE - cw;
            strip.scrollLeft = Math.max(0, Math.min(max, Math.round(s)));
        }
        update();
    };
    update(); reveal();
    prev.onclick = () => strip.scrollBy({ left: -Math.max(120, strip.clientWidth * .7), behavior: 'smooth' });
    next.onclick = () => strip.scrollBy({ left: Math.max(120, strip.clientWidth * .7), behavior: 'smooth' });
    strip.addEventListener('scroll', update, { passive: true });
    strip.addEventListener('wheel', e => {
        if (e.ctrlKey) return;
        const raw = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        const delta = raw * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? strip.clientWidth : 1);
        const before = strip.scrollLeft;
        strip.scrollLeft += delta;
        if (strip.scrollLeft !== before) e.preventDefault();
    }, { passive: false });
    if (typeof ResizeObserver === 'function') {
        tabResizeObserver = new ResizeObserver(reveal);
        tabResizeObserver.observe(strip);
    }
}
function render(force = false) {
    updateSaveBanner();
    strayCheck();
    // The new-chat question goes away once the room has memory (loaded, saved) or is no longer new.
    if (document.getElementById('sp_resume')?.hidden === false && !resumeChoices().length) hideResume();
    if (!ui.open) return;
    // ui.tab belongs to ui.tabRoom; a render right after a room switch restores the new room's tab first.
    if (hasChat()) { if (ui.tabRoom !== roomKey()) restoreRoomTab(); else ui.roomTabs.set(roomKey(), ui.tab); }
    const win = $('#sp_overlay .sp-window');
    if (!win.length) return;
    if (!force && ui.edit && win.find('.sp-edit').length) { paintRoomLine(); return; } // keep half-typed edits (the status line still moves on)
    const st = state();
    const s = settings();
    win.attr('data-theme', s.theme in THEMES ? s.theme : 'jrpg');
    // ui.tab and the current room may already have changed. Save the old body under the
    // room/tab it actually displays, then restore the target's own position (initially top).
    const oldBody = win.find('.sp-body')[0];
    // v0.6.63: a body hidden behind the phone's quick settings keeps the position it had.
    // v0.6.66: read before the quick settings hide it (opening used to keep an older position), and the
    // tab bar's sideways position the same way (it read 0 while hidden and came back at the start).
    if (oldBody?.dataset.scrollKey && oldBody.getClientRects().length) ui.scrollPositions.set(oldBody.dataset.scrollKey, oldBody.scrollTop);
    const oldTabs = win.find('.sp-tabs')[0];
    if (oldTabs?.getClientRects().length) ui.tabScroll = oldTabs.scrollLeft || 0;
    const tabScroll = ui.tabScroll || 0;
    // v0.6.63: on a phone the quick settings take the whole window below the top bar (style.css).
    win.toggleClass('sp-qs-open', !!ui.qs);
    // v0.7.0-b2c3: while the room's memory is not on the page yet (the memory file still being read), the body is an empty
    // placeholder: it gets no key, so its top position is never kept over the room's own (restored once the memory is shown).
    const scrollKey = st ? JSON.stringify([roomKey(), ui.tab]) : '';
    const scroll = scrollKey ? ui.scrollPositions.get(scrollKey) ?? 0 : 0;
    // v0.6.57: the quick settings panel keeps its own scroll across redraws (a changed value redraws the window).
    const qsScroll = win.find('.sp-qs').scrollTop() || 0;
    const counts = st ? {
        queue: st.lootQueue?.length || 0, journal: st.mem.scenes.length, quests: st.mem.records.filter(r => r.type === 'quest' && r.status === 'open' && !r.track).length,
        party: st.mem.entities.filter(e => e.type === 'person').length, items: st.mem.records.filter(r => r.type === 'item' && !r.stored).length,
        world: st.mem.records.filter(r => r.type === 'world').length,
    } : {};
    // The save tab counts this room's QUICK + AUTO + FILE, like every other tab counts this room.
    if (hasChat()) counts.saves = listSaves().filter(x => sameRoom(x.room)).length;
    // 💠 메인 shows how many things wait for a decision (queued loot, boxed items back in use).
    if (st) counts.main = (st.lootQueue?.length || 0) + returnNotices(st).length + foundQuests(st.mem).length;
    const tabs = TABS.map(([k, icon, label]) => `<button class="sp-tab ${ui.tab === k ? 'sp-active' : ''}" data-act="tab" data-id="${k}"><span class="sp-ti">${icon}</span><span>${label}</span>${counts[k] ? `<em${k === 'main' ? ' class="sp-em-alert"' : ''}>${counts[k]}</em>` : ''}</button>`).join('');
    let body;
    if (!hasChat()) body = '<div class="sp-empty">채팅방을 열면 그 방의 기억이 여기에 보여요.</div>';
    else {
        const view = st || { mem: emptyMem() };
        body = { main: mainHtml, queue: queueHtml, journal: journalHtml, timeline: timelineHtml, quests: questsHtml, party: partyHtml, items: itemsHtml, world: worldHtml, saves: savesHtml, inject: injectHtml }[ui.tab](view);
    }
    const roomLine = roomLineHtml(), quiet = roomLine.includes('sp-roomline-top');
    win.html(`<div class="sp-top">
            <div class="sp-logo"><span class="sp-logo-icon">◆</span> SAVE POINT <span class="sp-ver">v${VERSION}</span></div>
            <div class="sp-top-r">${quiet ? roomLine : ''}<span class="sp-room">${esc(charInfo()?.name || '')}</span>
                <button class="sp-btn sp-mini ${ui.qs ? 'sp-on' : ''}" data-act="qs" title="빠른 설정">⚙</button>
                <button class="sp-btn sp-mini" data-act="close" title="닫기">✕</button></div></div>
        ${quiet ? '' : roomLine}
        ${ui.qs ? quickSettingsHtml() : ''}
        ${hasChat() ? hudHtml(st) : ''}
        <div class="sp-tab-nav"><button type="button" class="sp-tab-arrow" data-tab-scroll="prev" aria-label="이전 탭 보기" title="이전 탭 보기">‹</button><div class="sp-tabs">${tabs}</div><button type="button" class="sp-tab-arrow" data-tab-scroll="next" aria-label="다음 탭 보기" title="다음 탭 보기">›</button></div>
        <div class="sp-body" data-scroll-key="${esc(scrollKey)}">${body}</div>`);
    win.find('.sp-body').scrollTop(scroll);
    if (qsScroll) win.find('.sp-qs').scrollTop(qsScroll);
    installTabNavigation(win.find('.sp-tab-nav .sp-tabs')[0], tabScroll);
    // A jump from the timeline: bring that part or quest into view and mark it briefly.
    if (ui.editFocus) {
        ui.editFocus = false;
        const form = win.find('.sp-body .sp-edit')[0];
        if (form) {
            for (let d = form.closest('details'); d; d = d.parentElement?.closest('details')) {
                d.open = true;
                if (d.dataset.group) ui.savesOpen.set(d.dataset.group, true);
            }
            form.scrollIntoView?.({ block: 'center' });
            form.querySelector('textarea, input')?.focus?.({ preventScroll: true });
        } else if (ui.checkEdit) { ui.checkEdit = null; ui.edit = null; toastr.info('이 탭에서 그 항목을 찾지 못했어요. 직접 찾아서 고쳐 주세요.'); render(true); return; }
    }
    if (ui.focus) {
        const el = document.getElementById(ui.focus);
        ui.focus = null;
        if (el) { el.scrollIntoView?.({ block: 'center' }); el.classList.add('sp-focus'); setTimeout(() => el.classList.remove('sp-focus'), 1800); }
    }
}

// ───────── UI actions ─────────

function findPoint(mem, id) {
    const [sid, gid, j] = id.split('|');
    const s = mem.scenes.find(x => x.id === sid), g = s?.segs.find(x => x.id === gid);
    return { s, g, p: g?.points[Number(j)], j: Number(j) };
}
function startEdit(kind, id) {
    const st = state(), mem = st.mem;
    let values = {};
    if (kind === 'scene') { const s = mem.scenes.find(x => x.id === id); values = { title: s.title, where: s.where }; }
    if (kind === 'segtime') {
        const [sid, gid, requested] = id.split('|'), edge = requested === 'start' ? 'start' : 'end', g = mem.scenes.find(x => x.id === sid)?.segs.find(g => g.id === gid), t = g?.time?.[edge];
        values = { edge, date: dateAt(t, mem.timeAnchors), day: t?.day === null || t?.day === undefined ? '' : String(t.day + 1), period: t?.period || '', clock: t?.clock || '', mode: g?.time?.mode || 'present' };
    }
    if (kind === 'segoutline') { const [sid, gid] = id.split('|'); values = { outline: mem.scenes.find(x => x.id === sid).segs.find(g => g.id === gid).outline || '' }; }
    if (kind === 'point') values = { text: findPoint(mem, id).p.text };
    if (kind === 'notes') { const [sid, gid] = id.split('|'); values = { notes: mem.scenes.find(x => x.id === sid).segs.find(g => g.id === gid).notes }; }
    if (kind === 'entity') { const e = mem.entities.find(x => x.id === id); values = { name: e.name, aliases: (e.aliases || []).join(', '), type: e.type }; }
    if (kind === 'record') {
        const r = mem.records.find(x => x.id === id);
        values = { type: r.type, text: r.text, entity: r.entity || '', holder: r.holder || '', aspect: r.aspect || 'relation', kind: r.kind || '', status: r.status || 'open', by: (r.by || []).join(','), to: (r.to || []).join(','),
            dueExpr: r.due?.expr || '', dueDay: r.due?.manual ? (dateAt({ anchor: r.due.manual.anchor, day: r.due.manual.day, certainty: 'manual' }, mem.timeAnchors) || String(r.due.manual.day + 1)) : '' };
    }
    ui.edit = { kind, id, values, orig: { ...values } };
    render(true);
}
async function saveEdit() {
    const e = ui.edit;
    if (!e) return;
    const fromCheck = ui.checkEdit && ui.checkEdit.kind === e.kind && ui.checkEdit.id === e.id;
    const changed = JSON.stringify(e.values) !== JSON.stringify(e.orig);
    let r;
    try { r = await saveEditInner(e); }
    catch (err) { if (fromCheck && !ui.edit) { backToChecks(false); render(true); } throw err; }
    if (fromCheck && !ui.edit) { backToChecks(changed); render(true); }
    return r;
}
async function saveEditInner(e) {
    const v = e.values;
    if (e.kind === 'segtime') {
        if (ui.run) { toastr.info('저장 작업이 끝난 뒤 시간을 수정해 주세요.'); return; }
        // Validate on a copy so a bad field keeps the edit form and never touches the live memory.
        editStoryTime(clone(state().mem), e.id.split('|')[1], v, roomKey());
    }
    const trim = x => String(x ?? '').trim();
    // A new record starts from empty deadline fields, so anything typed there is a change too.
    const orig = e.orig || { dueExpr: '', dueDay: '' };
    const dueChanged = e.kind === 'record' && v.type === 'quest' && ['promise', 'debt'].includes(v.kind)
        && (trim(v.dueExpr) !== trim(orig.dueExpr) || trim(v.dueDay) !== trim(orig.dueDay));
    if (dueChanged) {
        // Same check on a copy first: a bad deadline keeps the form open and changes nothing.
        // A new record is checked on a blank stand-in, since it does not exist yet.
        const copy = clone(state().mem), r = copy.records.find(x => x.id === e.id) || { type: 'quest' };
        setManualDue(copy, r, { day: trim(v.dueDay), expr: trim(v.dueExpr) });
    }
    if (e.kind === 'reflink') {
        // Same check on a copy first: a bad date keeps the form open and changes nothing.
        const copy = clone(state().mem); linkReference(copy, e.id, v.date, v.day);
        ui.edit = null;
        return commitEdit(mem => linkReference(mem, e.id, v.date, v.day));
    }
    ui.edit = null;
    await commitEdit(mem => {
        if (e.kind === 'scene') {
            const s = mem.scenes.find(x => x.id === e.id);
            if (!s || !trim(v.title)) return false;
            if (s.title !== trim(v.title)) { s.title = trim(v.title); delete s.koTitle; s.titleUser = true; delete s.titlePending; }
            s.where = trim(v.where);
        } else if (e.kind === 'segtime') {
            const [, gid] = e.id.split('|');
            return editStoryTime(mem, gid, v, roomKey());
        } else if (e.kind === 'segoutline') {
            const [sid, gid] = e.id.split('|');
            const g = mem.scenes.find(x => x.id === sid)?.segs.find(x => x.id === gid);
            if (!g) return false;
            delete g.outlinePending;
            if ((g.outline || '') !== trim(v.outline)) { g.outline = trim(v.outline); delete g.koOutline; if (!g.outline) delete g.outline; }
        } else if (e.kind === 'point') {
            const { p } = findPoint(mem, e.id);
            if (!p || !trim(v.text)) return false;
            if (p.text !== trim(v.text)) { p.text = trim(v.text); delete p.ko; }
        } else if (e.kind === 'notes') {
            const [sid, gid] = e.id.split('|');
            const g = mem.scenes.find(x => x.id === sid)?.segs.find(x => x.id === gid);
            if (!g) return false;
            if (g.notes !== trim(v.notes)) { g.notes = trim(v.notes); delete g.koNotes; }
        } else if (e.kind === 'entity') {
            const en = mem.entities.find(x => x.id === e.id);
            if (!en || !trim(v.name)) return false;
            en.name = trim(v.name); en.type = ENTITY_TYPES.includes(v.type) ? v.type : en.type;
            en.aliases = [...new Set(String(v.aliases || '').split(/[,，、]/).map(trim).filter(Boolean))];
        } else if (e.kind === 'record') {
            if (!trim(v.text)) return false;
            let r = mem.records.find(x => x.id === e.id);
            if (!r) { r = { id: 'r' + (mem.next.r++), type: v.type, text: '', src: [], msgs: [], pin: false, manual: true, ...(v.type === 'quest' ? { questEvents: { created: null } } : {}) }; mem.records.push(r); }
            if (r.text !== trim(v.text)) { r.text = trim(v.text); delete r.ko; }
            if (r.type === 'party') { r.entity = v.entity || null; r.aspect = v.aspect === 'condition' ? 'condition' : 'relation'; }
            if (r.type === 'item') { r.entity = v.entity || null; r.holder = v.holder || null; }
            if (r.type === 'quest') { r.kind = QUEST_KINDS.includes(v.kind) ? v.kind : 'goal'; setQuestStatus(r, ['open', 'done', 'failed'].includes(v.status) ? v.status : 'open'); r.who ||= []; }
            if (r.type === 'quest') for (const k of ['by', 'to']) {
                const list = ['promise', 'debt'].includes(r.kind) ? String(v[k] || '').split(',').filter(id => mem.entities.some(x => x.id === id)) : [];
                if (list.length) r[k] = list; else delete r[k];
            }
            if (r.type === 'quest' && dueChanged) setManualDue(mem, r, { day: trim(v.dueDay), expr: trim(v.dueExpr) });
            if (r.type === 'world') { r.kind = WORLD_KINDS.includes(v.kind) ? v.kind : 'rule'; r.knownBy ||= []; }
        }
    });
}
async function handle(act, id) {
    const st = state();
    switch (act) {
        case 'close': return closeWindow();
        case 'hud-toggle':
            if (ui.checkEdit) { ui.checkEdit = null; return render(true); }
            settings().hudOpen = !hudOpen(); ui.revealFailure = false; saveSettings(); return render(true);
        case 'tab':
            // The loot queue moved into 💠 메인; old shortcuts open it there.
            if (id === 'queue') { ui.tab = 'main'; ui.savesOpen.set('main-queue', true); ui.edit = null; return render(true); }
            // A tab chosen before the window first opens in this room wins over the "first tab" setting.
            ui.roomTabs ||= new Map(); if (hasChat()) { ui.roomTabs.set(roomKey(), id); ui.tabRoom = roomKey(); }
            ui.tab = id; ui.edit = null; ui.checkEdit = null; if (id === 'inject') refreshInjection(); return render(true);
        case 'loot-retry': return retryLoot(id);
        case 'loot-delete':
            if (ui.run) return;
            return transact(() => { const st = state(); if (st) st.lootQueue = (st.lootQueue || []).filter(x => x.id !== id); }, { undoable: false, autosave: false });
        case 'ko': settings().showKo = !showKo(); saveSettings(); fillSettings(); return render(true);
        case 'run': return summarize();
        case 'run-close': return summarize({ close: true });
        case 'stop': cancelRun(); return;
        case 'undo': return undo();
        case 'hide-now': return hideRecorded();
        case 'hud-result': {
            const r = ui.hudResult; ui.hudResult = null; clearTimeout(hudResultTimer);
            if (r?.tone === 'warning') { ui.revealFailure = true; ui.savesOpen.set('hud-autofail', true); ui.savesOpen.set('hud-err', true); return render(true); }
            if (r?.goto && hasChat()) { openResult(r.goto); ui.tab = 'main'; ui.edit = null; }
            return render(true);
        }
        case 'hud-result-close': ui.hudResult = null; clearTimeout(hudResultTimer); return render();
        case 'translate': return translate();
        // One button for the language: 원문 ↔ 번역; in Korean view, untranslated items get a small "+N" button.
        case 'lang': {
            if (!showKo()) { settings().showKo = true; saveSettings(); fillSettings(); if (st && translationTargets(st.mem).length) return translate(); return render(true); }
            settings().showKo = false; saveSettings(); fillSettings(); return render(true);
        }
        case 'st-p': ui.savesOpen.set('stp:' + id, !ui.savesOpen.get('stp:' + id)); return render(true);
        case 'qs': ui.qs = !ui.qs; return render(true);
        case 'power': settings().enabled = !settings().enabled; fillSettings(); return settingsChanged(['enabled']);
        case 'qs-full': { ui.qs = false; closeWindow(); openFullSettings(); return; }
        case 'test-connection': return testConnection();
        case 'review-accept': return acceptCurrentSource();
        case 'home-recheck': if (homeHere() && home.fitReopen) { toastr.warning(homeMessage(), 'SavePoint', { timeOut: 10000 }); return; } return recheckHome();
        case 'home-fit': return fitRoom();
        case 'home-carry': return carryRoom();
        case 'home-rescue': return rescueRoom();
        case 'slot-link': return slotLinkRoom(id);
        case 'slot-pick': return slotPickRoom();
        case 'home-detail': return toggleHoldDetail();
        case 'send-retry': return sendRetryRun();
        case 'edit-cancel': ui.edit = null; backToChecks(); return render(true);
        case 'edit-save': return saveEdit();
        case 'edit-scene': return startEdit('scene', id);
        case 'edit-point': return startEdit('point', id);
        case 'edit-notes': return startEdit('notes', id);
        case 'edit-segtime-start': if (ui.run) return; ui.timeGaps = null; return startEdit('segtime', id + '|start');
        case 'edit-segtime': if (ui.run) return; ui.timeGaps = null; return startEdit('segtime', id);
        case 'edit-scenetime': {
            // The scene line has no edge of its own. One unconfirmed edge opens directly; several are
            // listed on the card to choose from; none opens the last part's end.
            if (ui.run) return;
            const s = st?.mem.scenes.find(x => x.id === id); if (!s) return;
            const gaps = sceneTimeGaps(s);
            ui.savesOpen.set('scene:' + s.id, true);
            if (gaps.length > 1) { ui.timeGaps = s.id; return render(true); }
            const timed = s.segs.filter(g => g.time), g = gaps[0]?.g || timed[timed.length - 1]; if (!g) return;
            return startEdit('segtime', `${s.id}|${g.id}${gaps[0]?.edge === 'start' ? '|start' : ''}`);
        }
        case 'tl-goto': case 'tl-edit': {
            const [sid, gid] = id.split('|');
            const g = st?.mem.scenes.find(x => x.id === sid)?.segs.find(x => x.id === gid);
            if (!g) return;
            ui.tab = 'journal'; ui.savesOpen.set('scene:' + sid, true); ui.focus = 'sp-seg-' + gid;
            if (act === 'tl-goto' || ui.run || !g.time) return render(true);
            return startEdit('segtime', `${sid}|${gid}${g.time.start?.certainty === 'unconfirmed' ? '|start' : ''}`);
        }
        case 'ref-link': {
            if (ui.run) return;
            const sep = id.lastIndexOf('|'), anchor = id.slice(0, sep), dayIndex = Number(id.slice(sep + 1));
            const a = st?.mem.timeAnchors?.[anchor]; if (!a) return;
            const row = timelineRows(st.mem).find(x => x.ref?.anchor === anchor && x.day?.index === dayIndex);
            const label = a.link ? `이 기준 ${dayIndex - (a.baseDay || 0) + 1}일째` : row?.day?.label || '';
            const date = a.link ? (() => { const d = new Date(Date.parse(a.link.date + 'T00:00:00Z') + (dayIndex - a.link.day) * 86400000); return d.toISOString().slice(0, 10); })() : '';
            ui.edit = { kind: 'reflink', id: anchor, values: { date, day: dayIndex, label } };
            return render(true);
        }
        case 'tl-quest': ui.tab = 'quests'; ui.edit = null; ui.focus = 'sp-quest-' + id; return render(true);
        case 'edit-segoutline': return startEdit('segoutline', id);
        case 'edit-ent': return startEdit('entity', id);
        case 'edit-rec': return startEdit('record', id);
        case 'add-rec':
            ui.edit = { kind: 'record', id: 'new', values: { type: id, text: '', entity: '', holder: '', aspect: 'relation', kind: id === 'quest' ? 'promise' : id === 'world' ? 'rule' : '', status: 'open', dueExpr: '', dueDay: '' } };
            return render(true);
        case 'star': return commitEdit(m => { const s = m.scenes.find(x => x.id === id); if (!s) return false; s.star = !s.star; }, { undoable: false });
        case 'pin': return commitEdit(m => { const s = m.scenes.find(x => x.id === id); if (!s) return false; s.pin = !s.pin; }, { undoable: false });
        // 📦 Storing only changes what the roleplay model is given; the story's holder and place stay.
        case 'item-store': return commitEdit(m => { const r = m.records.find(x => x.id === id); if (!r || r.stored) return false; r.stored = { by: 'user', at: Date.now() }; delete r.storedUpdated; });
        case 'item-unstore': return commitEdit(m => { const r = m.records.find(x => x.id === id); if (!r?.stored) return false; delete r.stored; delete r.storedUpdated; delete r.returnNotice; });
        // 🔒 keeps a boxed item in the box whatever the box mode; "그대로 두기" answers a return notice.
        case 'item-lock': return commitEdit(m => { const r = m.records.find(x => x.id === id); if (r?.stored?.by !== 'user') return false; r.stored.lock = !r.stored.lock; if (r.stored.lock) delete r.returnNotice; else delete r.stored.lock; });
        case 'person-mode': {
            const [eid, mode] = id.split('|');
            return commitEdit(m => { const e = m.entities.find(x => x.id === eid); if (!e || (e.standby || '') === mode) return false; if (mode) e.standby = mode; else delete e.standby; });
        }
        case 'item-keep': return commitEdit(m => { const r = m.records.find(x => x.id === id); if (!r?.returnNotice) return false; delete r.returnNotice; });
        case 'pin-rec': return commitEdit(m => { const r = m.records.find(x => x.id === id); if (!r) return false; r.pin = !r.pin; }, { undoable: false });
        case 'quest-accept': case 'quest-decline':
            return commitEdit(m => { const r = m.records.find(x => x.id === id); if (!r || r.type !== 'quest') return false; delete r.autoDeclined; if (act === 'quest-accept') delete r.track; else r.track = 'declined'; });
        case 'quest-done': case 'quest-fail': case 'quest-open':
            return commitEdit(m => { const r = m.records.find(x => x.id === id); if (!r) return false; setQuestStatus(r, act === 'quest-done' ? 'done' : act === 'quest-fail' ? 'failed' : 'open'); });
        case 'del-scene':
            { const sig = JSON.stringify(st?.mem.scenes.find(x => x.id === id) ?? null);
              if (!(await confirmHere('이 장면을 저널에서 지울까요? 상태 탭의 항목은 그대로 남아요. (리와인드로 되돌릴 수 없어요)', () => sig !== 'null' && JSON.stringify(state()?.mem.scenes.find(x => x.id === id) ?? null) === sig))) return; }
            return commitEdit(m => { m.scenes = m.scenes.filter(x => x.id !== id); });
        case 'check-ignore': return markIssue(id, 'ignored');
        case 'check-edit': { const x = st?.check?.issues.find(i => i.id === id); return x ? editFromCheck(st, x, x.about) : undefined; }
        case 'copy-report': return copyReport();
        case 'copy-close': ui.copyText = null; return render();
        case 'check-edit-also': { const x = st?.check?.issues.find(i => i.id === id); return x?.also ? editFromCheck(st, x, x.also) : undefined; }
        case 'keep-list': ui.keepList = !ui.keepList; return render(true);
        case 'keep-go': return goToMessage(Number(id));
        case 'keep-off': return chat()[Number(id)] && kept(chat()[Number(id)]) ? toggleKeep(Number(id)) : render(true);
        case 'keep-off-all': return keepOffAll();
        case 'check-rerun': { const scope = checkUnsavedHere(st)?.scope || st?.check?.scope; return scope ? runCheck(st, scope) : undefined; }
        case 'key-toggle': return commitEdit(m => {
            const { p } = findPoint(m, id);
            if (!p) return false;
            if (p.pin) p.pin = false;
            else p.keyUser = !pointInjected(p);
        }, { undoable: false });
        case 'pin-point': return commitEdit(m => {
            const { p } = findPoint(m, id);
            if (!p) return false;
            p.pin = !p.pin;
        }, { undoable: false });
        case 'rekey-scene': return rekeyScenes([id]);
        case 'del-point':
            { const pointSig = () => { const f = state() ? findPoint(state().mem, id) : null; return f?.g ? JSON.stringify(f.g.points[f.j] ?? null) : 'null'; }, sig = pointSig();
              if (!(await confirmHere('이 포인트를 지울까요? (리와인드로 되돌릴 수 없어요)', () => sig !== 'null' && pointSig() === sig))) return; }
            return commitEdit(m => { const { g, j } = findPoint(m, id); if (!g) return false; g.points.splice(j, 1); });
        case 'del-rec':
            { const sig = JSON.stringify(st?.mem.records.find(x => x.id === id) ?? null);
              if (!(await confirmHere('이 항목을 지울까요? (리와인드로 되돌릴 수 없어요)', () => sig !== 'null' && JSON.stringify(state()?.mem.records.find(x => x.id === id) ?? null) === sig))) return; }
            return commitEdit(m => { m.records = m.records.filter(x => x.id !== id); });
        case 'save-new': return saveNew();
        case 'save-over': return overwriteSave(id);
        // 'load-continue' and 'load-copy' were two names for the same load; kept for old callers.
        case 'load': case 'load-continue': case 'load-copy': return loadSave(id);
        case 'save-rename': return renameSave(id);
        case 'save-export': return exportSave(id);
        case 'find': return findBackups();
        case 'restore': return restoreBackup(id);
        case 'found-close': ui.found = null; return render(true);
        case 'save-del': return deleteSave(id);
        case 'export-room': return exportRoom();
        case 'clear-room': return clearRoom();
        case 'import': return $('#sp_file').trigger('click');
    }
    void st;
}

// ───────── settings panel ─────────

function settingSection(key, content) {
    const group = SETTING_GROUPS[key], saved = settings().settingsOpen[key];
    const open = typeof saved === 'boolean' ? saved : key === 'connection';
    return `<details class="sp-setting-group" data-settings-group="${key}" ${open ? 'open' : ''}>
        <summary><b>${group.title}</b><span class="sp-changed" data-changed-group="${key}"></span><span class="sp-setting-summary" data-settings-summary="${key}"></span></summary>
        <div class="sp-setting-fields">${content}<div class="sp-set-row sp-group-reset"><button type="button" class="menu_button" data-reset-group="${key}">↺ 이 묶음 되돌리기</button></div></div>
    </details>`;
}
// ───────── ⚙ quick settings ─────────
// A short panel in the window for the settings changed most often; they are the same values as the
// extension settings panel. Settings that a running save reads (summarizer, box mode) wait for the
// next save so one save never mixes two models or rules.
const QS_DEFERRED = ['profileId', 'boxMode', 'questMode'];
function applyPendingSettings() {
    const p = ui.pendingSettings;
    if (!p) return;
    ui.pendingSettings = null;
    Object.assign(settings(), p); saveSettings(); fillSettings(); refreshInjection();
}
function quickSettingsHtml() {
    const s = { ...settings(), ...(ui.pendingSettings || {}) };
    const opt = (list, cur) => list.map(([v, l]) => `<option value="${esc(v)}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('');
    const marks = exclusionRules().length;
    // v0.6.75: SavePoint on/off as a console power button (the same setting as 사용 in the full settings).
    const power = `<div class="sp-power ${s.enabled ? 'sp-on' : 'sp-off'}"><span class="sp-power-t"><span class="sp-power-led"></span>SavePoint ${s.enabled ? '켜짐' : '꺼짐'}</span>${btn('power', '', `⏻ ${s.enabled ? 'ON' : 'OFF'}`, s.enabled ? '끄면 기억 주입·새 하이드·체크포인트가 멈춰요. 기록과 이미 숨긴 원문은 그대로예요.' : '켜면 기억 주입·하이드·체크포인트가 다시 작동해요.', 'sp-power-btn')}</div>`;
    return `<div class="sp-qs"><div class="sp-qs-h"><b>⚙ 빠른 설정</b>${btn('qs', '', '✕', '닫기')}</div>
        ${power}
        <label class="sp-f"><span>스킨</span><select data-qs="theme">${opt(Object.entries(THEMES), s.theme)}</select></label>
        <label class="sp-f"><span>주입 상한 (토큰)</span><input type="number" data-qs="budget" min="300" max="100000" value="${esc(s.budget)}"></label>
        <label class="sp-qs-check"><input type="checkbox" data-qs="auto" ${s.auto ? 'checked' : ''}> 체크포인트 (자동 퀵세이브)</label>
        ${s.auto ? `<label class="sp-f"><span>체크포인트 간격 (새 메시지 수)</span><input type="number" data-qs="autoEvery" min="5" max="500" value="${esc(s.autoEvery)}"></label>` : ''}
        <label class="sp-f"><span>하이드</span><select data-qs="hideMode">${opt([['auto', '자동 · 세이브할 때마다'], ['manual', '수동 · 👻 버튼으로'], ['off', '끔 · 기존 하이드 유지']], hideModeOf(s))}</select></label>
        ${hideModeOf(s) !== 'off' ? `<label class="sp-f"><span>하이드하지 않을 최근 메시지</span><input type="number" data-qs="keepRecent" min="0" max="200" value="${esc(s.keepRecent)}"></label>` : ''}
        <label class="sp-f"><span>요약 AI</span><select data-qs="profileId">${opt([['', '메인 API'], ...profiles().map(p => [p.id, p.name])], s.profileId)}</select></label>
        <details class="sp-more" data-group="qs-more" ${ui.savesOpen.get('qs-more') ? 'open' : ''}><summary>더 보기</summary>
            <label class="sp-f"><span>최근 장면 수</span><input type="number" data-qs="recentScenes" min="0" max="20" value="${esc(s.recentScenes)}"></label>
            <label class="sp-f"><span>보관함 방식</span><select data-qs="boxMode">${opt([['notify', '알림 받고 결정'], ['auto', '자동 관리']], s.boxMode)}</select></label>
            <label class="sp-f"><span>퀘스트 수락</span><select data-qs="questMode">${opt(QUEST_MODES, s.questMode)}</select></label>
            <div class="sp-f"><span>기록에서 뺄 부분</span><div class="sp-row">${marks ? `<span>${marks}개 적용 중</span>` : '<span class="sp-dim">없음</span>'}${btn('qs-full', '', '편집 ↗', '전체 설정에서 편집해요')}</div></div>
        </details>
        ${ui.run ? '<div class="sp-set-note">저장 중이에요. 요약 AI·보관함 방식·퀘스트 수락은 다음 저장부터 적용돼요.</div>' : ''}
        <div class="sp-row sp-qs-foot">${btn('qs-full', '', '전체 설정 열기 ↗', '실리태번 확장 설정의 SavePoint를 열어요')}</div></div>`;
}
function setQuick(key, raw, el) {
    const s = settings();
    const value = el?.type === 'checkbox' ? el.checked : el?.type === 'number' ? Number(raw) : raw;
    if (el?.type === 'number' && !Number.isFinite(value)) return;
    if (ui.run && QS_DEFERRED.includes(key)) { (ui.pendingSettings ||= {})[key] = value; toastr.info('저장이 끝난 뒤 적용할게요.', 'SavePoint'); render(); return; }
    s[key] = value; fillSettings();
    // v0.6.54: hide and checkpoint settings take effect the same way as in the full settings.
    if (['hideMode', 'keepRecent', 'auto', 'autoEvery'].includes(key)) return settingsChanged([key]);
    saveSettings();
    if (['budget', 'recentScenes'].includes(key)) refreshInjection();
    render(true);
}
// Opens SillyTavern's extension settings and scrolls to SavePoint (best effort: the panel's markup
// belongs to SillyTavern).
function openFullSettings() {
    const drawer = document.querySelector('#extensions-settings-button .drawer-toggle');
    const content = document.querySelector('#rm_extensions_block');
    if (drawer && content && !content.classList.contains('openDrawer')) drawer.click();
    setTimeout(() => {
        const box = document.getElementById('sp_settings');
        const inner = box?.querySelector('.inline-drawer-content');
        if (inner && getComputedStyle(inner).display === 'none') box.querySelector('.inline-drawer-toggle')?.click();
        box?.scrollIntoView({ block: 'start', behavior: 'smooth' });
        if (!box) toastr.info('실리태번 확장 설정(블록 아이콘)에서 ◆ SavePoint를 열어 주세요.', 'SavePoint');
    }, 250);
}
function settingsHtml() {
    return `<div id="sp_settings" class="sp-settings"><div class="inline-drawer">
        <div class="inline-drawer-toggle inline-drawer-header"><b>◆ SavePoint</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div></div>
        <div class="inline-drawer-content">
            <div class="sp-set-row"><button class="menu_button" id="sp_open">SavePoint 열기</button></div>
            <label class="checkbox_label"><input type="checkbox" data-set="enabled"> 사용 (기억 주입·하이드)</label>
            ${settingSection('connection', `
                <label>요약 AI <select data-set="profileId" id="sp_profiles"></select></label>
                <label class="checkbox_label"><input type="checkbox" data-set="requestStream"> 연결 프로필 응답을 실시간으로 받기</label>
                <label>추론 강도 (채팅 완성 연결 프로필) <select data-set="reasoningEffort"><option value="">프로필 설정 따르기</option><option value="low">낮음 (low)</option><option value="high">높음 (high)</option><option value="max">최대 (max)</option></select></label>
                <div class="sp-set-note">실시간 수신은 사고·본문의 수신량만 표시해요. 기억은 응답과 검사가 끝난 뒤 저장해요. 추론 강도는 API가 지원할 때 적용되며, 메인 API 설정은 바꾸지 않아요.</div>
                <div class="sp-set-row"><button class="menu_button" id="sp_test_connection">짧은 연결 시험</button></div><div class="sp-set-note" id="sp_probe_result">대화 원문을 보내거나 기억을 바꾸지 않고 짧은 요청으로 연결을 시험해요 (API 호출 1회, 최대 60초).</div>
                <label>응답 최대 토큰 <input type="number" data-set="responseLength" min="500" max="64000"></label>
                <label>한 번에 보낼 입력 한도 (글자) <input type="number" data-set="inputChars" min="5000" max="1000000"></label>
                <label title="요청 한 번에 담을 대화 원문의 양이에요(최대 20개 메시지). 늘리면 요청 횟수와 반복되는 지침·장면 분량이 줄고, 대신 한 요청이 길어져요. 입력 한도는 그대로 지켜요.">한 번에 기록할 원문 분량 (글자) <input type="number" data-set="sourceChars" min="2000" max="200000"></label>
                <label title="실시간 수신 중에는 새 사고·본문이 들어올 때마다 이 시간을 다시 세요. 실시간 수신을 확인할 수 없는 요청(메인 API, 실시간 받기 끔)에는 요청 전체의 제한 시간이 돼요.">요청 대기 제한 (초) <input type="number" data-set="timeoutSec" min="5" max="3600"></label>
                <label title="실시간 수신 중 출력이 계속 들어와도 이 시간이 지나면 중단해요.">전체 최대 시간 (분) <input type="number" data-set="timeoutTotalMin" min="1" max="120"></label>
                <div class="sp-set-note">새 출력이 들어오는 동안 대기 제한을 연장해요. 전체 최대 시간에 도달하면 중단해요. 중단된 구간은 저장하지 않고 원문을 그대로 두며, 늦게 도착한 응답은 버려요.</div>
            `)}
            ${settingSection('recording', `
                <label class="checkbox_label"><input type="checkbox" data-set="check"> 기록 후 확인 (모순·원문과 다른 해석을 찾아 경고 · 분량에 따라 추가 요청)</label>
                <label class="checkbox_label"><input type="checkbox" data-set="auto"> 체크포인트 (새 메시지 N개마다 자동 퀵세이브)</label>
                <label>체크포인트 간격 (새 메시지 수, 유저+캐릭터) <input type="number" data-set="autoEvery" min="5" max="500"></label>
                <div class="sp-set-note">마지막 시도 뒤 새 메시지가 간격만큼 쌓이면 실행해요. 저장할 내용은 요청마다 최대 20개·원문 분량 설정(기본 12,000자) 안에서 고르게 나눠 처리해요. 일부 실패도 다음 간격에 이어서 처리하며, 퀵세이브로 바로 저장할 수 있어요.</div>
                <label>체크포인트 여유분 <input type="number" data-set="autoReserve" min="0" max="20"></label>
                <div class="sp-set-note">체크포인트가 기록하지 않고 남겨 둘 최근 메시지 수예요. 스와이프·수정에 대비해요. 퀵세이브는 마지막 메시지까지 기록해요.</div>
                <label>퀘스트 수락 <select data-set="questMode">${QUEST_MODES.map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
                <div class="sp-set-note">확인 후 수락이면 새로 발견한 퀘스트가 💠 메인의 <b>❗ 발견한 퀘스트</b>에 모이고, 근거를 보고 수락·거절해요. 거절은 퀘스트로 관리하지 않는다는 뜻이에요. 원문과 기존 저널은 유지돼요.</div>
                <label data-reset-host="excludeMarks">기록에서 뺄 부분 (한 줄에 하나)</label>
                <textarea data-set="excludeMarks" rows="3" class="text_pole" placeholder="thoughts&#10;[생각] ~ [/생각]"></textarea>
                <div class="sp-set-note">태그 이름을 적으면 그 태그 블록을 통째로, <code>시작 ~ 끝</code>으로 적으면 그 사이를 요약 AI에게 보내지 않아요. 채팅 원문은 그대로이고, 적은 뒤 새로 기록하는 것부터 적용돼요.</div>
            `)}
            ${settingSection('injection', `
                <label>주입 상한 (토큰) <input type="number" data-set="budget" min="300" max="100000"></label>
                <label>오래된 장면 제목 목록 상한 (토큰) <input type="number" data-set="titleCap" min="0" max="20000"></label>
                <label>자세히 넣을 최근 장면 수 <input type="number" data-set="recentScenes" min="0" max="20"></label>
                <label class="checkbox_label"><input type="checkbox" data-set="recall"> 상세 기억 회상 (관련된 예전 장면의 영어 노트)</label>
                <label class="checkbox_label"><input type="checkbox" data-set="rawRecall"> 원문 회상 (예전 원문 일부를 그대로, 한국어 섞일 수 있음)</label>
                <label>주입 위치 <select data-set="position"><option value="2">메인 프롬프트 앞</option><option value="0">메인 프롬프트 뒤</option><option value="1">채팅 안 (깊이)</option></select></label>
                <label>깊이 <input type="number" data-set="depth" min="0" max="999"></label>
                <label>역할 <select data-set="role"><option value="0">시스템</option><option value="1">사용자</option><option value="2">어시스턴트</option></select></label>
            `)}
            ${settingSection('storage', `
                <label>하이드 방식 <select data-set="hideMode">${HIDE_MODES.map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
                <div class="sp-set-note">수동이면 기록은 그대로 하고, 기록된 원문은 위쪽 상태 칸의 <b>👻 하이드</b>를 누를 때만 숨겨요. 누른 뒤 새로 기록한 메시지는 다음에 누를 때까지 보여요. 끄면 새로 숨기지 않고, 이미 숨긴 메시지는 그대로 둬요. 한 번 숨긴 원문은 리와인드·불러오기·리셋·원문 변경으로 기억에서 빠질 때만 다시 보여요.</div>
                <label>하이드하지 않을 최근 메시지 <input type="number" data-set="keepRecent" min="0" max="200"></label>
                <div class="sp-set-note">전체 대화에서 숨기지 않을 최근 메시지 수예요. 자동·수동 모두 새로 숨길 때 지켜요(늘려도 이미 숨긴 메시지는 그대로예요). 미저장 메시지는 이 설정과 관계없이 숨기지 않아요.</div>
                <label>오토세이브를 보관할 방 수 (방마다 최근 3개) <input type="number" data-set="autoKeep" min="1" max="500"></label>
                <label>보관함 방식 (직접 보관한 물건이 다시 쓰일 때) <select data-set="boxMode"><option value="notify">알림 받고 결정 · 보관함에 두고 꺼내기 안내</option><option value="auto">자동 관리 · 인벤토리로 꺼냄</option></select></label>
                <div class="sp-set-note">이야기가 넣은 물건(다 쓰거나 잃어버린 것)은 되찾으면 방식과 상관없이 돌아와요. 🔒를 건 물건은 항상 보관함에 두고 알림도 띄우지 않아요. 방식을 바꿔도 이미 보관함에 있는 물건을 한꺼번에 꺼내지 않아요.</div>
                <label class="checkbox_label"><input type="checkbox" data-set="askResume"> 새 채팅에서 이어하기 물어보기 (같은 캐릭터의 다른 방에 세이브가 있을 때)</label>
            `)}
            ${settingSection('appearance', `
                <label>스킨 <select data-set="theme">${Object.entries(THEMES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
                <label>처음 여는 탭 <select data-set="firstTab">${Object.entries(FIRST_TABS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
                <label class="checkbox_label"><input type="checkbox" data-set="showKo"> 한국어 보기</label>
            `)}
            ${settingSection('advanced', `
                <div class="sp-set-note">요약 AI에게 주는 기록 지침이에요. 데이터 목록과 응답 형식은 지침 뒤에 자동으로 붙어서, 고쳐도 저장 형식은 깨지지 않아요. 다만 <b>한 번 고치면 그 뒤 버전에서 좋아진 기본 지침이 자동으로 적용되지 않아요.</b> 지운 규칙만큼 기록 품질이 달라질 수 있어요.</div>
                <label data-reset-host="guide">기록 지침 (영어 권장, {{char}} {{user}} 사용 가능)</label>
                <textarea data-set="guide" rows="10" class="text_pole"></textarea>
                <div class="sp-set-note" id="sp_guide_note"></div>
            `)}
        </div></div></div>`;
}
// 'default' (follows new versions), 'edited' (edited from the current default), 'stale' (edited from
// an older default, or before v0.6.39 when the base was not noted).
function guideState() {
    const s = settings();
    if (!s.guide || s.guide === DEFAULT_GUIDE) return 'default';
    return s.guideBase === guideHash(DEFAULT_GUIDE) ? 'edited' : 'stale';
}
function updateSettingsSummaries() {
    const gs = guideState();
    $('#sp_guide_note').html(gs === 'default' ? '기본 지침을 쓰는 중이에요. 새 버전에서 기본 지침이 바뀌면 자동으로 따라가요.'
        : gs === 'edited' ? '직접 고친 지침을 쓰는 중이에요. ↺로 기본 지침으로 돌아갈 수 있어요.'
        : '<span class="sp-warn">⚠ 직접 고친 지침을 쓰는 동안 기본 지침이 새로 바뀌었어요(또는 고친 시점을 알 수 없어요).</span> ↺를 누르면 새 기본 지침으로 바뀌어요. 고친 내용은 사라지니 필요하면 먼저 복사해 두세요.');
    const s = settings();
    const summaries = {
        connection: `${profileLabel()} · 대기 ${s.timeoutSec}초 · 최대 ${s.timeoutTotalMin}분`,
        recording: `${s.auto ? s.autoEvery + '개마다 · 여유분 ' + s.autoReserve + '개' : '체크포인트 꺼짐'} · 확인 ${s.check ? '켜짐' : '꺼짐'}${exclusionRules().length ? ` · 뺄 부분 ${exclusionRules().length}개` : ''} · 퀘스트 ${s.questMode === 'confirm' ? '확인 후' : '자동'}`,
        injection: `${Number(s.budget).toLocaleString()}토큰 · 최근 ${s.recentScenes}장면`,
        storage: `${hideModeOf(s) === 'off' ? '하이드 꺼짐' : `하이드 ${hideModeOf(s) === 'manual' ? '수동' : '자동'} · 최근 ${s.keepRecent}개 남김`} · 보관 ${s.autoKeep}개 방`,
        appearance: `${THEMES[s.theme] || THEMES.jrpg} · ${s.showKo ? '한국어' : 'EN'}`,
        advanced: guideState() === 'default' ? '기본 지침' : guideState() === 'stale' ? '⚠ 새 기본 지침 있음' : '직접 고친 지침',
    };
    $('#sp_settings [data-settings-summary]').each(function () { this.textContent = summaries[this.dataset.settingsSummary]; });
    updateChangeMarks();
}
// Defaults stay out of sight: a field shows ↺ only after it was changed (the default is in its
// tooltip), and a group shows how many of its settings differ, with one button to undo them.
const isChanged = k => JSON.stringify(settings()[k]) !== JSON.stringify(DEFAULTS[k]);
function defaultLabel(k) {
    const v = DEFAULTS[k], field = document.querySelector(`#sp_settings [data-set="${k}"]`);
    if (typeof v === 'boolean') return v ? '켜짐' : '꺼짐';
    if (k === 'guide') return '기본 지침';
    if (field?.tagName === 'SELECT') return field.querySelector(`option[value="${CSS.escape(String(v))}"]`)?.textContent || String(v);
    return typeof v === 'number' ? v.toLocaleString() : String(v);
}
function updateChangeMarks() {
    $('#sp_settings [data-reset-key]').each(function () {
        const k = this.dataset.resetKey;
        this.hidden = !isChanged(k);
        this.title = `기본값(${defaultLabel(k)})으로 되돌리기`;
    });
    for (const [key, group] of Object.entries(SETTING_GROUPS)) {
        const n = group.keys.filter(isChanged).length;
        $(`#sp_settings [data-changed-group="${key}"]`).text(n ? `변경 ${n}` : '').toggle(!!n);
        $(`#sp_settings [data-settings-group="${key}"] .sp-group-reset`).toggle(!!n);
    }
}
function settingsChanged(keys) {
    // v0.6.49: a switch to manual starts from what is hidden now (older manual ranges no longer count).
    if (keys.includes('hideMode') && settings().hideMode === 'manual') settings().hideManualAt = Date.now();
    saveSettings();
    if (keys.some(k => ['hideMode', 'keepRecent', 'enabled'].includes(k)) && gateOpen()) syncHide();
    if (keys.some(k => ['auto', 'autoEvery', 'autoReserve', 'enabled'].includes(k))) scheduleAuto();
    if (keys.includes('enabled')) { installLootBar(); paintKeep(); }
    updateSettingsSummaries(); refreshInjection(); render(true);
}

function fillProfiles() {
    const sel = $('#sp_profiles');
    if (!sel.length) return;
    const cur = settings().profileId;
    sel.html(`<option value="">메인 API</option>${profiles().map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}`);
    sel.val(profiles().some(p => p.id === cur) ? cur : '');
}
function fillSettings() {
    const s = settings();
    $('#sp_settings [data-set]').each(function () {
        const k = this.dataset.set;
        if (this.type === 'checkbox') this.checked = !!s[k];
        else $(this).val(String(s[k] ?? ''));
    });
    fillProfiles();
    updateSettingsSummaries();
}
// v0.7.1: the settings box goes in the left column (other extensions sit there too), and its place is
// taken as soon as this file loads, so the loading_order in manifest.json decides where it shows.
function settingsColumn() {
    if (typeof document === 'undefined') return null;
    return document.getElementById('extensions_settings') || document.getElementById('extensions_settings2');
}
(function takeSettingsSlot() {
    const col = settingsColumn();
    if (!col || document.getElementById('sp_settings_slot')) return;
    const slot = document.createElement('div');
    slot.id = 'sp_settings_slot';
    col.appendChild(slot);
})();
function addSettingsUI() {
    if ($('#sp_settings').length) return;
    $(document.getElementById('sp_settings_slot') || settingsColumn()).append(settingsHtml());
    $('#sp_settings [data-set]').each(function () {
        const k = this.dataset.set;
        if (k === 'enabled' || !(k in DEFAULTS)) return;
        const named = $(`#sp_settings [data-reset-host="${k}"]`);
        const host = named.length ? named : $(this).closest('label');
        host.addClass('sp-has-reset').append($('<button type="button" class="sp-field-reset" hidden>↺</button>').attr('data-reset-key', k).attr('aria-label', '기본값으로 되돌리기'));
    });
    fillSettings();
    document.getElementById('sp_settings').addEventListener('toggle', e => {
        const d = e.target;
        if (!d.matches?.('details[data-settings-group]')) return;
        const key = d.dataset.settingsGroup;
        if (settings().settingsOpen[key] === d.open) return;
        settings().settingsOpen[key] = d.open; saveSettings();
    }, true);
    $('#sp_settings').on('click', '[data-reset-group]', function () {
        const group = SETTING_GROUPS[this.dataset.resetGroup];
        if (!group) return;
        const s = settings();
        for (const key of group.keys) s[key] = clone(DEFAULTS[key]);
        fillSettings(); settingsChanged(group.keys);
        toastr.info(group.title + ' 설정을 기본값으로 되돌렸어요.');
    });
    $('#sp_settings').on('click', '[data-reset-key]', function (e) {
        e.preventDefault(); e.stopPropagation();
        const k = this.dataset.resetKey;
        settings()[k] = clone(DEFAULTS[k]);
        fillSettings(); settingsChanged([k]);
    });
    $('#sp_settings').on('input change', '[data-set]', function () {
        const k = this.dataset.set, s = settings();
        s[k] = this.type === 'checkbox' ? this.checked : this.type === 'number' || ['position', 'role'].includes(k) ? Number(this.value) : this.value;
        if (k === 'guide') s.guideBase = guideHash(DEFAULT_GUIDE);   // which default this edit started from
        settingsChanged([k]);
    });
    $('#sp_open').on('click', openWindow);
    $('#sp_test_connection').on('click', () => testConnection().catch(reportError));
}

// ───────── saving banner (game-style "저장 중입니다…") ─────────
// Shown above the chat while a save or another AI task runs, so leaving the room (which cancels it)
// is a choice the reader can see. It wears the status window's theme, never blocks the chat, opens
// SavePoint when pressed, and is hidden while the SavePoint window itself is open.
const BANNER = {
    save: ['저장 중입니다…', '다른 채팅방으로 이동하면 저장이 취소돼요'],
    auto: ['체크포인트 저장 중…', '다른 채팅방으로 이동하면 저장이 취소돼요'],
    check: ['기록 확인 중입니다…', '다른 채팅방으로 이동하면 확인이 취소돼요 (기억은 이미 저장됐어요)'],
    other: ['기억 정리 중입니다…', '다른 채팅방으로 이동하면 이 작업이 취소돼요'],
};
let bannerTimer = null;
function saveBanner() {
    if (typeof document === 'undefined' || !document.body) return null;
    let el = document.getElementById('sp_save_banner');
    if (!el) {
        el = document.createElement('div');
        el.id = 'sp_save_banner'; el.className = 'sp-window sp-save-banner'; el.hidden = true;
        el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite');
        el.innerHTML = '<span class="sp-sb-icon"></span><div class="sp-sb-text"><div class="sp-sb-title"></div><div class="sp-sb-sub"></div><div class="sp-sb-news" hidden></div></div><button type="button" class="sp-sb-close" aria-label="배너 닫기" title="닫기" hidden>✕</button>';
        // v0.6.53: ✕ closes a result. v0.7.5-a17: it also tucks away a running task's banner (which can cover another
        // window's buttons); the task goes on, the banner stays away until that task ends, and its result shows as usual.
        el.querySelector('.sp-sb-close').onclick = e => { e.stopPropagation(); if (el.dataset.tone === 'running' && !el.dataset.flash) ui.bannerOff = ui.run; clearTimeout(bannerTimer); delete el.dataset.flash; delete el.dataset.flashRoom; el.hidden = true; };
        el.onclick = () => {
            // A failure notice opens the window with the failure details unfolded, and is then done.
            if (el.dataset.tone === 'warning') { ui.revealFailure = true; ui.savesOpen.set('hud-autofail', true); ui.savesOpen.set('hud-err', true); }
            // New found quests: open 💠 메인 with the list unfolded.
            if (el.dataset.flash && el.dataset.goto && hasChat()) openResult(el.dataset.goto);
            if (el.dataset.flash) { clearTimeout(bannerTimer); delete el.dataset.flash; delete el.dataset.flashRoom; el.hidden = true; }
            openWindow();
        };
        document.body.append(el);
        // On phones the on-screen keyboard scrolls the page under a fixed banner; keep it inside the
        // part of the page that is actually visible.
        window.visualViewport?.addEventListener?.('resize', () => placeSaveBanner(el));
        window.visualViewport?.addEventListener?.('scroll', () => placeSaveBanner(el));
        document.addEventListener?.('visibilitychange', showPendingBanner);
    }
    el.setAttribute('data-theme', settings().theme in THEMES ? settings().theme : 'jrpg');
    return el;
}
function placeSaveBanner(el) {
    if (!el || el.hidden) return;
    const top = window.visualViewport?.offsetTop || 0;
    el.style.top = top > 1 ? `${Math.round(top + 8)}px` : '';
}
// A result that arrives while the page is not visible (phone locked, another app) waits until it is.
let pendingBanner = null;
function showPendingBanner() {
    if (document.hidden || !pendingBanner) return;
    const p = pendingBanner; pendingBanner = null;
    if (p.room === String(roomKey())) flashSaveBanner(p.text, { tone: p.tone, goto: p.goto, news: p.news });
}
function setBanner(el, { icon, title, count = '', sub, news = '', closable = false }) {
    el.querySelector('.sp-sb-icon').className = `sp-sb-icon ${icon}`;
    el.querySelector('.sp-sb-title').innerHTML = `${esc(title)}${count ? ` <b>${esc(count)}</b>` : ''}`;
    el.querySelector('.sp-sb-sub').textContent = sub;
    el.querySelector('.sp-sb-sub').hidden = !sub;
    const n = el.querySelector('.sp-sb-news'); n.innerHTML = newsHtml(news); n.hidden = !news;
    el.querySelector('.sp-sb-close').hidden = !closable;
    el.hidden = false;
    placeSaveBanner(el);
}
function updateSaveBanner() {
    const el = saveBanner();
    if (!el) return;
    if (el.dataset.flash) {
        // A finished-notice gives way at once to a new task or to another room.
        if ((ui.run && BANNER[ui.run.kind]) || el.dataset.flashRoom !== String(roomKey())) { clearTimeout(bannerTimer); delete el.dataset.flash; delete el.dataset.flashRoom; }
        else return;
    }
    const run = ui.run, text = run && BANNER[run.kind];
    if (!text || ui.open || !settings().enabled || run.key !== roomKey() || ui.bannerOff === run) { el.hidden = true; return; }
    const m = String(ui.progress || '').match(/(\d+)\/(\d+)메시지/);
    el.dataset.tone = 'running';
    setBanner(el, { icon: 'sp-sb-spin', title: text[0], count: m ? `${m[1]}/${m[2]}` : '', sub: text[1], closable: true });
}
// `NEW 🎒 2 · 👥 1 · ❗ …` with the NEW part styled like the badge on 💠 메인.
function newsHtml(news) {
    if (!news) return '';
    const rest = String(news).replace(/^NEW\s*/, '');
    return `${newBadge}${rest.split(' · ').map(p => `<span class="sp-news-p">${esc(p)}</span>`).join('<span class="sp-dim"> · </span>')}`;
}
// A tap on a result: 💠 메인 with the last save's changes unfolded (and found quests, when there are).
function openResult(goto) {
    (ui.roomTabs ||= new Map()).set(roomKey(), 'main');
    ui.savesOpen.set('main-changes', true);
    if (goto === 'main-quests') ui.savesOpen.set('main-quests', true);
}
const RESULT_MS = 6000;
function flashSaveBanner(text, { tone = 'success', goto = '', news = '' } = {}) {
    const el = saveBanner();
    if (!el) return;
    clearTimeout(bannerTimer);
    if (!settings().enabled) { delete el.dataset.flash; el.hidden = true; return; }
    // A result that arrives while the page is not seen waits, and its time starts when it is seen.
    if (typeof document !== 'undefined' && document.hidden) { pendingBanner = { text, tone, goto, news, room: String(roomKey()) }; return; }
    // v0.6.53: with the window open, the same result is one line at the top of its status panel.
    if (ui.open) { delete el.dataset.flash; el.hidden = true; showHudResult(text, { tone, goto, news }); return; }
    const [title, ...rest] = text.split(' · ');
    el.dataset.flash = '1'; el.dataset.flashRoom = String(roomKey());
    el.dataset.tone = tone; el.dataset.goto = goto || '';
    setBanner(el, { icon: tone === 'warning' ? 'sp-sb-warn' : tone === 'info' ? 'sp-sb-info' : 'sp-sb-done', title, news, closable: true,
        sub: [...rest, ...(tone === 'warning' ? ['눌러서 자세히 보기'] : news ? ['눌러서 최근 변화 보기'] : [])].join(' · ') });
    // A failure stays until it is tapped or closed, a new save starts, or the room changes; other results fade.
    if (tone !== 'warning') bannerTimer = setTimeout(() => { delete el.dataset.flash; delete el.dataset.flashRoom; updateSaveBanner(); }, news ? RESULT_MS : 3500);
}
let hudResultTimer = null;
function showHudResult(text, { tone, goto, news }) {
    clearTimeout(hudResultTimer);
    ui.hudResult = { text, tone, goto, news, room: String(roomKey()) };
    if (tone !== 'warning') hudResultTimer = setTimeout(() => { ui.hudResult = null; if (ui.open) render(); }, news ? RESULT_MS : 3500);
    render();
}
function hudResultHtml() {
    const r = ui.hudResult;
    if (!r || r.room !== String(roomKey())) return '';
    const [title] = r.text.split(' · ');
    return `<div class="sp-hud-result sp-hud-result-${r.tone === 'warning' ? 'warn' : 'ok'}"><button type="button" class="grow" data-act="hud-result">${r.tone === 'warning' ? '⚠' : '✔'} ${esc(title)}${r.news ? ` <span class="sp-dim">·</span> ${newsHtml(r.news)}` : ''}</button><button type="button" class="x" data-act="hud-result-close" aria-label="닫기" title="닫기">✕</button></div>`;
}
// A save cut off by leaving the room is remembered per room until that room saves again.
function clearInterrupted(room) {
    const map = settings().interrupted;
    if (map && room && map[room]) { delete map[room]; saveSettings(); }
}
function noteLeftDuringRun(run) {
    if (!run || !BANNER[run.kind] || run.key === roomKey()) return;
    const name = `‘${run.roomName}’ 방을 나가서`;
    if (run.kind === 'save') {
        const saved = run.st.lastIndex >= run.from ? `끝난 부분(#${run.from}–#${run.st.lastIndex})은 저장됐고, ` : '저장된 부분은 없어요. ';
        settings().interrupted[run.key] = { at: Date.now(), from: run.st.lastIndex + 1 }; saveSettings();
        toastr.warning(`${name} 저장을 멈췄어요. ${saved}나머지는 그 방에서 다시 세이브해 주세요.`, 'SavePoint · 저장이 취소됐어요', { timeOut: 12000 });
    } else if (run.kind === 'auto') {
        toastr.warning(`${name} 체크포인트를 멈췄어요. 저장된 구간은 유지하고, 다음 간격에 이어서 처리해요. 퀵세이브로 바로 저장할 수 있어요.`, 'SavePoint · 자동 저장 취소', { timeOut: 10000 });
    } else if (run.kind === 'check') {
        toastr.info(`${name} 기록 확인을 멈췄어요. 기억은 이미 저장돼 있어요.`, 'SavePoint', { timeOut: 8000 });
    } else {
        toastr.info(`${name} 진행 중이던 기억 정리를 멈췄어요. 바뀐 내용은 없어요.`, 'SavePoint', { timeOut: 8000 });
    }
}
function interruptedNote(st) {
    const it = settings().interrupted?.[roomKey()];
    if (!it || !st) return null;
    if (st.lastIndex >= chat().length - 1) { clearInterrupted(roomKey()); return null; }
    return it;
}

// ───────── events ─────────

function onChatChanged() {
    const leaving = ui.run;
    // v0.7.0-b3a2b (b3 design): the room left, as far as its memory was confirmed (its id, rev and receipt). SillyTavern opens a
    // room renamed while it is open under its new name first, then tells of the rename (onChatRenamed): that rename record gets
    // it as the proof the memory moved with it (decideRoom row 5). Kept only for that next notice.
    // v0.7.0-b3a2b1 (review of b3a2b, P1-1): not while the room is stopped (`line.stop`: a conflict seen at its first write keeps the
    // other body's receipt, an unconfirmed write or link): what it holds then is no proof of the room's own memory.
    leftRoom = home.epoch === roomEpoch && home.key && home.status === 'linked' && home.id && home.line?.seen?.wid && !home.line.unread && !home.line.pending && !home.line.stop
        ? { addr: home.key, id: home.id, rev: home.line.seen.rev, wid: home.line.seen.wid, at: Date.now() } : null;
    roomEpoch++; cancelRun(); clearTimeout(autoTimer);
    sendEnd();   // v0.7.0-c1: a question open for the room left is answered (no reply), a group's "이번만" ends
    // v0.7.0-b1: the room left takes its memory (and so its briefing) with it; the new one is linked once its chat file is checked.
    home = newHome();
    noteLeftDuringRun(leaving);
    clearTimeout(persistTimer); clearTimeout(chatSaveTimer); clearTimeout(sourceTimer);
    ui.edit = null; ui.checkEdit = null; ui.lastError = null; ui.lastFix = null; ui.lastSplit = null; ui.copyText = null; ui.found = null; mainGenerating = false;
    document.querySelector?.('#sp_loot_dialog')?.close();
    hideResume(); clearTimeout(resumeTimer);
    // v0.6.58: the event only starts the check. SillyTavern can send it after a room failed to load;
    // what used to run here (branch memory, source check, hiding, "continue?") waits for roomOpened().
    startRoomCheck();
    refreshInjection(); render(true); installLootBar(); updateSaveBanner();
}
// ───────── new chat: continue or start fresh ─────────
// A new chat of a character that has saves in other rooms gets a small choice near the top:
// 이어하기 (pick one of those saves) or 새로 하기 (nothing changes; not asked again in this room).
let resumeTimer = null;
function resumeChoices() {
    const s = settings();
    if (!s.enabled || !s.askResume || !hasChat() || ui.run || !gateOpen()) return [];
    const room = roomKey();
    if (s.resumeDismissed?.[room] || hasMemory(state()?.mem)) return [];
    const list = chat();
    if (list.length > 1 || (list.length === 1 && list[0].is_user)) return [];
    const all = listSaves();
    // v0.6.48: a room that has its own saves (QUICK, AUTO or FILE) is not a new chat, even when its
    // messages or memory are not on the page yet (seen while a long chat was still opening).
    if (all.some(x => sameRoom(x.room))) return [];
    const charKey = charInfo()?.key || '';
    const saves = all.filter(x => !sameRoom(x.room) && roomChar(x.room) === charKey);
    // QUICK first (newest), then FILE slots, then the newest AUTO of each room.
    const seen = new Set();
    const autos = saves.filter(x => x.auto).sort((a, b) => b.updated - a.updated).filter(x => !seen.has(x.room) && seen.add(x.room));
    return [...saves.filter(x => x.quick).sort((a, b) => b.updated - a.updated),
        ...saves.filter(x => !x.auto && !x.quick).sort((a, b) => b.updated - a.updated), ...autos].slice(0, 8);
}
function hideResume() { const el = document.getElementById('sp_resume'); if (el) el.hidden = true; }
function offerResume(open = false) {
    const choices = resumeChoices();
    let el = document.getElementById('sp_resume');
    if (!choices.length) { if (el) el.hidden = true; return; }
    if (!el) { el = document.createElement('div'); el.id = 'sp_resume'; el.className = 'sp-window sp-resume-prompt'; document.body.appendChild(el); }
    el.setAttribute('data-theme', settings().theme in THEMES ? settings().theme : 'jrpg');
    const row = sv => `<button class="sp-resume-pick interactable" data-resume="${esc(sv.id)}"><span class="sp-slot">${slotKind(sv)}</span>
        <span class="sp-resume-t">${saveTitle(sv) ? `🎬 ${esc(saveTitle(sv))}` : esc(sv.name)}</span><span class="sp-resume-m">🗝️ ${esc(roomLabel(sv.room))} · ${fmtDate(sv.updated)}</span></button>`;
    el.innerHTML = `<div class="sp-resume-h"><b>이어서 할까요?</b><span class="sp-dim">${esc(charInfo()?.name || '이 캐릭터')}의 다른 방에 세이브가 있어요.</span></div>
        ${open ? `<div class="sp-resume-list">${choices.map(row).join('')}</div>` : ''}
        <div class="sp-resume-btns">${open ? '' : '<button class="sp-btn sp-primary interactable" data-resume-act="open">▶ 불러오기</button>'}<button class="sp-btn interactable" data-resume-act="fresh">✦ 새로 하기</button><button class="sp-btn interactable" data-resume-act="later" title="닫기 (다음에 이 방을 열면 다시 물어요)">✕</button></div>`;
    el.hidden = false;
    el.onclick = async e => {
        // The room may have finished opening since the question appeared: ask again before acting.
        if (!resumeChoices().length) { hideResume(); return; }
        const pick = e.target.closest('[data-resume]'), act = e.target.closest('[data-resume-act]')?.dataset.resumeAct;
        if (pick) { hideResume(); await loadSave(pick.dataset.resume); return; }
        if (act === 'open') return offerResume(true);
        if (act === 'fresh') {
            const d = settings().resumeDismissed ||= {};
            d[roomKey()] = Date.now();
            // Keep the list short: only the most recent rooms are remembered.
            const keys = Object.keys(d).sort((a, b) => d[b] - d[a]);
            for (const k of keys.slice(300)) delete d[k];
            saveSettings();
        }
        hideResume();
    };
}
function onSourceChanged() {
    clearTimeout(sourceTimer);
    const epoch = roomEpoch;
    sourceTimer = setTimeout(async () => {
        if (epoch !== roomEpoch || !hasChat()) return;
        // v0.6.58: a room that is not confirmed yet is checked again first (it may have finished opening).
        if (!gateOpen() && !(await roomReady())) return;
        if (epoch !== roomEpoch) return;
        reconcile(); syncHide(); refreshInjection(); render();
    }, 150);
}
// ───────── send guard (v0.7.0-c1) ─────────
// A normal send whose reply would leave out originals SavePoint hid (marked `savepointHidden`, so left out of the messages sent)
// that the memory the briefing is made from does not cover: the reply would see neither the original nor its summary. Asked once,
// in SillyTavern's generation interceptor (after the user's message is in the chat and the messages to send were copied; before
// the prompt is put together): `취소` (or closing the window, or an error) stops that reply, the message sent stays in the chat;
// `이번만 그대로 답변 만들기` lets it go. Regenerate, swipe, continue and impersonate are only told (stopping them is not safe: a
// regenerate removes the old reply first). What counts is what goes into the reply, not why the room stopped: a room whose saving
// stopped but whose memory covers its hides passes; the briefing's own budget (old scenes cut short or left out) is no gap.
// A group's "이번만" holds for the replies that send started (until GROUP_WRAPPER_FINISHED), asked again if the gap changes.
// v0.7.0-c1a (review of c1, P1): in a group only the replies of a send are asked. SillyTavern's group regenerate removes the old
// replies first and then runs each member as 'normal', and auto mode runs them as 'normal' too: stopping those would lose the
// removed replies. A send passes through Generate first (GENERATION_AFTER_COMMANDS, reached only when no slash command ended it,
// outside a group run): that leaves a candidate, which the group run starting next takes once (sendGroup). A new generation, a
// deleted message (a regenerate deletes before it runs), the end of a generation or a room change drops an unused candidate.
// (P2-2) A dry run never reaches the interceptor (SillyTavern skips it), so nothing is kept for it.
// v0.7.0-c1b (review of c1a, P1): a regenerate deletes the old replies, then waits (the members are read) before its run starts:
// a send made in that gap leaves a candidate the regenerate's run would take. So a message deleted in a group room marks the room
// (sendCut, kept through generation starts and ends) and the next group run there takes the mark instead: no candidate, that whole
// run only told. A message deleted by hand makes the first send after it only told too (SillyTavern names no request for a run).
// v0.7.0-c1c (review of c1b, P1): the mark could be taken by another run first (a quiet or auto run, or a send's, starting while
// the regenerate still waits for its members), and the regenerate's run then took the next send's candidate and asked. Nothing
// SillyTavern sends tells when every such waiting regenerate is over (a run's end, or reopening the room, does not end it), so a
// group room where a message was deleted stays marked (sendCuts, by room) until the page reloads: its runs are never asked or
// stopped. The gap is still worked out, and a reply that leaves out what the briefing does not cover is told once per run.
// v0.7.0-c1d (review of c1c, P1): the mark by room was lost when the room was renamed (SillyTavern renames the room it shows
// before it reads the chat again), and a waiting regenerate may also go on in another group room. So a message deleted in any
// group room marks the whole tab (sendCut) until the page reloads: every group run is told, never asked or stopped. A message
// deleted in a 1:1 chat does not mark it, and does not take the mark away either.
let genCount = 0;                   // non-dry generations started (any type)
let sendAllow = null;               // a group's "이번만": { key, epoch, sig }
let sendCand = null;                // a send through Generate, not yet taken by a group run: { key, epoch, n }
let groupOn = false;                // a group run is going (GROUP_WRAPPER_STARTED .. FINISHED)
let sendGroup = null;               // that run is a send's: { key, epoch }
let sendCut = false;                // v0.7.0-c1d: a message was deleted in a group room in this tab (until the page reloads)
// v0.7.0-c1a (review of c1, P2-1): the SavePoint hides at the start of the generation (after its own hide pass), each with its
// message: a hide taken away before the interceptor is still left out of the messages SillyTavern copied, so it stops that reply.
// v0.7.0-c1b (review of c1a, P2): unless the copy the interceptor gets surely has that original (sendHas). SillyTavern's copy makes
// new message objects but keeps each one's `extra`: so the `extra` of the start (or, for a hide put back after the copy, of now)
// found exactly once in the copy, and held by no other message of the chat, is that original sent. Anything else is not known:
// the stop (or the question) stays as it was.
// v0.7.0-c1c (review of c1b, P2·P3): the chat and the copy are counted once per check (sendHasOf), not once per hide; an `extra`
// two messages shared at the start (`shared`) is no proof, even if one of them was given a new one since.
// v0.7.0-c1d (review of c1c, P2): each check holds the start of its own generation (taken when it begins), not this value: another
// generation starting while it waits would put a new one here.
let sendStart = null;               // { n, key, epoch, list: [[i, m, extra]], shared: Set of extra }
let sendAsk = null;                 // the question open now: { key, epoch, end }
const SEND_WAIT_MS = 5000;
const SEND_TAIL = ' 다시 답변을 받으려면 입력칸이 비어 있는지 먼저 확인하고 보내기를 눌러 주세요. 실리태번의 빈 전송 문구 설정이 켜져 있으면 그 문구가 새 글로 추가돼요.';
const SEND_GROUP_TAIL = ' 그룹에서는 실리태번의 캐릭터 답하기 버튼도 쓸 수 있어요. 이때도 입력칸의 글은 함께 보내지고, 빈 전송 문구가 추가될 수 있어요.';
const SEND_TEXT = {
    cancel: '이번 답변은 만들지 않았어요. 보낸 글은 채팅에 남아 있어요.',
    changed: '확인하는 사이 이 방의 기억이나 숨김이 바뀌어서, 이번 답변은 만들지 않았어요. 보낸 글은 채팅에 남아 있어요.',
    moved: '답변 전에 확인하는 사이 방이 바뀌어서, 그 방의 답변은 만들지 않았어요.',
    error: '답변 전 확인에서 오류가 나서, 이번 답변은 만들지 않았어요. 보낸 글은 채팅에 남아 있어요.',
};
const sendTypeAsked = type => type === undefined || type === 'normal';
function hiddenMarked() { return chat().map((m, i) => (m?.is_system && m.extra?.[HIDE_KEY] ? i : -1)).filter(i => i >= 0); }
// The hidden originals (from `hidden`) the briefing would not cover now, and what that was worked out from (room, memory, gap).
function sendGap(hidden) {
    const st = liveState(), s = settings();
    const brief = !!(s.enabled && st && hasChat() && !st.review && hasMemory(st.mem));
    const floor = brief ? st.lastIndex : -1;
    const gap = hidden.filter(i => i > floor);
    const mem = st ? [homeHere() ? home.id : null, st.rev ?? null, st.lastIndex, !!st.review, brief] : null;
    return { gap, sig: JSON.stringify([roomKey(), roomEpoch, mem, gap]) };
}
function sendRanges(list) {
    const out = [];
    for (const i of list) { const last = out[out.length - 1]; if (last && i === last[1] + 1) last[1] = i; else out.push([i, i]); }
    return out.map(([a, b]) => (a === b ? `#${a}` : `#${a}–#${b}`)).join(', ');
}
function sendWhy() {
    if (!homeHere() || home.status === 'opening' || home.status === 'idle') return '이 방의 기억 파일을 아직 찾지 못했어요.';
    if (home.status === 'held') return '이 방의 기억을 보류했어요.';
    if (home.status === 'readFail') return '이 방의 기억 파일을 읽지 못했어요.';
    if (home.status === 'stopped') return '이 방의 기억 파일을 만드는 중에 멈췄어요.';
    if (home.status === 'new') return '이 방에는 아직 기억이 없는데, 원문이 SavePoint 숨김으로 남아 있어요(숨김이 복사됐을 수 있어요).';
    if (home.h2?.why === 'source') return '기록한 원문이 바뀌어서, 바뀐 곳부터는 기억이 덮지 못해요.';
    if (home.h2) return '기억이 기록하지 않은 메시지가 SavePoint 숨김으로 남아 있어요.';
    if (liveState()?.review) return '기억이 검토 상태라 브리핑이 들어가지 않아요.';
    return '기억이 그 메시지까지 기록하지 않았어요.';
}
function sendAskText(gap) {
    return `이번 답변에는 숨긴 원문 ${sendRanges(gap)}(${gap.length}개)이 빠지고, 그 부분의 기억 브리핑도 들어가지 않아요. 이유: ${sendWhy()}\n\n`
        + '그래도 이번만 그대로 답변을 만들까요? 취소하면 보낸 글은 채팅에 남고 답변만 만들지 않아요.\n'
        // v0.7.0-c2b: where to go after cancelling — the window's own notice for the reason (no fix listed here).
        + '취소한 뒤 SavePoint 창에서 원인을 확인하고, 안내에 따라 정리해 주세요.';
}
// The question, answered false when the room changes (the window may stay open: its answer is then ignored).
function sendConfirm(text, key, epoch) {
    return new Promise(res => {
        let done = false;
        const ask = { key, epoch, end: v => { if (done) return; done = true; if (sendAsk === ask) sendAsk = null; res(v); } };
        sendAsk = ask;
        const c = ctx();
        const shown = typeof c.callGenericPopup === 'function' && c.POPUP_TYPE
            ? c.callGenericPopup(esc(text).replace(/\n/g, '<br>'), c.POPUP_TYPE.CONFIRM, '', { okButton: '이번만 그대로 답변 만들기', cancelButton: '취소' })
            : Promise.resolve(typeof globalThis.confirm === 'function' ? globalThis.confirm(text) : false);
        Promise.resolve(shown).then(v => ask.end(v === true || v === 1), () => ask.end(false));
    });
}
function sendEnd() { sendAsk?.end(false); sendAsk = null; sendAllow = null; sendCand = null; sendGroup = null; sendStart = null; sendRetry = null; }
function sendHides() { return chat().map((m, i) => (m?.is_system && m.extra?.[HIDE_KEY] ? [i, m, m.extra] : null)).filter(Boolean); }
function extraCounts(list) {
    const n = new Map();
    for (const m of list) { const x = m?.extra; if (x && typeof x === 'object') n.set(x, (n.get(x) || 0) + 1); }
    return n;
}
function extraShared(list) { const out = new Set(); for (const [x, k] of extraCounts(list)) if (k > 1) out.add(x); return out; }
// v0.7.0-c1b: `x` (a message's `extra`) is surely in the copy to send: an object held by no more than one message of the chat and
// found exactly once in the copy. v0.7.0-c1c: counted once for the whole check; not shared at the start of this generation.
function sendHasOf(copy, start) {
    if (!Array.isArray(copy)) return () => false;
    const now = extraCounts(chat()), sent = extraCounts(copy);
    const shared = start ? start.shared : null;
    return x => !!x && typeof x === 'object' && !shared?.has(x) && (now.get(x) || 0) <= 1 && sent.get(x) === 1;
}
// Every hide of the start still there (same message at the same place, still SavePoint's hide) or, taken away, that original surely
// in the copy (v0.7.0-c1b); hides added since do not count.
function startHeld(start, has) {
    if (!start) return true;
    const list = chat();
    return start.list.every(([i, m, x]) => list[i] === m && (!!m.is_system && !!m.extra?.[HIDE_KEY] || has(x)));
}
// Whether this reply is one the guard asks about: a normal send (1:1), or a member's reply in a group run a send started.
function sendAsked(type) {
    if (!sendTypeAsked(type)) return false;
    if (!ctx().groupId) return true;
    return !!sendGroup && !sendGroup.tell && sendGroup.key === roomKey() && sendGroup.epoch === roomEpoch;
}
// v0.7.0-c1c: a reply of a group run in a room where a message was deleted: never asked, told once per run if it leaves a gap.
// v0.7.0-c1e (review of c1d, P2): a regenerate waiting for its members may go on after the page moved to a 1:1 chat (SillyTavern
// shows it as generating only later). Its run is then told too: SillyTavern clears the selected character before the run starts
// and sets it again before each member, so the run's room key (and whether the page shows a group) is no proof; a told run
// registered in this opening of the room (same roomEpoch) is. A room change still ends it (sendEnd), as does the run's end.
function sendTold(type) {
    return sendTypeAsked(type) && !!sendGroup?.tell && sendGroup.epoch === roomEpoch;
}
function sendToldText(gap) {
    return '이 탭의 그룹 방에서 메시지를 삭제하거나 답변을 다시 만든 뒤라, 그룹 답변은 확인창 대신 알림으로 바꿨어요. '
        + (gap ? `이번 답변에는 숨긴 원문 ${sendRanges(gap)}(${gap.length}개)이 빠지고, 그 부분의 기억 브리핑도 들어가지 않아요. 이유: ${sendWhy()}`
            : '이번 답변에서는 확인하는 사이 숨김이 바뀐 원문이 빠졌을 수 있어요.')
        + ' 새로고침하면 확인창을 다시 사용해요.';
}
function onAfterCommands(type, _opts, dryRun) {
    if (dryRun || groupOn || !ctx().groupId || !sendTypeAsked(type)) return;
    sendCand = { key: roomKey(), epoch: roomEpoch, n: genCount };
}
function onGroupStarted(e) {
    const c = sendCand;
    sendCand = null; sendAllow = null; groupOn = true;
    // v0.7.0-c1c·c1d: every group run once a message was deleted in a group room of this tab (until the page reloads): told.
    if (sendCut) { sendGroup = { key: roomKey(), epoch: roomEpoch, tell: true, told: false }; return; }
    sendGroup = c && c.key === roomKey() && c.epoch === roomEpoch && c.n === genCount && sendTypeAsked(e?.type ?? undefined) ? { key: c.key, epoch: c.epoch } : null;
}
function onSendDeleted() {
    sendCand = null;   // v0.7.0-c1a: a group regenerate deletes the old replies first
    if (ctx().groupId) sendCut = true;   // v0.7.0-c1b·c1c·c1d: kept through 1:1 deletes and room changes
}
function onGroupFinished() { groupOn = false; sendGroup = null; sendAllow = null; }
// ───── v0.7.0-c2a: `답변 만들기` (a 1:1 reply stopped by the guard, made again) ─────
// A 1:1 send the guard stopped (취소, a change while it asked, an error) leaves the user's message without a reply. Sending again
// with an empty box could add SillyTavern's "send if empty" text as a new message, so the window's top offers `답변 만들기`:
// SillyTavern's Generate('normal', { automatic_trigger: true }) adds no user message and no such text, but it still empties the box
// (after the server check, so later than the press) and leaves a waiting attachment unsent. So the button is refused while a reply
// is going, while the box holds anything (spaces and line breaks too) or a file waits, and it covers the page with SillyTavern's own
// modal window (outside keys and taps go nowhere; it cannot be closed by hand) until the call to Generate is over (its reply made
// and saved, stopped, an early return or an error). v0.7.0-c2a1 (review P2): no earlier release. The guard is not told which
// generation reached it, and another extension's generation can reach it first (its start may even come before this one's is seen),
// so nothing there can tell this call's generation apart; not time either (the server's answer may come later and still empty the
// box), not another generation's end. The window's `중지 요청` asks SillyTavern to stop (again and again if need be) and leaves the
// window up: a stop asked while it gets ready may not take, and the box may still be emptied before the call is over. Its reply is
// checked by the guard as any send (no pass given). The message it is for is the one the guard saw last when it began (taken before it waits or asks): the
// same room and opening, the same message object still last, its text unchanged; checked when shown and when pressed.
let sendRetry = null;               // { key, epoch, m, i, mes }
let sendPrep = null;                // the button's call to Generate going: { release }
const SEND_PREP_SLOW_MS = 10000;
const RETRY_TAIL = ' SavePoint 창 맨 위의 `답변 만들기`로 이 글에 대한 답변을 다시 만들 수 있어요(새 글은 추가되지 않아요). 이 알림을 누르면 SavePoint 창이 열려요.';
const RETRY_TEXT = {
    // v0.7.0-c2b: a fixed line on what happens when pressed (no gap is foretold: the reply is checked as any other).
    note: '확인창에서 멈춘 답변이 있어요. 마지막 글은 채팅에 그대로 있어요. 다시 시도할 때도 상태를 확인해요. 확인이 필요한 구간이 남아 있으면 확인창이 다시 떠요.',
    gone: '답변을 만들 글이 바뀌었거나 더는 마지막 글이 아니라서 `답변 만들기`를 지웠어요.',
    busy: '지금 답변을 만드는 중이에요. 끝난 뒤 다시 눌러 주세요.',
    typed: '입력칸에 쓰던 글이 있어요(공백·줄바꿈만 있어도 같아요). `답변 만들기`는 입력칸을 비우고 답변을 만들어서 그 글이 지워져요. 입력칸을 비운 뒤 다시 눌러 주세요.',
    file: '보내지 않은 첨부 파일이 있어요. `답변 만들기`로는 첨부가 보내지지 않아요. 첨부를 보내거나 취소한 뒤 다시 눌러 주세요.',
    none: '이 실리태번에서는 `답변 만들기`를 쓸 수 없어요. 입력칸을 비우고 보내기를 눌러 주세요(빈 전송 문구 설정이 켜져 있으면 그 문구가 새 글로 추가돼요).',
    failed: '답변을 만들지 못했어요: ',
    prep: '답변을 만들고 있어요. 답변이 끝나면 이 창은 저절로 닫혀요. 멈추려면 `중지 요청`을 눌러 주세요.',
    slow: '답변이 오래 걸리고 있어요(서버 응답을 기다리는 중일 수 있어요). 끝나면 이 창은 저절로 닫혀요. 계속 닫히지 않으면 새로고침해 주세요. 새로고침하면 이번 답변은 만들어지지 않을 수 있어요.',
    stop: '중지를 요청했어요. 준비 중에는 요청이 적용되지 않을 수 있어요. 작업이 끝나면 이 창이 닫혀요.',
    // v0.7.0-c4: the reply was stopped (`중지 요청`, SillyTavern's stop button or its Esc key) and the error is the stop's own.
    stopped: '답변을 멈췄어요.',
    again: ' 다시 받으려면 SavePoint 창의 `답변 만들기`를 눌러 주세요.',
};
// v0.7.0-c4: SillyTavern's stop (its stop button, and its Esc key through it) aborts with this reason (stopGeneration, 1.19.0); a request
// aborted so fails with it. Taken for a stop only together with a stop asked during the call (GENERATION_STOPPED or `중지 요청`):
// SillyTavern sends GENERATION_STOPPED even when nothing was stopped, so the signal alone hides no other error.
const ST_STOP_REASON = 'Clicked stop button';
const stopError = e => e === ST_STOP_REASON || e?.message === ST_STOP_REASON || e?.name === 'AbortError';
let genStops = 0;
function sendTarget() {
    if (ctx().groupId || !hasChat()) return null;
    const list = chat(), i = list.length - 1, m = list[i];
    return m && m.is_user && !m.is_system ? { key: roomKey(), epoch: roomEpoch, m, i, mes: String(m.mes ?? '') } : null;
}
function retryOk(t) {
    if (!t || ctx().groupId || !hasChat() || roomKey() !== t.key || roomEpoch !== t.epoch) return false;
    const list = chat();
    return list.length - 1 === t.i && list[t.i] === t.m && !!t.m.is_user && !t.m.is_system && String(t.m.mes ?? '') === t.mes;
}
function retryHtml() {
    if (!retryOk(sendRetry)) return '';
    return `<div class="sp-alert sp-retry-alert">${esc(RETRY_TEXT.note)}<div class="sp-row">${btn('send-retry', '', '답변 만들기', '입력칸이 비어 있을 때, 마지막 글에 대한 답변을 만들어요(새 글은 추가하지 않아요)')}</div></div>`;
}
// SillyTavern's modal window over the page while the button's call to Generate goes; released only by `release()` (when that
// call is over). `중지 요청` (a button without a result: SillyTavern's Popup keeps the window open) only asks to stop (a click,
// Enter or Space).
function sendPrepOpen() {
    const c = ctx();
    if (typeof c.Popup !== 'function' || !c.POPUP_TYPE) return null;
    let done = false, popup = null, slow = 0, stopped = false;
    const stopAsk = () => {
        if (done) return;
        stopped = true;
        try { c.stopGeneration?.(); } catch (e) { console.error('[SavePoint] prep stop', e); }
        $('#sp_prep_text').text(RETRY_TEXT.stop);
    };
    const prep = {
        get stopped() { return stopped; },
        release() {
            if (done) return;
            done = true; clearTimeout(slow);
            if (sendPrep === prep) sendPrep = null;
            try { Promise.resolve(popup?.complete?.(c.POPUP_RESULT?.AFFIRMATIVE ?? 1)).catch(e => console.error('[SavePoint] prep close', e)); } catch (e) { console.error('[SavePoint] prep close', e); }
        },
    };
    try {
        popup = new c.Popup(`<div class="sp-prep" id="sp_prep_text" tabindex="-1" autofocus>${esc(RETRY_TEXT.prep)}</div>`, c.POPUP_TYPE.TEXT, '',
            { okButton: false, cancelButton: false, allowEscapeClose: false, onClosing: () => done,
                customButtons: [{ text: '중지 요청', action: stopAsk, appendAtEnd: true }] });
        Promise.resolve(popup.show()).catch(e => console.error('[SavePoint] prep window', e));
    } catch (e) { console.error('[SavePoint] prep window', e); return null; }
    // v0.7.0-c2a2 (review P2): SillyTavern's custom button is a focusable <div>; its Popup's Enter (on the window, bubbling) only
    // tries to close with the button's result (refused here), and Space does nothing. So Enter and Space on `중지 요청` run the
    // same stopAsk as a click, and go no further (the window's Enter does not run as well). The window opens with the focus on its
    // text (autofocus; SillyTavern's own pick is its hidden OK, so the browser would take the first focusable, this button): keys
    // typed on as if in the box do nothing; the button is reached by Tab.
    for (const b of popup.dlg?.querySelectorAll?.('.popup-button-custom') || []) {
        if (b.textContent.trim() !== '중지 요청') continue;
        setTimeout(() => { if (!done && document.activeElement === b) document.getElementById('sp_prep_text')?.focus(); }, 0);
        b.addEventListener('keydown', e => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault(); e.stopPropagation();
            if (!e.repeat) stopAsk();
        });
    }
    sendPrep = prep;
    slow = setTimeout(() => { if (!done && !stopped) $('#sp_prep_text').text(RETRY_TEXT.slow); }, SEND_PREP_SLOW_MS);
    return prep;
}
async function sendRetryRun() {
    const t = sendRetry, warn = text => toastr.warning(text, 'SavePoint', { timeOut: 10000 });
    if (sendPrep) return void toastr.info(RETRY_TEXT.prep, 'SavePoint');
    if (!retryOk(t)) { sendRetry = null; render(); return void warn(RETRY_TEXT.gone); }
    if (mainBusy() || document.body?.dataset?.generating !== undefined) return void warn(RETRY_TEXT.busy);
    const box = document.getElementById('send_textarea');
    if (box && String(box.value ?? '') !== '') return void warn(RETRY_TEXT.typed);
    if (document.getElementById('file_form_input')?.files?.length) return void warn(RETRY_TEXT.file);
    const c = ctx();
    if (typeof c.generate !== 'function') return void warn(RETRY_TEXT.none);
    const prep = sendPrepOpen();
    if (!prep) return void warn(RETRY_TEXT.none);
    sendRetry = null;
    render();
    let err = null;
    const n0 = genCount, s0 = genStops;
    try { await c.generate('normal', { automatic_trigger: true }); } catch (e) { err = e; console.error('[SavePoint] retry generate', e); } finally {
        prep.release();
        // Generate is over. SillyTavern sends no end event when it returns before its send buttons go busy (no connection, a failed
        // server check): if exactly one generation started during the call and SillyTavern shows none going, it was this one.
        if (mainGenerating && genCount === n0 + 1 && document.body?.dataset?.generating === undefined) { mainGenerating = false; scheduleAuto(); }
        // Nothing made for it (stopped again, an early return, an error): the button again, for the same message.
        if (!sendRetry && retryOk(t)) sendRetry = t;
        render();
    }
    if (err && (prep.stopped || genStops !== s0) && stopError(err)) toastr.info(RETRY_TEXT.stopped + (sendRetry ? RETRY_TEXT.again : ''), 'SavePoint', { timeOut: 10000 });
    else if (err) toastr.error(RETRY_TEXT.failed + (err?.message || String(err)), 'SavePoint', { timeOut: 12000 });
}
async function sendGuard(copy, _size, abort, type) {
    const n = genCount, key = roomKey(), epoch = roomEpoch, group = !!ctx().groupId;
    // v0.7.0-c2a: the message this 1:1 send is for, taken before it waits or asks (a window closed late leaves nothing behind).
    const target = group ? null : sendTarget();
    const here = () => roomKey() === key && roomEpoch === epoch;
    const stop = why => {
        try { abort(true); } catch (e) { console.error('[SavePoint] send guard abort', e); }
        // A group goes on to its next member unless its stop signal is cancelled too; only while this reply is still the one going
        // (a question left in another room, closed late, must not stop a reply started since).
        if (group && genCount === n) { try { ctx().stopGeneration?.(); } catch (e) { console.error('[SavePoint] send guard stop', e); } }
        if (group) sendAllow = null;
        // v0.7.0-c2a: a 1:1 reply stopped here is over now (SillyTavern sends its end as it frees the send buttons — v0.7.0-c2a1:
        // not "no end event" as c2a said; turning it off here too does no harm); its message can be answered from the window.
        let retry = false;
        if (!group && genCount === n) { mainGenerating = false; setTimeout(() => { render(); scheduleAuto(); }, 0); }
        if (!group && why !== 'moved' && here() && retryOk(target)) { sendRetry = target; retry = true; render(); }
        toastr.warning(SEND_TEXT[why] + (why === 'moved' ? '' : retry ? RETRY_TAIL : SEND_TAIL + (group ? SEND_GROUP_TAIL : '')), 'SavePoint',
            retry ? { timeOut: 15000, onclick: () => openWindow() } : { timeOut: 15000 });
    };
    const told = sendTold(type) ? sendGroup : null;
    // v0.7.0-c1c: a told run goes on whatever happens; the first reply of the run that leaves a gap tells it.
    const tell = gap => {
        if (told.told || sendGroup !== told) return;
        told.told = true;
        toastr.warning(sendToldText(gap), 'SavePoint', { timeOut: 15000 });
    };
    try {
        if (!settings().enabled || !hasChat() || !(told || sendAsked(type))) return;
        // v0.7.0-c1b: a hide put on after the copy was made, its original surely in the copy, is no gap.
        // v0.7.0-c1c: the chat and the copy counted once for each check.
        const missing = has => { const list = chat(); return hiddenMarked().filter(i => !has(list[i]?.extra)); };
        // v0.7.0-c1a (review of c1, P2-1): a hide of the start taken away since: the copy to send still leaves that original out.
        // v0.7.0-c1d: the start of this generation, held for the whole check.
        const start = sendStart && sendStart.n === n && sendStart.key === key && sendStart.epoch === epoch ? sendStart : null;
        if (told && !start) return tell(null);
        const has0 = sendHasOf(copy, start);
        if (!startHeld(start, has0)) return told ? tell(null) : stop('changed');
        const seen = hiddenMarked();
        const hidden = missing(has0);
        if (!hidden.length) return;
        // Still finding the room's memory: a short wait here (the messages to send are copied already, so what changes meanwhile is
        // checked against what they left out).
        const finding = () => !homeHere() || home.status === 'opening' || home.status === 'idle' || !!home.linking;
        for (const end = Date.now() + SEND_WAIT_MS; here() && finding() && Date.now() < end;) await wait(150);
        if (told) {
            if (!here()) return;
            // v0.7.0-c1d (review of c1c, P2): a hide of the start taken away while it waited is still left out of the copy.
            const has = sendHasOf(copy, start);
            if (!startHeld(start, has)) return tell(null);
            const gap = sendGap(missing(has)).gap;
            refreshInjection();
            if (gap.length) tell(gap);
            return;
        }
        if (!here()) return stop('moved');
        if (hiddenMarked().join() !== seen.join() || missing(sendHasOf(copy, start)).join() !== hidden.join()) return stop('changed');
        const first = sendGap(hidden);
        if (!first.gap.length) { refreshInjection(); return; }
        if (group && sendAllow && sendAllow.key === key && sendAllow.epoch === epoch && sendAllow.sig === first.sig) { refreshInjection(); return; }
        const yes = await sendConfirm(sendAskText(first.gap), key, epoch);
        if (!here()) return stop('moved');
        if (!yes) return stop('cancel');
        if (hiddenMarked().join() !== seen.join() || missing(sendHasOf(copy, start)).join() !== hidden.join() || sendGap(hidden).sig !== first.sig) return stop('changed');
        if (group) sendAllow = { key, epoch, sig: first.sig };
        refreshInjection();
    } catch (e) {
        console.error('[SavePoint] send guard', e);
        if (!told) stop('error');
    }
}
globalThis.savePointSendGuard = sendGuard;
function onGenerationStarted(type, options, dryRun) {
    if (dryRun) return;
    genCount++;
    sendCand = null;   // v0.7.0-c1a: a send's candidate not taken by a group run is over
    if (type !== 'quiet' && type !== 'impersonate') sendRetry = null;   // v0.7.0-c2a: a reply going (the guard puts it back if it stops it)
    mainGenerating = true;
    if (ui.run?.viaMain) cancelRun();
    // Recall depends on the newest message, so rebuild right before the prompt is assembled.
    // v0.7.0-a1 (review P2-2): a changed original found now waits for the reply; this reply already gets the hides
    // and the briefing that change will leave (liveState).
    if (gateOpen() && !reconcile()) syncHide();
    refreshInjection();
    sendStart = { n: genCount, key: roomKey(), epoch: roomEpoch, list: sendHides(), shared: extraShared(chat()) };
    // v0.7.0-b1: a reply made before this room's memory is linked (or while it is held) gets no briefing and no hides from
    // SavePoint. A normal send is asked (v0.7.0-c1, sendGuard); regenerate, swipe, continue and impersonate are only told.
    // v0.7.0-c1: a normal send is asked about in the interceptor (sendGuard) instead.
    // v0.7.0-c5: a group send's own start comes before SillyTavern's group run (GROUP_WRAPPER_STARTED), so whether it is asked or
    // told is not known yet: no warning there; each member's start decides (the same test that makes a send candidate).
    const groupSendStart = !!ctx().groupId && !groupOn && sendTypeAsked(type);
    if (hasChat() && !homeOpen() && homeHere() && home.status !== 'new' && !(type === 'quiet') && !groupSendStart && !sendAsked(type) && !sendTold(type)) {
        const id = `${roomKey()}|${roomEpoch}`;
        if (ui.sendWarned !== id) { ui.sendWarned = id; toastr.warning(`SavePoint 기억이 아직 연결되지 않아서, 이번 답변에는 기억 브리핑과 원문 숨김이 들어가지 않을 수 있어요. ${homeMessage()}`, 'SavePoint', { timeOut: 12000 }); }
    }
}
function onGenerationEnded() { mainGenerating = false; sendCand = null; render(); scheduleAuto(); }

jQuery(() => {
    settings();
    addSettingsUI();
    if ($('#extensionsMenu').length && !$('#sp_wand').length) {
        $('#extensionsMenu').append('<div id="sp_wand" class="list-group-item flex-container flexGap5"><div class="fa-solid fa-floppy-disk extensionsMenuExtensionButton"></div>SavePoint</div>');
        $('#sp_wand').on('click', openWindow);
    }
    if (!$('#sp_file').length) $('body').append('<input type="file" id="sp_file" accept=".json,application/json" hidden>');
    $('#sp_file').on('change', function () { const f = this.files?.[0]; this.value = ''; if (f) importFile(f).catch(reportError); });
    $(document).on('click', '#sp_overlay [data-act]', function (e) {
        e.preventDefault(); e.stopPropagation();
        // v0.6.55: ⏪ and 👻 explain why they can't run instead of doing nothing.
        if (this.classList.contains('sp-disabled') && !['undo', 'hide-now'].includes(this.dataset.act)) return;
        handle(this.dataset.act, this.dataset.id).catch(reportError);
    });
    $(document).on('input change', '#sp_overlay [data-edit]', function () { if (ui.edit) ui.edit.values[this.dataset.edit] = this.value; });
    $(document).on('change', '#sp_overlay [data-qs]', function () { setQuick(this.dataset.qs, this.value, this); });
    document.addEventListener('toggle', e => { const d = e.target; if (d?.matches?.('#sp_overlay details[data-group]')) ui.savesOpen.set(d.dataset.group, d.open); }, true);
    $(document).on('click', '#sp_overlay', e => { if (e.target.id === 'sp_overlay') closeWindow(); });
    $(document).on('keydown.savePoint', e => { if (e.key === 'Escape' && ui.open && !document.querySelector('dialog[open]')) closeWindow(); });
    const { eventSource, event_types: ev } = ctx();
    const on = (t, f) => { if (ev[t]) eventSource.on(ev[t], f); };
    on('CHAT_CHANGED', onChatChanged);
    on('CHAT_RENAMED', onChatRenamed);
    on('CHAT_DELETED', onChatDeleted);
    on('GROUP_CHAT_DELETED', onChatDeleted);
    on('MESSAGE_DELETED', onMessagesDeleted);
    // 🔖: before the source checks, so a swipe of a kept message is still kept when they run.
    for (const t of ['MESSAGE_SWIPED', 'MESSAGE_RECEIVED', 'MESSAGE_UPDATED', 'MESSAGE_EDITED']) on(t, id => { if (gateOpen() && repairKeep(id)) syncHide(); paintKeepSoon(); });
    for (const t of ['CHAT_CHANGED', 'CHARACTER_MESSAGE_RENDERED', 'USER_MESSAGE_RENDERED', 'MESSAGE_DELETED', 'MORE_MESSAGES_LOADED']) on(t, paintKeepSoon);
    $(document).on('click', '#chat .sp-keep-btn', function (e) {
        e.preventDefault(); e.stopPropagation();
        const i = Number($(this).closest('.mes').attr('mesid'));
        if (Number.isInteger(i)) toggleKeep(i).catch(reportError);
    });
    $(document).on('keydown', '#chat .sp-keep-btn', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $(this).trigger('click'); } });
    for (const t of ['MESSAGE_SENT', 'MESSAGE_RECEIVED', 'MESSAGE_EDITED', 'MESSAGE_DELETED', 'MESSAGE_SWIPED', 'MESSAGE_UPDATED', 'MESSAGE_SWIPE_DELETED']) on(t, onSourceChanged);
    globalThis.document?.addEventListener?.('selectionchange', trackSelection);
    installLootBar();
    on('GENERATION_STARTED', onGenerationStarted);
    for (const t of ['GENERATION_ENDED', 'GENERATION_STOPPED']) on(t, onGenerationEnded);
    on('GENERATION_STOPPED', () => { genStops++; });
    // v0.7.0-c1: a group's "이번만" holds for the replies of one send.
    on('GENERATION_AFTER_COMMANDS', onAfterCommands);
    on('GROUP_WRAPPER_STARTED', onGroupStarted);
    on('GROUP_WRAPPER_FINISHED', onGroupFinished);
    on('MESSAGE_DELETED', onSendDeleted);   // v0.7.0-c1a·c1b: a group regenerate deletes the old replies first
    for (const t of ['CONNECTION_PROFILE_UPDATED', 'CONNECTION_PROFILE_DELETED', 'CONNECTION_PROFILE_CREATED']) on(t, () => { fillProfiles(); updateSettingsSummaries(); });
    onChatChanged(); paintKeepSoon();
    // Server-side save slots: the server index is the list; then move any settings-only slots over.
    vault.init(settings().slotCache).then(migrateSoon).catch(e => console.warn('[SavePoint] vault', e)).finally(() => render(true));
});

// Exposed for regression checks only.
// v0.7.0-a: `adoptPage` — tests only: a memory a test wrote on the page itself (setup, not SavePoint's change) is taken as the queue's.
globalThis.__savePoint = { adoptPage: () => trustQueue(), home: () => home, gate: () => gate, roomStatus, sameRoom, linkHome, recheckHome, lootShown, persistSoon, transact, commitEdit, toggleKeep, paintKeep, repairKeep, state, settings, summarize, listSaves, vault, migrateLocal, migrateSoon, vaultRetry, autoCollect, autoBlocked, autoCount, scheduleAuto, undo, loadSave, reconcile, syncHide, refreshInjection, handle, ui, render, estTokens, recordLine, reportText, addLoot, queueHtml, installLootBar, openLootDialog, fillSettings, fitRoom, sendRetry: () => sendRetry, sendPrep: () => sendPrep };
