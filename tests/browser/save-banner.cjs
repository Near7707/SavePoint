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
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SHOTS ? 2 : 1 });
    page.on('pageerror', e => { console.log('PAGE ERROR', e.message); failures++; });
    await page.goto(`http://localhost:${srv.address().port}/`);
    await page.waitForFunction(() => !!globalThis.__savePoint && __savePoint.vault.ready);
    await page.evaluate(() => M.opened());   // v0.7.0-b2c: the room's memory file read first
    const ev = (fn, arg) => page.evaluate(fn, arg);
    const sleep = ms => page.waitForTimeout(ms);
    const banner = () => ev(() => { const b = document.getElementById('sp_save_banner'); return b ? { shown: !b.hidden, text: b.textContent, theme: b.getAttribute('data-theme') } : { shown: false, text: '' }; });

    // 1. a quick save shows the game-style banner above the chat, in the window's theme
    await ev(() => { M.settings.savePoint.check = false; M.settings.savePoint.auto = false; M.settings.savePoint.theme = 'eggpet'; M.add(30); M.delay = 900; });
    const p1 = ev(() => __savePoint.handle('run'));
    await sleep(300);
    let r = await banner();
    ok(r.shown && r.text.includes('저장 중입니다') && r.text.includes('다른 채팅방으로 이동하면 저장이 취소돼요') && r.theme === 'eggpet', `1. 저장 중 안내 창 (${r.text.trim()})`);
    ok(r.text.includes('0/30'), '1. 첫 구간을 기록하는 동안에도 완료 메시지 수 0/30 표시');
    if (SHOTS) await page.screenshot({ path: path.join(OUT, 'save-banner.png') });
    await page.waitForFunction(() => document.querySelector('#sp_save_banner .sp-sb-title b')?.textContent === '15/30');
    ok((await banner()).text.includes('15/30'), '1. 다음 구간에서는 이미 저장한 메시지 수 15/30 표시');
    await p1; await sleep(100);
    r = await banner();
    ok(r.shown && r.text.includes('저장 완료') && r.text.includes('#0–#29'), `1. 끝나면 저장 완료로 바뀜 (${r.text.trim()})`);
    await sleep(6300);   // v0.6.53: a result with changes (NEW …) stays 6 seconds
    ok(!(await banner()).shown, '1. 잠시 뒤 사라짐');

    // 2. the banner stays hidden while the SavePoint window is open (it has its own progress)
    await ev(() => { $('#sp_wand').trigger('click'); M.add(6); });
    const p2 = ev(() => __savePoint.handle('run'));
    await sleep(300);
    ok(!(await banner()).shown, '2. SavePoint 창이 열려 있으면 안내 창은 숨김');
    await p2; await ev(() => $('#sp_overlay').trigger($.Event('click', { target: document.getElementById('sp_overlay') })));
    await ev(() => { __savePoint.ui.open = false; $('#sp_overlay').hide(); });
    await sleep(3700);

    // 3. leaving the room mid-save: the notice names the room and what was saved; the room is remembered
    await ev(() => { M.add(60, i => `Long message ${i} ${'words '.repeat(60)}`); M.settings.savePoint.inputChars = 23580;   /* tight on purpose: just above the fixed format (v0.6.34, v0.6.39, v0.6.40; +80 for the v0.7.7-a2 format line) */ });
    const roomA = await ev(() => ({ chat: M.chat, meta: M.meta, key: JSON.stringify(['ari.png', M.chatId]) }));
    // v0.7.0-b2c2a (G): the room is left while the first batch's chat file write is on its way (its answer held a little), so
    // that write's check is always cut off by the move (before: only when the timing happened to fall there).
    await ev(() => { const f = window.fetch; window.__cut = 0; window.__plainFetch = f;
        window.fetch = async (u, o) => {
            if (String(u) === '/api/chats/save' && !window.__cut && __savePoint.state()?.lastIndex >= 40) { window.__cut = 1; const r = await f(u, o); await new Promise(z => setTimeout(z, 400)); return r; }
            return f(u, o);
        }; });
    const p3 = ev(() => __savePoint.handle('run').catch(() => {}));
    await page.waitForFunction(() => window.__cut === 1, null, { timeout: 15000 });
    const savedTo = await ev(() => __savePoint.state().lastIndex);
    await ev(async () => { window.__roomA = { chat: M.chat, meta: M.meta }; await M.switchChat('chatB', [], {}); await M.opened(); M.add(2); });
    await p3; await sleep(600); await ev(() => { window.fetch = window.__plainFetch; });
    // v0.7.0-b2c: the notice looked up among the warnings (not only the last); another warning about the part cut by the move
    // is checked on its own below.
    r = await ev(() => ({ toast: toastr.log.filter(x => x[0] === 'warning').map(x => x.slice(1).join(' ')).find(x => x.includes('방을 나가서')) || '', all: toastr.log.slice(-4).map(x => x[1]).join(' | '), interrupted: M.settings.savePoint.interrupted }));
    ok(r.toast.includes('방을 나가서 저장을 멈췄어요') && r.toast.includes(`#36–#${savedTo}`) && r.toast.includes('다시 세이브'), `3. 방을 옮기면 어느 방에서 어디까지 저장됐는지 알림 (${r.toast.slice(0, 90)})`);
    ok(!r.all.includes('대화나 채팅방이 바뀌어서'), '3. 옮겨 간 방에서 헷갈리는 취소 문구는 다시 띄우지 않음');
    ok(!r.all.includes('들어갔는지 확인하지 못했어요'), `3. (b2c) 옮겨 간 방에서 저장 확인 못 함 경고를 따로 띄우지 않음 (${r.all.slice(-60)})`);
    ok(Object.keys(r.interrupted || {}).length === 1, '3. 멈춘 방을 기억해 둠');
    ok(!(await banner()).shown, '3. 새 방에서는 안내 창이 사라짐');

    // 4. coming back: a notice, a HUD line with a button, cleared after the next save
    await ev(async () => { await M.switchChat('chatA', window.__roomA.chat, window.__roomA.meta); await M.opened(); });
    await sleep(200);
    r = await ev(() => toastr.log.at(-1)?.[1] || '');
    ok(r.includes('중간에 멈췄어요') && r.includes(`#${savedTo + 1}부터 미저장`), `4. 돌아오면 이어서 저장하라고 안내 (${r.slice(0, 60)})`);
    await ev(() => { $('#sp_wand').trigger('click'); __savePoint.render(true); });
    r = await ev(() => $('.sp-hud').text());
    ok(r.includes('지난 저장이 방을 옮기면서 중간에 멈췄어요') && r.includes('퀵세이브로 이어서'), '4. 상태 칸에 이어서 저장 버튼');
    await ev(() => { M.delay = 0; });
    await ev(() => __savePoint.handle('run'));
    r = await ev(() => ({ last: __savePoint.state().lastIndex, len: M.chat.length, interrupted: Object.keys(M.settings.savePoint.interrupted || {}).length, hud: $('.sp-hud').text() }));
    ok(r.last === r.len - 1 && r.interrupted === 0 && !r.hud.includes('중간에 멈췄어요'), '4. 이어서 저장하면 안내가 사라짐');

    // 5. a finished-notice gives way at once to the next save, and to another room
    await ev(() => { __savePoint.ui.open = false; $('#sp_overlay').hide(); M.add(4); M.delay = 0; });
    await ev(() => __savePoint.handle('run'));
    ok((await banner()).text.includes('저장 완료'), '5. 저장 완료 표시');
    await ev(() => { M.add(4); M.delay = 800; });
    const p5 = ev(() => __savePoint.handle('run'));
    await sleep(150);
    r = await banner();
    ok(r.shown && r.text.includes('저장 중입니다') && !r.text.includes('완료'), `5. 바로 다음 저장을 시작하면 이전 완료 표시 대신 저장 중 (${r.text.trim().slice(0, 20)})`);
    await p5; await sleep(50);
    ok((await banner()).text.includes('저장 완료'), '5. 다음 저장도 완료 표시');
    await ev(async () => { window.__roomA2 = { chat: M.chat, meta: M.meta }; await M.switchChat('chatC', [], {}); await M.opened(); M.add(2); });
    await sleep(100);
    ok(!(await banner()).shown, '5. 방을 옮기면 이전 방의 완료 표시가 바로 사라짐');
    await ev(async () => { await M.switchChat('chatA', window.__roomA2.chat, window.__roomA2.meta); await M.opened(); });
    await sleep(3700);

    // 6. a checkpoint whose chat-file write fails shows no "완료"
    await ev(() => { M.delay = 400; M.settings.savePoint.auto = true; M.settings.savePoint.autoEvery = 5; const b = M.chat.length; M.add(12, i => (i === b + 6 ? 'SCENEBREAK at the gate. ' : '') + `Message ${i}`);
        // v0.7.0-a: write 1 is the checkpoint's start mark (at the room's turn); the record's write (2) fails.
        // v0.7.0-b2c: the memory file's writes (turned away).
        M.memFailNth = 2; M.memFailKind = 'refused'; });
    await ev(() => { if (M.chat.at(-1).is_user) M.add(1); });
    const before6 = await ev(() => ({ last: __savePoint.state().lastIndex, calls: M.calls.length }));
    const p6 = ev(() => __savePoint.autoCollect());
    await page.waitForFunction(() => /^0\/\d+$/.test(document.querySelector('#sp_save_banner .sp-sb-title b')?.textContent || ''));
    ok((await banner()).text.includes('체크포인트 저장 중'), '6. 체크포인트도 첫 구간부터 완료 메시지 수 0/N 표시');
    await p6;
    await sleep(100);
    r = await ev(() => ({ b: (() => { const x = document.getElementById('sp_save_banner'); return { shown: !x.hidden, text: x.textContent }; })(), last: __savePoint.state().lastIndex, calls: M.calls.length, fail: __savePoint.state().autoFail, tone: document.getElementById('sp_save_banner').dataset.tone, auto: __savePoint.state().autoLast?.result || '' }));
    const t6 = await ev(() => toastr.log.slice(-3).map(x => x[1]).join(' | '));
    ok(r.calls - before6.calls >= 1 && r.fail?.stage === 'save' && r.auto.includes('실패') && t6.includes('체크포인트 실패'), `6. 저장 단계에서 실패한 체크포인트를 알리고 기록함 (${r.auto.slice(0, 40)})`);
    ok(!(r.b.shown && r.b.text.includes('완료')) && r.last === before6.last, `6. 기억 저장이 실패한 체크포인트는 완료로 표시하지 않음 (${r.b.text.trim().slice(0, 24)} / #${r.last})`);
    ok(r.b.shown && r.tone === 'warning', '6. 실패 결과는 경고 배너로 표시');
    await sleep(3700);
    ok((await banner()).shown && (await banner()).text.includes('실패'), '6. 실패 배너는 성공 표시의 3.5초보다 오래 유지');
    await ev(() => { M.memFailNth = 0; M.settings.savePoint.auto = false; });

    // 7. v0.7.5-a17: a running save's banner can be tucked away with ✕ (it can cover another window's buttons); the save goes
    // on, the banner stays away until it ends, and the result shows as usual. The next save shows its banner again.
    await sleep(100); await page.click('#sp_save_banner .sp-sb-close').catch(() => {});
    await ev(() => { M.add(30); M.delay = 900; });
    const p7 = ev(() => __savePoint.handle('run'));
    await sleep(300);
    r = await ev(() => { const b = document.getElementById('sp_save_banner'); return { shown: !b.hidden, close: !b.querySelector('.sp-sb-close').hidden, tone: b.dataset.tone }; });
    ok(r.shown && r.close && r.tone === 'running', `7. 저장 중 배너에도 ✕ (${JSON.stringify(r)})`);
    await page.click('#sp_save_banner .sp-sb-close');
    ok(!(await banner()).shown && await ev(() => !__savePoint.ui.open), '7. ✕를 누르면 배너만 숨김 (창은 안 열림)');
    await page.waitForFunction(() => /^15\//.test(String(__savePoint.ui.progress || '').match(/(\d+\/\d+)메시지/)?.[1] || ''), null, { timeout: 15000 }).catch(() => {});
    await sleep(200);
    ok(!(await banner()).shown && await ev(() => !!__savePoint.ui.run), '7. 저장이 이어지는 동안 다시 뜨지 않음');
    await p7; await sleep(100);
    r = await banner();
    ok(r.shown && r.text.includes('저장 완료'), `7. 끝나면 결과 배너는 평소처럼 (${r.text.trim().slice(0, 24)})`);
    await page.click('#sp_save_banner .sp-sb-close').catch(() => {});
    await ev(() => { M.add(4); M.delay = 600; });
    const p7b = ev(() => __savePoint.handle('run'));
    await sleep(200);
    ok((await banner()).shown && (await banner()).text.includes('저장 중입니다'), '7. 다음 저장에서는 배너가 다시 뜸');
    await p7b;

    await browser.close(); srv.close();
    console.log(failures ? `${failures} FAILED` : 'ALL PASS');
    process.exit(failures ? 1 : 0);
})();
