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
    const srv = await serve(), browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SHOTS ? 2 : 1 });
    page.on('pageerror', e => { console.log('PAGE ERROR', e.message); failures++; });
    await page.goto(`http://localhost:${srv.address().port}/`); await page.waitForFunction(() => !!globalThis.__savePoint);
    // a new page is still opening its room for a moment; a save pressed then is refused (as meant), so wait.
    await page.evaluate(() => M.opened());
    const ev = (fn, arg) => page.evaluate(fn, arg), run = () => ev(() => __savePoint.autoCollect());
    const banner = () => ev(() => { const b = document.getElementById('sp_save_banner'); return b ? { shown: !b.hidden, text: b.textContent, tone: b.dataset.tone, top: b.style.top } : { shown: false }; });
    await ev(() => { M.settings.savePoint.check = false; M.add(21); });

    // 1. the status panel folds on phones; the status line stands for the details
    await ev(() => document.querySelector('#sp_open').click());
    let r = await ev(() => ({ folded: !!document.querySelector('.sp-hud.sp-hud-folded'), chip: $('.sp-hud-chip').text(), more: getComputedStyle(document.querySelector('.sp-hud-more')).display, h: document.querySelector('.sp-hud').offsetHeight }));
    ok(r.folded && r.more === 'none' && r.chip.includes('미저장') && r.chip.includes('주입 0 / 6,000 토큰'), `1. 휴대폰 폭에서 접힌 요약 줄에 미저장·주입 토큰 표시 (${r.chip.trim()})`);
    await page.click('.sp-hud-chip');
    r = await ev(() => ({ open: !!document.querySelector('.sp-hud.sp-hud-open'), saved: M.settings.savePoint.hudOpen, more: getComputedStyle(document.querySelector('.sp-hud-more')).display }));
    ok(r.open && r.saved === true && r.more !== 'none', '1. 요약 줄을 누르면 펼쳐지고 선택을 기억');
    await page.click('.sp-hud-chip');
    await ev(() => document.querySelector('[data-act=close]').click());

    // 2. a failed checkpoint: original range kept, remaining range shown, request breakdown recorded
    await ev(() => { M.throwNext = new Error('Load failed'); });
    await run();
    r = await ev(() => ({ f: __savePoint.state().autoFail, report: __savePoint.reportText(__savePoint.state()) }));
    const sizes = (r.report.match(/입력 내역: ([^\n]+)/) || [])[1] || '';
    const total = Number(((r.report.match(/입력 ([\d,]+)자 \(확장이 만든 요청 기준\)/) || [])[1] || '0').replace(/,/g, ''));
    const sum = [...sizes.matchAll(/([\d,]+)(?= ·|$)/g)].reduce((a, m) => a + Number(m[1].replace(/,/g, '')), 0);
    ok(sizes.includes('지침·출력 형식') && sizes.includes('새 원문') && total > 0 && sum === total, `2. 결과 복사에 요청 분량 내역, 합계 = 전체 입력 (${sum}/${total})`);
    ok(r.report.includes('첫 본문 수신 없음') && r.report.includes('첫 사고 수신'), '2. 첫 사고·첫 본문 수신을 따로 기록, 본문이 없으면 없음');
    ok(r.report.includes('실패한 요청: #0–') && r.report.includes('현재 재시도가 필요한 범위: #0–'), '2. 실패한 요청과 현재 남은 범위를 따로 표시');
    // 3. the failure banner stays until tapped, then opens the details
    r = await banner();
    ok(r.shown && r.tone === 'warning' && r.text.includes('눌러서 자세히 보기'), '3. 실패 배너 표시와 누르기 안내');
    await page.waitForTimeout(9000);
    ok((await banner()).shown, '3. 실패 배너는 시간이 지나도 남아 있음');
    if (SHOTS) await page.screenshot({ path: path.join(OUT, 'status-banner-fail.png') });
    await page.click('#sp_save_banner');
    r = await ev(() => ({ open: __savePoint.ui.open, hud: !!document.querySelector('.sp-hud.sp-hud-open'), details: document.querySelector('[data-group=hud-autofail]')?.open, chip: document.querySelector('.sp-hud-chip')?.className, b: !document.getElementById('sp_save_banner').hidden }));
    ok(r.open && r.hud && r.details && !r.b && r.chip.includes('sp-alerting'), '3. 누르면 창이 열리고 실패 상세가 펼쳐지며 배너는 닫힘, 요약 줄은 경고색');
    ok(await ev(() => $('.sp-hud-chip').text().includes('실패 1')), '3. 같은 실패를 두 번 세지 않음');
    if (SHOTS) await page.screenshot({ path: path.join(OUT, 'status-open-fail.png') });
    await ev(() => document.querySelector('[data-act=close]').click());

    // 4. a part saved later: the old record keeps its numbers, the remaining range moves
    await ev(() => { M.add(20); });
    await ev(() => { M.throwNext = null; });
    // force a partial: save only the first batch, then fail
    await ev(() => { M.settings.savePoint.inputChars = 20000; M.failSecond = true; M.partialSeen = 0;
        const get = SillyTavern.getContext; SillyTavern.getContext = () => { const c = get(); return { ...c, generateRaw: async args => {
            const raw = await c.generateRaw(args); if (M.failSecond && ++M.partialSeen === 2) throw new Error('Second batch failed'); return raw; } }; };
        M.add(30, i => 'Message ' + i + ' ' + 'long words '.repeat(120)); });
    await ev(() => __savePoint.summarize());
    r = await ev(() => ({ f: __savePoint.state().autoFail, last: __savePoint.state().lastIndex, report: __savePoint.reportText(__savePoint.state()) }));
    ok(r.f && r.f.from === 0 && r.report.includes(`현재 재시도가 필요한 범위: #${r.last + 1}–`), `4. 예전 실패 번호는 그대로, 남은 범위만 갱신 (#${r.f?.from} / 남은 #${r.last + 1})`);
    await ev(() => { M.failSecond = false; M.settings.savePoint.inputChars = 60000; });

    // 5. a result while the page is hidden waits until it is visible again
    await ev(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); M.add(2); });
    await ev(() => __savePoint.summarize());
    r = await banner();
    ok(!r.shown || r.tone === 'running', '5. 화면이 꺼져 있는 동안 끝난 결과는 바로 띄우지 않음');
    await ev(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange')); });
    r = await banner();
    ok(r.shown && /저장 완료/.test(r.text), `5. 화면이 다시 보이면 결과 배너 표시 (${r.text?.trim().slice(0, 20)})`);
    await ev(() => document.querySelector('#sp_open').click());
    r = await ev(() => ({ tokens: __savePoint.ui.inj?.tokens, chip: $('.sp-hud-chip').text(),
        detail: [...document.querySelectorAll('.sp-hud-meta > span')].find(x => x.textContent.startsWith('주입 '))?.textContent }));
    ok(r.tokens > 0 && r.chip.includes(r.detail) && r.detail.includes(r.tokens.toLocaleString()), '5. 저장 후 요약 줄과 펼친 상세의 실제 주입 토큰이 일치');
    await ev(() => document.querySelector('[data-act=close]').click());

    // 6. the on-screen keyboard: the banner follows the visible part of the page
    await ev(() => { Object.defineProperty(window.visualViewport, 'offsetTop', { configurable: true, get: () => 320 }); window.visualViewport.dispatchEvent(new Event('scroll')); });
    r = await banner();
    ok(r.top === '328px', `6. 키보드로 화면이 밀리면 보이는 영역 맨 위로 (${r.top})`);
    await ev(() => { Object.defineProperty(window.visualViewport, 'offsetTop', { configurable: true, get: () => 0 }); window.visualViewport.dispatchEvent(new Event('scroll')); });
    ok((await banner()).top === '', '6. 키보드가 내려가면 원래 위치');

    // 7. wide screens start unfolded
    const wide = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    await wide.goto(`http://localhost:${srv.address().port}/`); await wide.waitForFunction(() => !!globalThis.__savePoint); await wide.evaluate(() => M.opened());
    await wide.evaluate(() => { M.add(3); document.querySelector('#sp_open').click(); });
    ok(await wide.evaluate(() => !!document.querySelector('.sp-hud.sp-hud-open')), '7. 넓은 화면은 처음부터 펼침');

    // 8. an input rejected before sending cannot borrow a previous successful request
    const small = await browser.newPage({ viewport: { width: 390, height: 844 } });
    small.on('pageerror', e => { console.log('PAGE ERROR', e.message); failures++; });
    await small.goto(`http://localhost:${srv.address().port}/`); await small.waitForFunction(() => !!globalThis.__savePoint && __savePoint.vault.ready); await small.evaluate(() => M.opened());
    await small.evaluate(async () => {
        M.settings.savePoint.check = false; M.add(21); await __savePoint.summarize();
        M.add(20); M.settings.savePoint.inputChars = 5000; await __savePoint.autoCollect();
    });
    r = await small.evaluate(() => ({ f: __savePoint.state().autoFail, last: __savePoint.ui.lastRequest,
        report: __savePoint.reportText(__savePoint.state()), calls: M.calls.length }));
    ok(r.f.attempts === 0 && r.f.requestNotSent && r.f.requestLines.length === 0 && r.last.status === 'received',
        '8. 전송 전 실패는 이전 성공 요청을 실패 기록으로 붙이지 않음');
    ok(r.report.includes('요청 전 입력 검사에서 중단 · AI 호출 없음') && !r.report.split('[체크포인트 실패 · 수집]')[1].includes('실패한 요청의 기록:'),
        '8. 결과 복사에 AI 호출 없음 표시, 마지막 성공 요청은 별도로 보존');

    // 9. distinct failures count separately even when they have exactly the same timestamp
    const twice = await browser.newPage({ viewport: { width: 390, height: 844 } });
    twice.on('pageerror', e => { console.log('PAGE ERROR', e.message); failures++; });
    await twice.goto(`http://localhost:${srv.address().port}/`); await twice.waitForFunction(() => !!globalThis.__savePoint && __savePoint.vault.ready); await twice.evaluate(() => M.opened());
    await twice.evaluate(async () => {
        const now = Date.now(); Date.now = () => now;
        M.settings.savePoint.check = false; M.add(21); M.throwNext = new Error('First request failed');
        await __savePoint.autoCollect();
        M.throwNext = new Error('Second request failed'); await __savePoint.summarize();
        document.querySelector('#sp_open').click();
    });
    r = await twice.evaluate(() => ({ a: __savePoint.state().autoFail, b: __savePoint.ui.lastError, chip: $('.sp-hud-chip').text() }));
    ok(r.a.at === r.b.at && r.a.failureId && r.b.failureId && r.a.failureId !== r.b.failureId && r.chip.includes('실패 2'),
        '9. 같은 시각의 별개 실패는 고유 ID로 구분해 2건 표시');
    ok((await twice.evaluate(() => $('.sp-err').length)) === 2, '9. 별개 실패면 체크포인트 실패·마지막 실패 상자 둘 다 (v0.7.7-a1)');
    // Long warning lines wrap so the token count cannot push failures out of view.
    const themes = await twice.evaluate(() => [...document.querySelectorAll('#sp_settings [data-set="theme"] option')].map(x => x.value));
    const clipped = [];
    for (const width of [360, 390, 1100]) {
        await twice.setViewportSize({ width, height: 900 });
        for (const theme of themes) {
            const fits = await twice.evaluate(theme => {
                M.settings.savePoint.theme = theme; M.settings.savePoint.hudOpen = false; M.settings.savePoint.budget = 100000;
                __savePoint.refreshInjection(); __savePoint.render(true);
                const chip = document.querySelector('.sp-hud-chip'), text = chip.firstElementChild, arrow = chip.lastElementChild;
                return chip.getAttribute('aria-expanded') === 'false' && chip.textContent.includes('주입 0 / 100,000 토큰') && chip.textContent.includes('실패 2')
                    && text.scrollWidth <= text.clientWidth + 1 && text.scrollHeight <= text.clientHeight + 1
                    && arrow.getBoundingClientRect().right <= chip.getBoundingClientRect().right && chip.scrollWidth <= chip.clientWidth + 1;
            }, theme);
            if (!fits) clipped.push(`${width}/${theme}`);
        }
    }
    ok(themes.length > 0 && !clipped.length, `10. 접힌 상태에서도 토큰·실패 표시·화살표가 잘리지 않음 (${themes.length}개 테마·360/390/1100px): ${clipped.join(', ') || '정상'}`);

    // 11. (v0.7.7-a1, real use) a checkpoint failure with many error lines: its errors are shown once, the open status
    // part scrolls as one block, and the tabs stay in the window (PC and phone width).
    for (const [w, h] of [[1200, 780], [390, 844]]) {
        const big = await browser.newPage({ viewport: { width: w, height: h } });
        big.on('pageerror', e => { console.log('PAGE ERROR', e.message); failures++; });
        await big.goto(`http://localhost:${srv.address().port}/`); await big.waitForFunction(() => !!globalThis.__savePoint && __savePoint.vault.ready); await big.evaluate(() => M.opened());
        r = await big.evaluate(async () => {
            M.settings.savePoint.check = false; M.add(21); M.badJson = true;
            await __savePoint.autoCollect();
            const st = __savePoint.state();
            const lines = Array.from({ length: 30 }, (_, i) => `changes[${i}] ("A long made-up record text that keeps going for a while").who[1] "new${i}" (Kite ${i}) is a item, but must be a person. Only people can be listed here.`);
            st.autoFail.detail.push(...lines); __savePoint.ui.lastError.detail.push(...lines); __savePoint.adoptPage();
            M.settings.savePoint.hudOpen = true;
            if (!__savePoint.ui.open) document.querySelector('#sp_open').click();
            __savePoint.ui.savesOpen.set('hud-autofail', true); __savePoint.ui.savesOpen.set('hud-err', true);
            __savePoint.render(true);
            await new Promise(r => setTimeout(r, 100));
            const more = document.querySelector('#sp_overlay .sp-hud-more'), win = document.querySelector('#sp_overlay .sp-window').getBoundingClientRect();
            const nav = document.querySelector('#sp_overlay .sp-tab-nav').getBoundingClientRect();
            const inner = [...more.querySelectorAll('.sp-scroll')];
            const report = __savePoint.reportText(st);
            return { errs: document.querySelectorAll('#sp_overlay .sp-err').length, chip: $('.sp-hud-chip').text(),
                scrolls: more.scrollHeight > more.clientHeight + 1, moreH: more.clientHeight, vh: innerHeight,
                navIn: nav.bottom <= win.bottom + 1 && nav.top >= win.top, innerOwn: inner.some(x => x.scrollHeight > x.clientHeight + 1),
                report, same: report.includes('[마지막 실패]') && report.includes('(위 체크포인트 실패와 같은 실패)'),
                once: report.split('"new7" (Kite 7)').length - 1 };
        });
        ok(r.errs === 1 && r.chip.includes('실패 1'), `11. (${w}px) 같은 실패는 오류 상자 하나만 (상자 ${r.errs})`);
        ok(r.scrolls && r.moreH <= r.vh * 0.35 && r.navIn && !r.innerOwn, `11. (${w}px) 펼친 칸은 한 번에 스크롤, 탭은 창 안 (높이 ${r.moreH}/${r.vh}, 탭 ${r.navIn}, 안쪽 따로 스크롤 ${r.innerOwn})`);
        ok(r.same && r.once === 1, `11. (${w}px) 결과 복사에도 같은 오류 줄은 한 번만 (${r.once}번)`);
        await big.close();
    }
    // 12. (v0.7.7-a2, real use) a reply with one point under the wrong scene is saved on the first request, the point in its scene
    {
        const mv = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        mv.on('pageerror', e => { console.log('PAGE ERROR', e.message); failures++; });
        await mv.goto(`http://localhost:${srv.address().port}/`); await mv.waitForFunction(() => !!globalThis.__savePoint && __savePoint.vault.ready); await mv.evaluate(() => M.opened());
        r = await mv.evaluate(async () => {
            M.settings.savePoint.check = false; M.add(10);
            M.tweak = (data, { msgs }) => {
                const n = msgs.map(m => m.n), mid = n[Math.floor(n.length / 2)], t = data.scenes[0];
                const a = { ...t, ended: true, points: [{ text: 'They met at the gate.', kind: 'moment', key: false, msgs: [n[0]] },
                    { text: 'They shared tea later.', kind: 'moment', key: true, msgs: [mid + 1] }] };
                const b = { ...t, scene: 'new', start: mid, title: 'Later', points: [{ text: 'They sat down.', kind: 'moment', key: false, msgs: [mid] }] };
                delete b.time; delete a.time;
                data.scenes = [a, b];
            };
            const before = M.calls.length;
            await __savePoint.summarize();
            M.tweak = null;
            const st = __savePoint.state();
            return { calls: M.calls.length - before, last: st.lastIndex, n: M.chat.length, fix: __savePoint.ui.lastFix?.text || '', err: __savePoint.ui.lastError?.detail || null,
                scenes: st.mem.scenes.map(sc => sc.segs.flatMap(g => g.points.map(p => p.text))) };
        });
        ok(r.calls === 1 && r.last === r.n - 1 && !r.err, `12. 장면을 잘못 단 요약 줄이 있어도 재요청 없이 저장 (요청 ${r.calls}, 기록 ${r.last + 1}/${r.n})`);
        ok(JSON.stringify(r.scenes) === JSON.stringify([['They met at the gate.'], ['They sat down.', 'They shared tea later.']]) && r.fix.includes('요약 1줄을 그 장면으로 옮겼어요'),
            `12. 그 줄은 근거 메시지의 장면으로 · 자동 보정 줄에 표시 (${JSON.stringify(r.scenes)} / ${r.fix})`);
        await mv.close();
    }
    await browser.close(); srv.close();
    console.log(failures ? `${failures} FAILED` : 'ALL PASS'); process.exit(failures ? 1 : 0);
})();
