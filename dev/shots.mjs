// SPDX-License-Identifier: AGPL-3.0-only
// Headless Chromium check of the Sigma Book window on a throwaway Sigma (Termux recipe, testing.md §3).
//     node dev/shots.mjs            # writes dev/shots/*.png and prints what it measured
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

Object.defineProperty(process, 'platform', { value: 'linux' });
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const OUT = path.join(here, 'shots');
fs.mkdirSync(OUT, { recursive: true });
const SIGMA = process.env.SIGMA_DIR || path.resolve(process.env.HOME, 'ProjectSigma-main');
const { chromium } = createRequire(path.join(process.env.HOME, 'x.js'))('playwright-core');
const { startSigma } = await import(pathToFileURL(path.join(SIGMA, 'tools/extension-kit/index.mjs')).href);

// the loopback model
let n = 0;
const upstream = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = JSON.parse(raw || '{}');
    n++;
    const long = n === 2;
    const content = JSON.stringify({
        title: ['Lantern bridge', 'The long ride', 'Salt and iron', 'A quiet room', 'Letters home'][n % 5],
        opener: 'x',
        content: long
            ? '# The Long Ride\nTime period: three days.\n\n## Major Beats\n- Wren leaves the library at dusk with the sealed letter.\n- The bridge guard demands a toll she cannot pay, so she trades the silver lantern.\n- They share a fire; he admits he knew her mother.\n\n## Outcome & Continuity\n- The lantern is gone. The letter is unopened. Someone follows them.'
            : `Wren and the stranger walk the river road. Beat ${n}: a lantern is lit, a promise is made, and nothing is said about the letter.`,
        keywords: ['lantern', 'river road', 'sealed letter', 'toll bridge'],
        short_comment: ['Wren trades the lantern to cross the bridge.', 'The stranger admits he knew her mother.', 'Someone starts following them.'][n % 3],
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], model: 'loopback-1' }));
});
await new Promise(r => upstream.listen(0, '127.0.0.1', r));

const sigma = await startSigma({ prefix: 'sigma-book-shots', extensions: [root] });
const { attachFeed } = await import(pathToFileURL(path.join(SIGMA, 'server/lib/feed.js')).href);
const { config } = await import(pathToFileURL(path.join(SIGMA, 'server/config.js')).href);
if (!config.dataDir.includes('sigma-book-shots')) throw new Error(`not a throwaway home: ${config.dataDir}`);
attachFeed(sigma.server);
const me = sigma.session;
const report = { shots: [] };
try {
    await me.enable('sigma-book', true);
    await me.api('/llm/profiles', 'POST', { name: 'loopback', kind: 'openai', baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, apiKey: 'k', model: 'loop' });
    const set = (v) => me.api('/settings', 'PATCH', Object.fromEntries(Object.entries(v).map(([k, x]) => [`ext:sigma-book:${k}`, x])));
    await set({ lag: 6, window: 5, arcAfter: 3, arcLag: 2, volumes: true, volumeAfter: 2, volumeLag: 1 });
    const { id: charId } = await me.importCard({ name: 'Wren', description: 'A quiet traveller.', first_mes: 'Hello.' });
    const chat = (await me.api(`/characters/${charId}/chats`, 'POST', { name: 'The long ride' })).body.id;
    const messages = Array.from({ length: 79 }, (_, i) => ({ name: i % 2 ? 'Wren' : 'User', is_user: i % 2 === 0, is_system: false, mes: `Line ${i} of the story.`, send_date: 1700000000000 + i * 1000 }));
    await me.api(`/chats/${chat}/messages`, 'PUT', { messages });
    await me.api(`/chats/${chat}/messages`, 'POST', { mes: 'The eightieth line, which makes a chapter due.' });
    const books = me.ext('sigma-book');
    for (let i = 0; i < 100; i++) {
        await new Promise(r => setTimeout(r, 200));
        const s = (await books(`/chats/${chat}`)).body;
        if (i > 3 && !s.working) { report.entries = s.entries.map(e => `${e.tier}:${e.number}${e.active ? '' : 'x'}`); break; }
    }
    // an empty chat, for the empty state
    const empty = (await me.api(`/characters/${charId}/chats`, 'POST', { name: 'Fresh chat' })).body.id;
    // a stray: the user unhides a filed message
    const msgs = (await me.api(`/chats/${chat}`)).body.messages;
    await me.api(`/chats/${chat}/messages`, 'PATCH', { ids: [msgs[1].id], hidden: false });

    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/data/data/com.termux/files/usr/bin/chromium-browser', headless: true, args: ['--no-sandbox', '--disable-gpu', '--headless=new'] });
    for (const [label, width, height, mobile] of [['desktop', 1400, 900, false], ['phone', 390, 844, true]]) {
        const ctxp = await browser.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 1 });
        const page = await ctxp.newPage();
        const errs = [];
        page.on('pageerror', e => errs.push(`pageerror ${e.message}`));
        page.on('console', m => { if (m.type() === 'error') errs.push(`console ${m.text()}`); });
        page.on('response', r => { if (r.status() >= 400) errs.push(`${r.status()} ${r.url().replace(/\?.*/, '')}`); });
        await page.goto(sigma.base);
        await page.waitForFunction(() => window.switchView && window.chatsModule, null, { timeout: 60000 });
        const shot = async (name, locator) => {
            const file = path.join(OUT, `${name}-${label}.png`);
            await page.screenshot({ path: file });
            report.shots.push(file);
        };
        const openWindow = async (chatId) => {
            await page.evaluate((id) => { void window.chatsModule.openChatById(id); }, chatId);
            await page.waitForSelector('#chatConvInput', { timeout: 30000 });
            await page.waitForTimeout(600);
            if (mobile) {
                await page.click('#chatConvOptions');
                await page.waitForTimeout(500);
                await page.click('[data-opt="win:extBtn-sigma-book-shelf"]');
            } else {
                await page.click('#extBtn-sigma-book-shelf');
            }
            await page.waitForSelector('#extWin-sigma-book-shelf .sbk-head', { timeout: 20000 });
            await page.waitForFunction(() => !!document.querySelector('#extWin-sigma-book-shelf .sbk-covers')?.textContent, null, { timeout: 20000 }).catch(async (e) => {
                await page.screenshot({ path: path.join(OUT, `debug-${label}.png`) });
                report.debug = { text: await page.evaluate(() => document.querySelector('#extWin-sigma-book-shelf')?.innerText.slice(0, 600)), errs };
                throw e;
            });
            await page.waitForTimeout(500);
        };
        await openWindow(chat);
        const win = '#extWin-sigma-book-shelf';
        await shot('1-shelf');
        const geom = await page.evaluate((w) => {
            const el = document.querySelector(w);
            const over = [...el.querySelectorAll('*')].filter(e => e.getBoundingClientRect().right > el.getBoundingClientRect().right + 1 && getComputedStyle(e).position !== 'fixed').slice(0, 5).map(e => e.className);
            return { docScrollWidth: document.documentElement.scrollWidth, winRight: Math.round(el.getBoundingClientRect().right), over, head: el.querySelector('.sbk-covers')?.textContent, chip: el.querySelector('.sbk-chip')?.textContent, pills: [...el.querySelectorAll('.sbk-pill')].map(p => p.textContent), notes: [...el.querySelectorAll('.sbk-note-text')].map(p => p.textContent), sections: [...el.querySelectorAll('.sbk-section-title')].map(p => p.textContent), entries: el.querySelectorAll('.sbk-entry').length };
        }, win);
        report[label] = geom;
        // open the first entry, then edit it
        await page.click(`${win} .sbk-entry > summary`);
        await page.waitForTimeout(300);
        await shot('2-open');
        await page.click(`${win} .sbk-entry[open] [data-sbk-entry="edit"]`);
        await page.waitForTimeout(300);
        await shot('3-edit');
        // type into the editor and let a read land: the typed text must stay
        await page.fill(`${win} [data-sbk-edit="content"]`, 'My words, typed by hand.');
        await page.evaluate(() => document.querySelector('#extWin-sigma-book-shelf')); 
        await me.ext('sigma-book')(`/chats/${chat}`, 'PUT', { paused: true });
        await page.waitForTimeout(1500);
        report[`${label}EditKept`] = await page.inputValue(`${win} [data-sbk-edit="content"]`);
        await me.ext('sigma-book')(`/chats/${chat}`, 'PUT', { paused: false });
        await page.click(`${win} [data-sbk-entry="cancel"]`);
        // the prompt preview
        await page.click(`${win} [data-sbk="preview"]`);
        await page.waitForSelector('.sbk-preview .sbk-prompt', { timeout: 15000 });
        await page.waitForTimeout(400);
        await shot('4-preview');
        await page.keyboard.press('Escape');
        await page.waitForTimeout(300);
        // maintenance fold
        await page.evaluate((w) => { const f = document.querySelector(`${w} .sbk-maint`); f.open = true; f.scrollIntoView(); }, win);
        await page.waitForTimeout(300);
        await shot('5-maintenance');
        report[`${label}Errors`] = errs;
        // settings section
        await page.evaluate(() => window.openSettingsToSection?.('extensions'));
        await page.waitForTimeout(800);
        await page.click('[data-ext-more="sigma-book"]').catch(() => {});
        await page.waitForSelector('[data-ext-section="sigma-book"]', { timeout: 10000 }).catch(() => {});
        await page.evaluate(() => document.querySelector('[data-ext-section="sigma-book"]')?.scrollIntoView({ block: 'start' }));
        await page.waitForTimeout(600);
        await shot('6-settings');
        await ctxp.close();
    }
    // the empty state, desktop
    {
        const ctxp = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
        const page = await ctxp.newPage();
        await page.goto(sigma.base);
        await page.waitForFunction(() => window.switchView && window.chatsModule, null, { timeout: 60000 });
        await page.evaluate((id) => { void window.chatsModule.openChatById(id); }, empty);
        await page.waitForSelector('#chatConvInput', { timeout: 30000 });
        await page.waitForTimeout(600);
        await page.click('#chatConvOptions');
        await page.waitForTimeout(500);
        await page.click('[data-opt="win:extBtn-sigma-book-shelf"]');
        await page.waitForSelector('#extWin-sigma-book-shelf .sbk-empty', { timeout: 20000 });
        await page.waitForTimeout(400);
        const file = path.join(OUT, '7-empty-phone.png');
        await page.screenshot({ path: file });
        report.shots.push(file);
        await ctxp.close();
    }
    await browser.close();
} catch (e) {
    report.error = e.stack || String(e);
}
console.log(JSON.stringify(report, null, 1));
upstream.closeAllConnections?.();
upstream.close();
await new Promise(r => setTimeout(r, 900));
try { sigma.close(); } catch { /* going down */ }
process.exit(report.error ? 1 : 0);
