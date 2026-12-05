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

// v0.7.8-a1: a translation shown on a reply (extra.display_text, put on the page by a translation extension that does not save the chat)
// does not stop SavePoint's writes; what the user typed (display_text of the user's own message) still does; a 🔖 turned off elsewhere is
// still taken off when the page has a translation more.
(async () => {
    const srv = await serve();
    const browser = await chromium.launch();
    const URL = `http://localhost:${srv.address().port}/`;
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.on('pageerror', e => { console.log('PAGE ERROR', e.message); failures++; });
    await page.addInitScript(s => { window.__presetSettings = s; }, { savePoint: { firstTab: 'journal', check: false, hideMode: 'auto', keepRecent: 4, askResume: false } });
    await page.goto(URL);
    await page.waitForFunction(() => !!globalThis.__savePoint && __savePoint.vault.ready);
    await page.waitForTimeout(300);
    const ev = (fn, arg) => page.evaluate(fn, arg);
    const wait = ms => page.waitForTimeout(ms);
    let r;
    // A translation on the page only (SillyTavern has not saved it): no chat save, no event.
    const tr = (i, key = 'display_text') => ev(([i, key]) => { M.chat[i].extra ||= {}; M.chat[i].extra[key] = `Translated ${i}`; }, [i, key]);
    const file = i => ev(i => JSON.parse(JSON.stringify((M.serverFiles[M.chatId] || [])[i + 1] || null)), i);
    const toasts = () => ev(() => toastr.log.map(([, m]) => String(m)));
    const differs = t => t.some(m => /화면과 달라요/.test(m));

    // 1. A quicksave with translations on two replies (one a thought) the file does not have: saved, the file gets the page's translation.
    await ev(() => M.add(9));
    await tr(0); await tr(4); await tr(6, 'reasoning_display_text');
    await ev(() => { toastr.log.length = 0; return __savePoint.handle('run').catch(() => {}); });
    await wait(2500);
    r = { last: await ev(() => __savePoint.state()?.lastIndex), f0: (await file(0))?.extra?.display_text, f6: (await file(6))?.extra?.reasoning_display_text, t: await toasts() };
    ok(r.last === 8 && r.f0 === 'Translated 0' && r.f6 === 'Translated 6' && !differs(r.t), `1. 답 번역문(화면만) → 퀵세이브 저장, 파일에 번역문 (${JSON.stringify({ ...r, t: r.t.slice(-2) })})`);

    // 2. The file has a reply's translation the page does not (another translation shown there, or taken away here): a checkpoint saves.
    await ev(() => M.add(24));
    await ev(() => { const f = M.serverFiles[M.chatId]; f[11].extra = { ...(f[11].extra || {}), display_text: 'From the other side' }; });
    await tr(14);
    await ev(() => { toastr.log.length = 0; return __savePoint.autoCollect(); });
    await wait(3000);
    r = { last: await ev(() => __savePoint.state()?.lastIndex), err: await ev(() => !!__savePoint.ui.lastError), f14: (await file(14))?.extra?.display_text, t: await toasts() };
    ok(r.last > 8 && !r.err && r.f14 === 'Translated 14' && !differs(r.t), `2. 체크포인트: 파일·화면 번역문이 달라도 저장 (${JSON.stringify({ ...r, t: r.t.slice(-2) })})`);

    // 3. What the user typed, kept on the user's own message in the file (SillyTavern's outgoing translation), not on the page: refused.
    await ev(() => M.add(2));   // #33 (the user's), #34
    await ev(() => { const f = M.serverFiles[M.chatId]; f[34].extra = { ...(f[34].extra || {}), display_text: 'what I typed' }; });
    await ev(() => { toastr.log.length = 0; return __savePoint.handle('run').catch(() => {}); });
    await wait(2500);
    r = { user: await ev(() => M.chat[33].is_user), f33: (await file(33))?.extra?.display_text, t: await toasts() };
    ok(r.user === true && r.f33 === 'what I typed' && r.t.some(m => /메시지 #33의 내용이 화면과 달라요/.test(m)), `3. 내 메시지 원문(파일만) → 거절, 파일 원문 그대로 (${JSON.stringify({ ...r, t: r.t.slice(-2) })})`);
    // The page gets it too (SillyTavern opened the file again): saves.
    await ev(() => { M.chat[33].extra.display_text = 'what I typed'; });
    await ev(() => { toastr.log.length = 0; return __savePoint.recheckHome?.(); });
    await wait(1500);
    await ev(() => { toastr.log.length = 0; return __savePoint.handle('run').catch(() => {}); });
    await wait(2500);
    r = { last: await ev(() => __savePoint.state()?.lastIndex), f33: (await file(33))?.extra?.display_text, t: await toasts() };
    ok(r.last === 34 && r.f33 === 'what I typed' && !differs(r.t), `3. 화면에도 같은 원문 → 저장 (${JSON.stringify({ ...r, t: r.t.slice(-2) })})`);

    // 4. The 🔖 turned off in the chat file elsewhere while a reply is made, the page has a translation of that reply more: the turn writes
    // nothing and takes the 🔖 off the page too (the same message, a translation aside).
    await ev(() => M.add(2));   // #35, #36
    await ev(() => { const m = M.chat[36]; m.swipes = [m.mes, m.mes + ' (alt)']; m.swipe_info = [{ extra: {} }, { extra: {} }]; m.swipe_id = 0; M.stSave(); });
    await ev(() => __savePoint.toggleKeep(36)); await wait(600);
    r = { keep: await ev(() => !!M.chat[36].extra?.savepointKeep), fkeep: !!(await file(36))?.extra?.savepointKeep };
    ok(r.keep && r.fkeep, `4. 준비: #36 🔖 (${JSON.stringify(r)})`);
    const s0 = await ev(() => (M.saveBodies || []).length);
    await ev(() => M.eventSource.emit('generation_started'));
    await ev(() => {
        const m = M.chat[36], k = m.swipes.length;
        m.swipes.push(`swipe ${k} of 36 ${'and more '.repeat(5)}`); m.swipe_info.push({ extra: {} });
        m.swipe_id = k; m.mes = m.swipes[k]; m.extra = JSON.parse(JSON.stringify(m.swipe_info[k].extra || {}));
        return M.eventSource.emit('message_swiped', 36);
    });
    await ev(() => { const f = M.serverFiles[M.chatId][37]; delete f.extra.savepointKeep; for (const s of f.swipe_info) delete s.extra.savepointKeep; });
    await tr(36);
    await ev(() => M.eventSource.emit('generation_ended'));
    await wait(2500);
    r = { keep: await ev(() => !!M.chat[36].extra?.savepointKeep), proof: await ev(() => M.chat[36].swipe_info.map(x => x?.extra?.savepointKeep ? 1 : 0).join('')),
        fkeep: !!(await file(36))?.extra?.savepointKeep, s: await ev(n => (M.saveBodies || []).length - n, s0) };
    ok(!r.keep && !r.fkeep && r.s === 0 && r.proof.indexOf('1') < 0, `4. 서버에서 🔖 해제 + 화면에만 번역문 → 쓰기 0, 화면 🔖·스와이프 흔적도 내림 (${JSON.stringify(r)})`);

    await page.close();
    console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
    await browser.close(); srv.close();
    process.exit(failures ? 1 : 0);
})();
