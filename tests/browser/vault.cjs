const path = require('path');
const fs = require('fs');
const http = require('http');
const { chromium } = require(require('child_process').execSync('npm root -g').toString().trim() + '/playwright');
const EXT = process.env.EXT || path.resolve(__dirname, '../..');
const HERE = __dirname;
const OUT = path.join(HERE, 'shots'); fs.mkdirSync(OUT, { recursive: true });
const SHOTS = process.argv.includes('--shots');

function serve() {
    return new Promise(res => {
        const srv = http.createServer((req, resp) => {
            const u = decodeURIComponent(req.url.split('?')[0]);
            let file;
            if (u.startsWith('/ext/')) file = path.join(EXT, u.slice(5));
            else if (u === '/jquery.js') file = '/usr/share/javascript/jquery/jquery.min.js';
            else file = path.join(HERE, u === '/' ? 'page.html' : u);
            fs.readFile(file, (err, data) => {
                if (err) { resp.writeHead(404); resp.end(); return; }
                const type = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html';
                resp.writeHead(200, { 'Content-Type': type + '; charset=utf-8' }); resp.end(data);
            });
        });
        srv.listen(0, () => res(srv));
    });
}
let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) failures++; };

(async () => {
    const srv = await serve();
    const browser = await chromium.launch();
    const URL = `http://localhost:${srv.address().port}/`;
    // Open a fresh page (a new SillyTavern session) with optional preset settings / server files.
    async function session({ settings, files, serverDown, vaultDown, width = 390 } = {}) {
        const page = await browser.newPage({ viewport: { width, height: 844 } });
        page.on('pageerror', e => { console.log('PAGE ERROR', e.message); failures++; });
        await page.addInitScript(([s, f, d, v]) => { if (s) window.__presetSettings = s; if (f) window.__presetFiles = f; if (d) window.__presetServerDown = true; if (v) window.__presetVaultDown = true; }, [settings || null, files || null, !!serverDown, !!vaultDown]);
        await page.goto(URL);
        await page.waitForFunction(() => !!globalThis.__savePoint && __savePoint.vault.ready);
        await page.waitForTimeout(300);
        return page;
    }
    const files = page => page.evaluate(() => Object.fromEntries(M.files));
    const settingsOf = page => page.evaluate(() => JSON.parse(JSON.stringify(M.settings)));

    const oldMem = { scenes: [{ id: 's1', title: 'Old scene', where: '', who: [], status: 'closed', star: false, pin: false, segs: [{ id: 'g1', from: 0, to: 3, outline: 'Old outline.', points: [], notes: '' }] }], entities: [], records: [], next: { s: 2, g: 2, e: 1, r: 1 } };
    const room = JSON.stringify(['ari.png', 'chatA']);
    let page, st, f;
    // ── 2. a slot kept only in settings stays there while the server cannot be written ──
    page = await session({ serverDown: true, settings: { savePoint: { localSaves: { m2: { id: 'm2', name: 'Keep me', auto: false, room, char: 'Ari', created: 1, updated: 2, stats: {}, msgCount: 1, pos: null, mem: oldMem } } } } });
    st = await settingsOf(page);
    ok(st.savePoint.localSaves.m2?.mem && (await page.evaluate(() => __savePoint.listSaves().length)) === 1, '2. 서버를 쓸 수 없으면 기존 슬롯은 설정에 그대로');
    await page.evaluate(() => { __savePoint.handle('tab', 'saves'); $('#sp_wand').trigger('click'); });
    ok((await page.evaluate(() => $('.sp-body').text())).includes('서버 백업을 쓸 수 없어요'), '2. 서버 백업 불가 안내');
    await page.close();

    // ── 3. normal play: quicksaves rotate 3 autosaves; 저장 button; linked badge ──
    page = await session();
    const ev = (fn, arg) => page.evaluate(fn, arg);
    await ev(() => { M.add(30); $('#sp_wand').trigger('click'); });
    for (let i = 0; i < 4; i++) {
        await ev(() => __savePoint.handle('run'));
        await page.waitForTimeout(1500);
        await ev(() => M.add(4));
    }
    f = await files(page);
    const autosOnServer = Object.keys(f).filter(k => k.startsWith('savepoint-auto-'));
    const idx = JSON.parse(f['savepoint-index.json']);
    ok(autosOnServer.length === 3 && idx.saves.filter(e => e.auto).length === 3, `3. 오토세이브 방마다 3개 (서버 파일 ${autosOnServer.length}개)`);
    ok(f['savepoint-index.prev.json'] && JSON.parse(f['savepoint-index.prev.json']).saves.filter(e => e.auto).length === 3, '3. 이전 목록 보관');
    const autos = await ev(() => __savePoint.listSaves().filter(x => x.auto).map(x => x.msgCount));
    ok(autos[0] > autos[1] && autos[1] > autos[2], `3. 최신 → 이전 → 그 전 순서 (${autos})`);
    await ev(() => { M.popupInput = 'Route A'; return __savePoint.handle('save-new'); });
    const slotId = await ev(() => __savePoint.listSaves().find(x => !x.auto).id);
    await ev(() => __savePoint.handle('tab', 'saves'));
    let html = await ev(() => $('.sp-body').html());
    ok(!html.includes('덮어쓰기:') && (html.match(/data-act="save-over"/g) || []).length === 1, '3. 위쪽 덮어쓰기 없음, 저장 버튼은 FILE 슬롯에만');
    ok(html.includes('▶ 플레이 중') && !html.includes('이어하기') && !html.includes('루트 분기'), '3. 이 방에서 쓰는 슬롯에 플레이 중 표시, 불러오기 버튼은 하나');
    await ev(() => M.add(4));
    await ev(() => __savePoint.handle('run'));
    const before = await ev(id => __savePoint.listSaves().find(x => x.id === id).msgCount, slotId);
    await ev(id => __savePoint.handle('save-over', id), slotId);
    const after = await ev(id => __savePoint.listSaves().find(x => x.id === id).msgCount, slotId);
    ok(after > before, `3. 저장 → 슬롯 덮어쓰기 (메시지 ${before} → ${after})`);

    // ── 4. loading an older autosave restores the record position and the hiding ──
    const oldest = await ev(() => __savePoint.listSaves().filter(x => x.auto).at(-1));
    await ev(id => __savePoint.handle('load', id), oldest.id);
    let r = await ev(() => ({ last: __savePoint.state().lastIndex, hidden: M.chat.filter(m => m.is_system).length, len: M.chat.length }));
    ok(r.last === oldest.msgCount - 1 && r.hidden === Math.min(r.last + 1, r.len - 10), `4. 오토세이브 불러오기 → 그때 위치(#${r.last})와 하이드로 돌아감`);
    await ev(() => __savePoint.handle('undo'));
    r = await ev(() => __savePoint.state().lastIndex);
    ok(r === after - 1, '4. ⏪ 리와인드로 불러오기 전으로');

    // ── 5. tab strip keeps its scroll; labels ──
    await ev(() => { const t = $('.sp-tabs')[0]; t.scrollLeft = t.scrollWidth; });
    await ev(() => __savePoint.handle('tab', 'inject'));
    r = await ev(() => { const t = $('.sp-tabs')[0], a = $('.sp-tab.sp-active')[0]; return { left: t.scrollLeft, visible: a.offsetLeft - t.offsetLeft >= t.scrollLeft - 1 && a.offsetLeft - t.offsetLeft + a.offsetWidth <= t.scrollLeft + t.clientWidth + 1 }; });
    ok(r.left > 0 && r.visible, `5. 탭을 눌러도 탭 줄이 처음으로 돌아가지 않음 (scroll ${r.left})`);
    html = await ev(() => $('.sp-hud').text());
    ok(html.includes('⏪ 리와인드') && html.includes('🌐 번역') && !html.includes('가 번역'), '5. 리와인드 / 번역 이름');
    const serverFiles = await files(page);
    await page.close();

    // ── 6. settings lost: the server list comes back by itself ──
    // v0.7.0-b2c: the save slots' files only: the room's memory files of that session name its chat file's integrity, which a new
    // session's room (a new mock chat file) does not have (the room would be held).
    page = await session({ files: Object.fromEntries(Object.entries(serverFiles).filter(([k]) => !/^savepoint-(mem|room|int|moved|moving|copy)-/.test(k))) });
    r = await page.evaluate(() => __savePoint.listSaves().map(x => x.name));
    ok(r.includes('Route A') && r.filter(n => n.startsWith('오토세이브')).length === 3, '6. 설정이 비어도 서버 목록에서 슬롯이 그대로 보임');
    await page.evaluate(() => { M.add(10); });
    await page.evaluate(id => __savePoint.handle('load', id), slotId);
    ok((await page.evaluate(() => __savePoint.state()?.mem.scenes.length)) > 0, '6. 서버 파일에서 슬롯 불러오기');
    await page.close();

    // ── 7. both lists lost: 백업 찾기 finds this room's autosaves only; 복구 puts one back ──
    const noIndex = { ...serverFiles }; delete noIndex['savepoint-index.json']; delete noIndex['savepoint-index.prev.json'];
    page = await session({ files: noIndex });
    ok((await page.evaluate(() => __savePoint.listSaves().length)) === 0, '7. 목록 파일 둘 다 없으면 목록은 비어 있음');
    await page.evaluate(() => { $('#sp_wand').trigger('click'); return __savePoint.handle('find'); });
    await page.waitForTimeout(300);
    r = await page.evaluate(() => ({ text: $('.sp-found').text(), n: $('.sp-found [data-act="restore"]').length, list: __savePoint.listSaves().length }));
    ok(r.n === 4 && r.text.includes('이 방 오토세이브·QUICK 이름') && !r.text.includes('Route A') && r.list === 0, `7. 백업 찾기 → 이 방 오토세이브 3개 + QUICK 1개만 보여 주고 아무것도 바꾸지 않음 (${r.n})`);
    ok(r.text.includes('savepoint-slot-'), '7. 직접 만든 슬롯은 수동으로 가져오라는 안내');
    const file = await page.evaluate(() => $('.sp-found [data-act="restore"]').first().attr('data-id'));
    await page.evaluate(fl => __savePoint.handle('restore', fl), file);
    r = await page.evaluate(() => ({ list: __savePoint.listSaves().length, idx: JSON.parse(M.files.get('savepoint-index.json')).saves.length }));
    ok(r.list === 1 && r.idx === 1, '7. 복구 → 고른 하나만 목록에 다시 생김');
    await page.close();

    // ── 8. index lost, previous list present: notice + find shows the previous list ──
    const onlyPrev = { ...serverFiles }; delete onlyPrev['savepoint-index.json'];
    page = await session({ files: onlyPrev });
    await page.evaluate(() => { $('#sp_wand').trigger('click'); __savePoint.handle('tab', 'saves'); });
    ok((await page.evaluate(() => $('.sp-body').text())).includes('목록 파일이 없어요'), '8. 목록 파일만 없으면 백업 찾기 안내');
    await page.evaluate(() => __savePoint.handle('find'));
    await page.waitForTimeout(300);
    ok((await page.evaluate(() => $('.sp-found').text())).includes('이전 목록에서 찾음'), '8. 이전 목록에서 찾은 백업 표시');
    await page.close();

    // ── 9. a save while the server is down stays in settings, then moves on the next start ──
    // v0.7.0-b2c: the memory is in the room's memory file on the server: only the save slots' files are down (M.vaultDown).
    page = await session();
    await page.evaluate(() => { M.add(12); M.vaultDown = true; });
    await page.evaluate(() => __savePoint.handle('run'));
    await page.waitForTimeout(1600);
    st = await settingsOf(page);
    const localAuto = Object.values(st.savePoint.localSaves).filter(x => x.auto).length;
    ok(localAuto === 1 && (await page.evaluate(() => __savePoint.state().lastIndex)) === 11, '9. 서버가 안 되면 오토세이브는 설정에 보관 (기억 기록은 정상)');
    ok((await page.evaluate(() => M.mem()?.lastIndex)) === 11, '9. (b2c) 기억 파일에는 기록이 들어감');
    await page.close();
    page = await session({ settings: st });
    st = await settingsOf(page);
    ok(Object.keys(st.savePoint.localSaves).length === 0 && (await files(page))['savepoint-index.json'], '9. 다음 시작 때 서버로 옮김');
    await page.close();

    // ── 10. (v0.7.6-a1) a settings copy whose place on the server holds a different save: neither is replaced ──
    {
        const V = await import(require('url').pathToFileURL(path.join(EXT, 'vault.js')).href);
        const rh = V.roomHash(room), qid = V.quickId(rh), qfile = V.quickName(rh, 0);
        const newMem = { ...oldMem, scenes: [{ ...oldMem.scenes[0], title: 'Newer scene' }] };
        const serverQuick = { id: qid, name: 'Server QUICK', auto: false, quick: true, room, roomHash: rh, char: 'Ari', created: 1, updated: 300, stats: {}, msgCount: 4, pos: null, mem: newMem, version: 'x' };
        const localQuick = { ...serverQuick, name: 'Settings QUICK', updated: 200, mem: oldMem };
        const pre = { 'savepoint-index.json': JSON.stringify({ format: 'savepoint-index', updated: 1, saves: [V.metaOf(serverQuick, qfile, 0)] }), [qfile]: JSON.stringify(V.fileBody(serverQuick)) };
        page = await session({ files: pre, settings: { savePoint: { localSaves: { [qid]: localQuick } } } });
        await page.waitForTimeout(500);
        f = await files(page); st = await settingsOf(page);
        const idx = JSON.parse(f['savepoint-index.json']).saves;
        const kept = idx.filter(e => e.id.startsWith('kept_'));
        ok(JSON.parse(f[qfile]).saves[0].name === 'Server QUICK' && idx.filter(e => e.quick).length === 1, '10. 서버의 다른 QUICK은 덮지 않음');
        ok(kept.length === 1 && kept[0].name === 'Settings QUICK (설정에서 옮김)' && !kept[0].quick && JSON.parse(f[kept[0].file]).saves[0].mem.scenes[0].title === 'Old scene', '10. 설정 사본은 따로 보관 슬롯으로');
        ok(Object.keys(st.savePoint.localSaves).length === 0, '10. 옮긴 뒤 설정 사본은 지움');
        ok(await page.evaluate(() => toastr.log.some(([k, m]) => k === 'info' && m.includes('따로 보관'))), '10. 따로 보관했다는 알림 한 번');
        // the same old copy comes back (another device's older settings): no second kept slot
        await page.evaluate(c => { __savePoint.settings().localSaves[c.id] = c; return __savePoint.migrateLocal(); }, localQuick);
        f = await files(page);
        ok(JSON.parse(f['savepoint-index.json']).saves.filter(e => e.id.startsWith('kept_')).length === 1 && Object.keys((await settingsOf(page)).savePoint.localSaves).length === 0, '10. 같은 사본이 다시 와도 보관 슬롯은 하나');
        // renamed while it was being moved (the rename changes the same object): the renamed copy is kept, nothing written for it
        const slot = { id: 'slotR', name: 'Before', auto: false, room, char: 'Ari', created: 5, updated: 5, stats: {}, msgCount: 1, pos: null, mem: oldMem, version: 'x' };
        await page.evaluate(c => { __savePoint.settings().localSaves[c.id] = c; M.fileDelay['savepoint-index.json'] = 600; window.__mig = __savePoint.migrateLocal(); }, slot);
        await page.waitForTimeout(250);
        await page.evaluate(() => { __savePoint.settings().localSaves.slotR.name = 'After'; });
        await page.evaluate(() => window.__mig);
        await page.evaluate(() => { M.fileDelay = {}; });
        f = await files(page); st = await settingsOf(page);
        ok(st.savePoint.localSaves.slotR?.name === 'After' && !JSON.parse(f['savepoint-index.json']).saves.some(e => e.id === 'slotR'), '10. 옮기는 중 이름을 바꾸면 바꾼 사본을 남김');
        await page.evaluate(() => __savePoint.migrateLocal());
        f = await files(page); st = await settingsOf(page);
        ok(!st.savePoint.localSaves.slotR && JSON.parse(f['savepoint-index.json']).saves.find(e => e.id === 'slotR')?.name === 'After', '10. 다음 옮기기에서 바꾼 이름으로 옮김');
        // renamed after the write started (the check before writing passed): the settings copy is not dropped
        await page.evaluate(c => {
            __savePoint.settings().localSaves[c.id] = c;
            const f0 = window.fetch;
            window.fetch = async (u, o) => { if (String(u) === '/api/files/upload' && String(o?.body || '').includes('savepoint-slot-slotW')) { window.fetch = f0; window.__writing = true; await new Promise(r => setTimeout(r, 600)); } return f0(u, o); };
            window.__mig = __savePoint.migrateLocal();
        }, { ...slot, id: 'slotW', name: 'Before' });
        await page.waitForFunction(() => window.__writing);
        await page.evaluate(() => { __savePoint.settings().localSaves.slotW.name = 'After'; });
        await page.evaluate(() => window.__mig);
        st = await settingsOf(page);
        ok(st.savePoint.localSaves.slotW?.name === 'After', '10. 쓰는 중 이름을 바꿔도 바꾼 사본은 지우지 않음');
        await page.close();
    }

    // ── 11. (v0.7.6-a3) the save slots' server was down when the page started: a later save checks it again ──
    {
        const V = await import(require('url').pathToFileURL(path.join(EXT, 'vault.js')).href);
        const roomB = JSON.stringify(['ari.png', 'chatB']), rhB = V.roomHash(roomB), qidB = V.quickId(rhB), qfileB = V.quickName(rhB, 0);
        const newMem = { ...oldMem, scenes: [{ ...oldMem.scenes[0], title: 'Newer scene' }] };
        const serverQuickB = { id: qidB, name: 'Server QUICK B', auto: false, quick: true, room: roomB, roomHash: rhB, char: 'Ari', created: 1, updated: 300, stats: {}, msgCount: 4, pos: null, mem: newMem, version: 'x' };
        const localQuickB = { ...serverQuickB, name: 'Settings QUICK B', updated: 200, mem: oldMem };
        const slotM = { id: 'm11', name: 'Kept slot', auto: false, room, char: 'Ari', created: 1, updated: 2, stats: {}, msgCount: 1, pos: null, mem: oldMem, version: 'x' };
        page = await session({ vaultDown: true, settings: { savePoint: { localSaves: { m11: slotM, [qidB]: localQuickB } } } });
        await page.evaluate(() => {
            window.__idxReads = 0;
            const f0 = window.fetch;
            window.fetch = (u, o) => { if (String(u).includes('/user/files/savepoint-index.json')) window.__idxReads++; return f0(u, o); };
        });
        ok((await page.evaluate(() => __savePoint.vault.online)) === false, '11. 시작 때 세이브 서버가 안 되면 오프라인');
        // a save while it is still down: one more read of the list, then the save stays in settings
        await page.evaluate(() => { M.add(12); return __savePoint.handle('run'); });
        await page.waitForTimeout(1800);
        st = await settingsOf(page);
        let r = await page.evaluate(() => ({ reads: window.__idxReads, online: __savePoint.vault.online }));
        ok(r.reads === 1 && !r.online && Object.values(st.savePoint.localSaves).some(x => x.auto), `11. 아직 안 되면 목록을 한 번 더 읽어 보고 세이브는 설정에 (${r.reads})`);
        // another save within the gap: no second read
        await page.evaluate(() => { M.add(2); return __savePoint.handle('run'); });
        await page.waitForTimeout(1800);
        ok((await page.evaluate(() => window.__idxReads)) === 1, '11. 실패 뒤 짧은 간격 안에는 다시 읽지 않음');
        // meanwhile another device wrote a newer QUICK for room B; then the server comes back
        await page.evaluate(([q, qf, idx]) => { M.files.set(qf, JSON.stringify(q.body)); M.files.set('savepoint-index.json', idx); M.vaultDown = false; if (__savePoint.vaultRetry) __savePoint.vaultRetry.at = 0; },
            [{ body: V.fileBody(serverQuickB) }, qfileB, JSON.stringify({ format: 'savepoint-index', updated: 1, saves: [V.metaOf(serverQuickB, qfileB, 0)] })]);
        await page.evaluate(() => { M.add(2); return __savePoint.handle('run'); });
        await page.waitForTimeout(1800);
        await page.waitForFunction(() => !Object.keys(__savePoint.settings().localSaves).length, null, { timeout: 5000 }).catch(() => {});   /* moved by itself after the save */
        f = await files(page); st = await settingsOf(page);
        const idx = JSON.parse(f['savepoint-index.json']).saves;
        r = await page.evaluate(() => ({ online: __savePoint.vault.online }));
        ok(r.online && idx.some(e => e.auto && e.roomHash === V.roomHash(room)), '11. 다시 연결되면 다음 세이브는 서버로');
        ok(idx.some(e => e.id === 'm11') && !st.savePoint.localSaves.m11, '11. 설정에만 있던 슬롯도 서버로 옮기고 설정에서 지움');
        ok(JSON.parse(f[qfileB]).saves[0].name === 'Server QUICK B' && idx.some(e => e.id.startsWith('kept_') && e.name === 'Settings QUICK B (설정에서 옮김)'), '11. 다른 기기가 쓴 더 새 QUICK은 덮지 않고 설정 사본은 따로 보관');
        ok(Object.keys(st.savePoint.localSaves).length === 0, '11. 설정에 남은 세이브 없음');
        await page.close();
    }

    console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
    await browser.close(); srv.close();
    process.exit(failures ? 1 : 0);
})();
