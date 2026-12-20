// SPDX-License-Identifier: AGPL-3.0-only
// README pictures, made on a throwaway Sigma with a made-up fantasy chat and a stand-in model (no real chats, no real model).
//     node dev/readme-media.mjs     # writes docs/images/*.png
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

Object.defineProperty(process, 'platform', { value: 'linux' });
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const OUT = path.join(root, 'docs', 'images');
fs.mkdirSync(OUT, { recursive: true });
const SIGMA = process.env.SIGMA_DIR || path.resolve(process.env.HOME, 'ProjectSigma-main');
const { chromium } = createRequire(path.join(process.env.HOME, 'x.js'))('playwright-core');
const { startSigma } = await import(pathToFileURL(path.join(SIGMA, 'tools/extension-kit/index.mjs')).href);

// ---- the story: Rowan (the reader) and Seraphina, 42 messages
const LINES = [
    ['S', '*You wake on a bed of moss under silver leaves. A woman with long pink hair kneels beside you, her hands glowing softly over the bandage on your arm.* Easy now. The wolves on the north road nearly had you. I am Seraphina, and this glade is under my protection.'],
    ['R', 'Wolves... right. I remember the road going dark. Thank you, Seraphina. I am Rowan. How long was I out?'],
    ['S', '*She smiles and helps you sit up.* Two days. Your arm will hold, but do not ask it to swing a sword just yet. The wolves were not ordinary, Rowan. Their eyes burned like coals.'],
    ['R', 'Burning eyes? I have travelled these woods for years and never seen that. What is happening out there?'],
    ['S', '*Her gaze drifts to the edge of the glade, where the trees stand too still.* Something is wearing thin. The old ward that keeps the Eldergrove safe has been failing since the last full moon.'],
    ['R', 'Then let me help. You saved my life. I can at least carry a lantern for you.'],
    ['S', '*She laughs, a bright sound.* A lantern-bearer. Very well. The ward is anchored in a stone at the old shrine, half a day east. If it is cracked, I can mend it, but not alone.'],
    ['R', 'Half a day east. I know that path. When do we leave?'],
    ['S', 'At first light. *She presses a small moonstone into your palm, cool and faintly glowing.* Keep this close. If the dark comes near, it will warm. Do not lose it.'],
    ['R', '*I close my hand around the moonstone.* I will keep it safe. Is there anything else I should know?'],
    ['S', 'Only that I am not certain what we will find. *She looks away.* The ward was raised by my sister, Lyra, long ago. I have not heard from her in years.'],
    ['R', 'Your sister made it? Then maybe she can tell us why it is failing.'],
    ['S', '*At dawn you walk east together. Mist hangs between the trunks, and the birds fall silent as you near the shrine, a ring of grey stones around a tall white pillar.* There. The ward stone.'],
    ['R', 'Gods. There is a crack running right down the middle of it.'],
    ['S', '*She lays her hand on the stone and winces.* It was not time that broke it. Something struck it from inside the forest. *A low growl rolls out of the mist.*'],
    ['R', '*I raise the lantern and draw my short sword with my good arm.* Those eyes again. Three of them, maybe four.'],
    ['S', 'Shadow-hounds. Stay behind me and hold the moonstone up, Rowan. Light is the one thing they hate.'],
    ['R', '*I hold the moonstone high. It blazes white in my fist.*'],
    ['S', '*The hounds lunge. The light throws two of them back howling, but the third slips past and its claws rake Seraphina\'s shoulder before she drives it off with a burst of green fire.*'],
    ['R', 'Seraphina! You are bleeding. We need to get out of here.'],
    ['S', '*She leans on you, breathing hard.* The ward will hold one more night. There is a hunter\'s cabin by the stream, an hour west. Help me there.'],
    ['R', '*I take most of her weight and we limp west until the cabin appears, dark and empty. I bar the door behind us and light a fire.*'],
    ['S', '*She sits by the fire and tends her shoulder with shaking hands.* You held your ground. Most travellers would have run.'],
    ['R', 'You did not run when the wolves had me. Let me help with that bandage.'],
    ['S', '*She lets you wrap the wound, watching the flames.* I should tell you the truth. The hounds came from the mountain. That is where Lyra went the night she vanished.'],
    ['R', 'You think the hounds have something to do with her?'],
    ['S', 'I think she is trapped up there, and her ward is failing because she is. *Her voice catches.* I have been afraid to go alone.'],
    ['R', 'Then you will not go alone. We find Lyra, and we mend the ward together.'],
    ['S', '*She looks at you for a long moment, then nods.* Thank you, Rowan. Sleep now. The road up the mountain is hard.'],
    ['R', '*I sleep by the fire, the moonstone cool in my hand all night.*'],
    ['S', '*Morning comes grey and cold. Seraphina is already at the door, her shoulder bound, her staff in hand.* Storm clouds over the peak. We should move before the pass closes.'],
    ['R', 'Ready when you are. How is the shoulder?'],
    ['S', 'Stiff, but it will do. *She steps out into the wind.* The pass begins at the river ford. Stay close.'],
    ['R', '*We follow the stream north until it widens into a fast, cold river.* That ford looks deeper than it should be.'],
    ['S', 'The snowmelt came early. *She tests the water with her staff.* We cross where the stones show. One step at a time.'],
    ['R', '*I take her hand and we wade in, the current tugging at our knees.*'],
    ['S', '*Halfway across, she stops and points upstream. On a rock above the rapids sits a fox made of pale blue light, watching you.* That is Lyra\'s familiar. She is still alive.'],
    ['R', 'Then she is waiting for us. Come on, the far bank is close.'],
    ['S', '*You reach the far bank soaked to the waist. The fox flickers once and runs up the mountain path, stopping to look back.* It wants us to follow.'],
    ['R', 'Then we follow. Keep the moonstone between us, in case the hounds come back.'],
    ['S', '*She smiles, tired but bright.* Lantern-bearer to the end. Lead the way, Rowan.'],
    ['R', '*I start up the path after the glowing fox, Seraphina at my side, the storm gathering above us.*'],
];

const CHAPTERS = [
    { title: 'The Glade', content: 'Rowan wakes in Seraphina\'s glade two days after wolves with burning eyes attacked him on the north road; she healed his arm. Seraphina, guardian of the Eldergrove, explains that the old ward protecting the forest has been failing since the last full moon. Rowan offers to help her as a lantern-bearer.', keywords: ['glade', 'north road', 'wolves', 'burning eyes', 'Eldergrove', 'ward', 'lantern-bearer'], short_comment: 'Rowan owes Seraphina his life and joins her to save the ward.' },
    { title: 'Moonstone', content: 'Seraphina says the ward is anchored in a stone at the old shrine, half a day east, and she cannot mend it alone. She gives Rowan a moonstone that warms when darkness is near. She admits the ward was raised by her sister Lyra, who has not been heard from in years.', keywords: ['moonstone', 'old shrine', 'ward stone', 'Lyra', 'sister'], short_comment: 'Rowan now carries the moonstone; Lyra is named.' },
    { title: 'The Cracked Stone', content: 'At dawn they reach the shrine and find the ward stone cracked down the middle, struck from inside the forest. Shadow-hounds with burning eyes attack. Rowan raises the moonstone, whose light drives two hounds back, but a third wounds Seraphina\'s shoulder before her green fire repels it.', keywords: ['shrine', 'cracked ward stone', 'shadow-hounds', 'moonstone light', 'green fire', 'shoulder wound'], short_comment: 'The ward stone is cracked and Seraphina is hurt.' },
    { title: 'The Hunter\'s Cabin', content: 'Rowan helps the wounded Seraphina to a hunter\'s cabin an hour west and bars the door. By the fire he bandages her shoulder. She praises him for not running, as she did not run when the wolves had him.', keywords: ['hunter\'s cabin', 'stream', 'fire', 'bandage'], short_comment: 'Trust grows between them at the cabin.' },
    { title: 'Lyra\'s Mountain', content: 'Seraphina reveals that the hounds came from the mountain where Lyra vanished, and believes Lyra is trapped there, which is why the ward fails. Rowan promises she will not go alone: they will find Lyra and mend the ward together. They rest for the hard climb.', keywords: ['mountain', 'Lyra trapped', 'promise', 'ward failing'], short_comment: 'The goal is now to rescue Lyra on the mountain.' },
    { title: 'The Ford', content: 'In grey morning, with a storm over the peak, they set out for the pass, which begins at the river ford. The snowmelt has made the ford deeper than usual, and they begin crossing hand in hand where the stones show.', keywords: ['storm', 'pass', 'river ford', 'snowmelt'], short_comment: 'They head for the mountain pass before the storm.' },
];
const ARC = { title: 'The Failing Ward', content: 'Seraphina, guardian of the Eldergrove, heals the traveller Rowan after wolves with burning eyes attack him, and he joins her as a lantern-bearer to mend the forest\'s failing ward. She gives him a moonstone that glows against darkness and reveals the ward was raised by her missing sister, Lyra. At the old shrine they find the ward stone cracked from within; shadow-hounds attack, the moonstone drives most back, and Seraphina is wounded in the shoulder.\n\nStill unresolved: the ward will hold only a short time, and Lyra has not been found.', keywords: ['Eldergrove', 'ward', 'moonstone', 'Lyra', 'shadow-hounds', 'shrine'], short_comment: 'The quest to save the ward begins, at a cost.' };

let chapterN = 0;
const upstream = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = JSON.parse(raw || '{}');
    const user = String(body.messages?.at(-1)?.content || '');
    const pick = /CHAPTER SUMMARIES TO CONSOLIDATE/.test(user) ? ARC : CHAPTERS[chapterN++ % CHAPTERS.length];
    const content = JSON.stringify({ ...pick, opener: 'x' });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], model: 'demo-model' }));
});
await new Promise(r => upstream.listen(0, '127.0.0.1', r));

const sigma = await startSigma({ prefix: 'sigma-book-media', extensions: [root] });
const { attachFeed } = await import(pathToFileURL(path.join(SIGMA, 'server/lib/feed.js')).href);
const { config } = await import(pathToFileURL(path.join(SIGMA, 'server/config.js')).href);
if (!config.dataDir.includes('sigma-book-media')) throw new Error(`not a throwaway home: ${config.dataDir}`);
attachFeed(sigma.server);
const me = sigma.session;
const report = { shots: [] };
try {
    await me.enable('sigma-book', true);
    const prof = (await me.api('/llm/profiles', 'POST', { name: 'Demo model', kind: 'openai', baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, apiKey: 'k', model: 'demo-model' })).body;
    const set = (v) => me.api('/settings', 'PATCH', Object.fromEntries(Object.entries(v).map(([k, x]) => [`ext:sigma-book:${k}`, x])));
    await set({ auto: false, lag: 6, window: 6, arcAfter: 3, arcLag: 1, profileId: prof.id });
    const { id: charId } = await me.importCard({ name: 'Seraphina', description: 'Guardian of the Eldergrove, a gentle forest mage.', first_mes: LINES[0][1] });
    const chat = (await me.api(`/characters/${charId}/chats`, 'POST', { name: 'The Failing Ward' })).body.id;
    const messages = LINES.map(([who, mes], i) => ({ name: who === 'S' ? 'Seraphina' : 'Rowan', is_user: who === 'R', is_system: false, mes, send_date: 1765000000000 + i * 60000 }));
    await me.api(`/chats/${chat}/messages`, 'PUT', { messages });
    const books = me.ext('sigma-book');
    const run = (await books(`/chats/${chat}/run`, 'POST', { action: 'all' }));
    if (run.status !== 200) throw new Error(`run: ${run.status} ${JSON.stringify(run.body)}`);
    for (let i = 0; i < 150; i++) {
        await new Promise(r => setTimeout(r, 200));
        const s = (await books(`/chats/${chat}`)).body;
        if (i > 3 && !s.working) { report.entries = s.entries.map(e => `${e.tier}:${e.number}${e.active ? '' : 'x'} ${e.title}`); break; }
    }

    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/data/data/com.termux/files/usr/bin/chromium-browser', headless: true, args: ['--no-sandbox', '--disable-gpu', '--headless=new'] });
    for (const [label, width, height, mobile, scale] of [['desktop', 1600, 1000, false, 2], ['mobile', 390, 844, true, 3]]) {
        const ctxp = await browser.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: scale });
        const page = await ctxp.newPage();
        const errs = [];
        page.on('pageerror', e => errs.push(`pageerror ${e.message}`));
        page.on('response', r => { if (r.status() >= 400) errs.push(`${r.status()} ${r.url().replace(/\?.*/, '')}`); });
        await page.goto(sigma.base);
        await page.waitForFunction(() => window.switchView && window.chatsModule, null, { timeout: 60000 });
        const shot = async (name) => { const file = path.join(OUT, `${label}-${name}.png`); await page.screenshot({ path: file }); report.shots.push(file); };
        await page.evaluate((id) => { void window.chatsModule.openChatById(id); }, chat);
        await page.waitForSelector('#chatConvInput', { timeout: 30000 });
        await page.waitForTimeout(800);
        if (mobile) {
            await page.click('#chatConvOptions');
            await page.waitForTimeout(500);
            await page.click('[data-opt="win:extBtn-sigma-book-shelf"]');
        } else {
            await page.click('#extBtn-sigma-book-shelf');
        }
        const win = '#extWin-sigma-book-shelf';
        await page.waitForFunction((w) => !!document.querySelector(`${w} .sbk-covers`)?.textContent, win, { timeout: 20000 });
        await page.waitForTimeout(600);
        await shot('shelf');
        await page.click(`${win} .sbk-entry > summary`);
        await page.waitForTimeout(400);
        await shot('entry');
        await page.click(`${win} [data-sbk="preview"]`).catch(() => {});
        await page.waitForSelector('.sbk-preview .sbk-prompt', { timeout: 15000 }).then(async () => { await page.waitForTimeout(400); await shot('preview'); }).catch(e => { report[`${label}PreviewSkipped`] = String(e.message).slice(0, 120); });
        await page.keyboard.press('Escape');
        if (!mobile) {
            await page.evaluate(() => window.openSettingsToSection?.('extensions'));
            await page.waitForTimeout(800);
            await page.click('[data-ext-more="sigma-book"]').catch(() => {});
            await page.waitForSelector('[data-ext-section="sigma-book"]', { timeout: 10000 }).catch(() => {});
            await page.evaluate(() => document.querySelector('[data-ext-section="sigma-book"]')?.scrollIntoView({ block: 'start' }));
            await page.waitForTimeout(600);
            await shot('settings');
        }
        report[`${label}Errors`] = errs;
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
