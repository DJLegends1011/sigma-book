// SPDX-License-Identifier: AGPL-3.0-only
// Sigma Book in a real Sigma server (tools/extension-kit), a loopback model answering the filing calls.
//     node --test test/kit.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const kitPath = [
    process.env.SIGMA_DIR && path.resolve(process.env.SIGMA_DIR, 'tools/extension-kit/index.mjs'),
    path.resolve(here, '../../../../ProjectSigma-main/tools/extension-kit/index.mjs'),
    path.resolve(here, '../../../../../ProjectSigma-main/tools/extension-kit/index.mjs'),
].filter(Boolean).find(p => fs.existsSync(p));
const { startSigma, lintExtension } = await import(pathToFileURL(kitPath).href);

// ---- the loopback model: one fixed JSON per call, recorded; a gate can hold an answer back
const calls = [];
const mock = { answer: null, hold: null, junk: 0 };
const upstream = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (!req.url.includes('/chat/completions')) { res.writeHead(404).end('{}'); return; }
    const body = JSON.parse(raw);
    const n = calls.push({ body, system: body.messages[0].content, user: body.messages.at(-1).content });
    if (mock.hold) await mock.hold;
    let content;
    if (mock.junk > 0) { mock.junk--; content = 'I could not do that, sorry.'; }
    else if (mock.answer) content = mock.answer(n);
    else content = JSON.stringify({ title: `Part ${n}`, opener: 'ignored', content: `The account number ${n}.`, keywords: ['lantern', 'bridge'], short_comment: 'Such a lovely scene.' });
    if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
        res.end('data: [DONE]\n\n');
        return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], model: 'loopback-1', usage: { prompt_tokens: 1, completion_tokens: 1 } }));
});
await new Promise(r => upstream.listen(0, '127.0.0.1', r));

// startSigma runs lintExtension first; this is the same check, asserted
test('lint finds nothing', () => assert.deepEqual(lintExtension(root), []));

const sigma = await startSigma({ prefix: 'sigma-book-test', extensions: [root] });
after(async () => {
    upstream.closeAllConnections?.();
    upstream.close();
    await new Promise(r => setTimeout(r, 900));
    sigma.close();
});
const me = sigma.session;
const books = me.ext('sigma-book');
await me.enable('sigma-book', true);
const prof = await me.api('/llm/profiles', 'POST', { name: 'loopback', kind: 'openai', baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, apiKey: 'k', model: 'loop' });
assert.ok(prof.status < 300, JSON.stringify(prof.body));

const set = async (values) => {
    const patch = {};
    for (const [k, v] of Object.entries(values)) patch[`ext:sigma-book:${k}`] = v;
    assert.equal((await me.api('/settings', 'PATCH', patch)).status, 200);
};
const DEFAULTS = { auto: true, lag: 40, window: 20, chapterTarget: 15, previous: 7, arcAfter: 6, arcLag: 7, arcTarget: 20, volumes: false, volumeAfter: 6, volumeLag: 2, volumeTarget: 25, placement: 'pre_history', role: 'assistant', voice: 'none', retries: 2, chapterStyle: 'summary' };

let made = 0;
async function newChat(count, { name = 'Wren' } = {}) {
    const { id } = await me.importCard({ name, description: 'A quiet librarian.', first_mes: 'Hello.' });
    const c = await me.api(`/characters/${id}/chats`, 'POST', { name: `Chat ${++made}` });
    assert.ok(c.body?.id, JSON.stringify(c.body));
    const messages = Array.from({ length: count }, (_, i) => ({
        name: i % 2 ? name : 'User', is_user: i % 2 === 0, is_system: false, mes: `Line ${i} of the story.`, send_date: 1700000000000 + i * 1000,
    }));
    if (count) assert.equal((await me.api(`/chats/${c.body.id}/messages`, 'PUT', { messages })).status, 200);
    return c.body.id;
}
const state = async (chatId) => (await books(`/chats/${chatId}`)).body;
const waitIdle = async (chatId, ms = 15000) => {
    const end = Date.now() + ms;
    for (;;) {
        const s = await state(chatId);
        if (!s.working && !s.failed) return s;
        if (!s.working && s.failed) return s;
        if (Date.now() > end) throw new Error(`still working: ${JSON.stringify(s.job)}`);
        await new Promise(r => setTimeout(r, 60));
    }
};
// the job queued by the last message lands a beat after the write
const settle = async (chatId) => { await new Promise(r => setTimeout(r, 400)); return waitIdle(chatId); };
const promptOf = async (chatId) => (await me.api(`/chats/${chatId}/prompt`)).body.messages;
const msgs = async (chatId) => (await me.api(`/chats/${chatId}`)).body.messages;
const append = async (chatId, mes) => assert.equal((await me.api(`/chats/${chatId}/messages`, 'POST', { mes })).status, 200);

test('the extension loads, and its routes answer for a chat', async () => {
    await set(DEFAULTS);
    const chatId = await newChat(5);
    const s = await state(chatId);
    assert.equal(s.chatId, chatId);
    assert.deepEqual(s.entries, []);
    assert.equal(s.counts.messages, 5);
    assert.equal(s.counts.window, 20);
    assert.equal(s.paused, false);
    assert.equal((await books('/chats/nope')).status, 404);
});

test('a chat of 70 messages: one chapter is filed, tagged and hidden, and sits before the history', async () => {
    const chatId = await newChat(69);
    calls.length = 0;
    await append(chatId, 'The seventieth line.');
    const s = await settle(chatId);
    assert.equal(s.failed, null);
    assert.equal(s.entries.length, 1, JSON.stringify(s.entries));
    const e = s.entries[0];
    assert.equal(e.tier, 1);
    assert.equal(e.number, 1);
    assert.equal(e.turns, 20);
    assert.equal(e.title, 'Part 1');
    assert.equal(e.active, true);
    assert.equal(e.comment, 'Such a lovely scene.');
    assert.deepEqual(e.keywords, ['lantern', 'bridge']);
    assert.equal(e.content, `1st Summary Chapter Containing 20 Prior Turns\n\nThe account number 1.`);
    assert.equal(e.model, 'loopback-1');
    assert.equal(e.firstSeq, 0);
    assert.equal(e.lastSeq, 19);
    assert.equal(s.counts.covered, 20);
    assert.equal(s.counts.candidates, 10);
    assert.equal(s.counts.chapterDue, false);
    assert.ok(s.placedTokens > 0);

    // the model was asked once, with the scene fenced, the header named and no voice
    assert.equal(calls.length, 1);
    assert.match(calls[0].system, /^You are a talented summarist/);
    assert.match(calls[0].system, /"opener": "1st Summary Chapter Containing 20 Prior Turns"/);
    assert.match(calls[0].user, /<<SCENE TO SUMMARIZE \(target ~\d+ tokens\)>>/);
    assert.match(calls[0].user, /<<User #1>>\nLine 0 of the story\./);
    assert.match(calls[0].user, /<<Wren #20>>\nLine 19 of the story\./);
    assert.ok(!calls[0].user.includes('Line 20 of'), 'the sources stop at the window');
    assert.equal(calls[0].body.temperature, 0.4);

    // the messages are tagged and hidden; the rest are not
    const all = await msgs(chatId);
    for (let i = 0; i < 20; i++) {
        assert.equal(all[i].raw.extra?.hidden, true, `message ${i} hidden`);
        assert.equal(all[i].raw.extra?.['sigma-book']?.e, e.id);
    }
    assert.equal(all[20].raw.extra?.hidden, undefined);
    assert.equal(all[20].raw.extra?.['sigma-book'], undefined);

    // the prompt: the entry as an assistant turn, right before the first message that is still read
    const prompt = await promptOf(chatId);
    const at = prompt.findIndex(m => m.content.includes('1st Summary Chapter Containing 20 Prior Turns'));
    assert.ok(at > 0, JSON.stringify(prompt.map(m => m.content.slice(0, 30))));
    assert.equal(prompt[at].role, 'assistant');
    assert.match(prompt[at + 1].content, /Line 20 of the story\./);
    assert.ok(!prompt.some(m => m.content.includes('Line 5 of the story.')), 'a filed message is out of the prompt');
});

test('a placement of none leaves the prompt alone; the macro still answers', async () => {
    const chatId = await newChat(69);
    await append(chatId, 'The seventieth line.');
    await settle(chatId);
    await set({ placement: 'none' });
    try {
        const prompt = await promptOf(chatId);
        assert.ok(!prompt.some(m => m.content.includes('Summary Chapter Containing')));
    } finally { await set({ placement: 'pre_history' }); }
    await set({ role: 'system' });
    try {
        const prompt = await promptOf(chatId);
        assert.equal(prompt.find(m => m.content.includes('Summary Chapter Containing')).role, 'system');
    } finally { await set({ role: 'assistant' }); }
});

test('deleting a chapter lets its messages go; the same window is due again and files on request', async () => {
    const chatId = await newChat(69);
    await append(chatId, 'The seventieth line.');
    const first = (await settle(chatId)).entries[0];
    const del = await books(`/chats/${chatId}/entries/${first.id}`, 'DELETE');
    assert.equal(del.status, 200);
    const s = await state(chatId);
    assert.equal(s.entries.length, 0);
    assert.equal(s.counts.covered, 0);
    assert.equal(s.counts.candidates, 30);
    const all = await msgs(chatId);
    assert.ok(all.slice(0, 20).every(m => m.raw.extra?.hidden === undefined && m.raw.extra?.['sigma-book'] === undefined));
    assert.equal((await books(`/chats/${chatId}/entries/${first.id}`, 'DELETE')).status, 404);
    // a manual file takes the window again and numbers it 1st
    const run = await books(`/chats/${chatId}/run`, 'POST', { action: 'chapter' });
    assert.equal(run.status, 200, JSON.stringify(run.body));
    const after = await settle(chatId);
    assert.equal(after.entries.length, 1);
    assert.equal(after.entries[0].number, 1);
});

test('arcs bind the oldest chapters; volumes press arcs; the prompt holds volumes, arcs, chapters', async () => {
    await set({ lag: 4, window: 3, arcAfter: 2, arcLag: 1, volumes: true, volumeAfter: 2, volumeLag: 0, previous: 2 });
    try {
        // 30 messages: lag 4 → 26 eligible → 8 chapters of 3 (24 messages), 2 left over
        const chatId = await newChat(29);
        calls.length = 0;
        await append(chatId, 'The thirtieth line.');
        // an automatic job files at most five; File all finishes what is due
        assert.equal((await settle(chatId)).entries.length, 5);
        assert.equal((await books(`/chats/${chatId}/run`, 'POST', { action: 'all' })).status, 200);
        const s = await settle(chatId);
        assert.equal(s.failed, null, JSON.stringify(s.failed));
        const tier = (t, active) => s.entries.filter(e => e.tier === t && (active === undefined || e.active === active));
        assert.equal(tier(1).length, 8);
        // arcs bind 2 chapters at a time while more than arcLag (1) remain bindable: 4 arcs from chapters 1..8 leaves... 
        assert.ok(tier(2).length >= 1, 'an arc was bound');
        const arc = tier(2)[0];
        assert.match(arc.content, /^1st Summary ARC Containing 2 Prior Chapters and 6 Prior Turns\n\n/);
        assert.deepEqual(arc.sources.length, 2);
        assert.equal(arc.turns, 6);
        const sources = tier(1).filter(e => arc.sources.includes(e.id));
        assert.equal(sources.length, 2);
        assert.ok(sources.every(e => !e.active && e.supersededBy === arc.id));
        // chapters were asked with the earlier summaries as context (previous = 2)
        const second = calls.find(c => /<<PREVIOUS MEMORIES/.test(c.user));
        assert.ok(second, 'a later chapter saw previous memories');
        assert.ok(calls.some(c => /<<CHAPTER SUMMARIES TO CONSOLIDATE/.test(c.user)));
        assert.ok(calls.some(c => /<<ARC SUMMARIES TO CONSOLIDATE/.test(c.user)), 'volumes were pressed');
        assert.ok(tier(3).length >= 1);
        // placed: volumes, then arcs, then chapters, each by number
        const prompt = await promptOf(chatId);
        const placed = prompt.find(m => m.content.includes('Summary VOLUME'));
        assert.ok(placed, 'the volume is in the prompt');
        const text = placed.content;
        const order = [...text.matchAll(/(\d+)(?:st|nd|rd|th) Summary (Chapter|ARC|VOLUME)/g)].map(m => m[2]);
        const rank = { VOLUME: 0, ARC: 1, Chapter: 2 };
        assert.deepEqual(order, [...order].sort((a, b) => rank[a] - rank[b]));
        assert.ok(!/Summary Chapter/.test(text) || tier(1, true).length > 0);
    } finally { await set(DEFAULTS); }
});

test('a branch before the covered range has no books; one after it keeps them', async () => {
    const chatId = await newChat(69);
    await append(chatId, 'The seventieth line.');
    const s = await settle(chatId);
    const chapter = s.entries[0];
    const all = await msgs(chatId);
    // branch inside the filed range (message 9): the chapter was cut, so it is dropped and its messages let go
    const early = (await me.api(`/chats/${chatId}/branch`, 'POST', { seq: 9, messageId: all[9].id })).body;
    assert.ok(early?.id, JSON.stringify(early));
    await new Promise(r => setTimeout(r, 400));
    const e = await state(early.id);
    assert.deepEqual(e.entries, []);
    const early9 = await msgs(early.id);
    assert.ok(early9.every(m => m.raw.extra?.hidden === undefined && m.raw.extra?.['sigma-book'] === undefined), 'its messages are visible again');
    // branch after the range (message 45): the chapter comes along, with the same id, and nothing is filed again
    calls.length = 0;
    const late = (await me.api(`/chats/${chatId}/branch`, 'POST', { seq: 45, messageId: all[45].id })).body;
    await new Promise(r => setTimeout(r, 400));
    const l = await state(late.id);
    assert.equal(l.entries.length, 1);
    assert.equal(l.entries[0].id, chapter.id);
    assert.equal(l.entries[0].sourcesChanged, false, 'the same texts under new ids are the same sources');
    assert.equal(l.counts.covered, 20);
    const lateMsgs = await msgs(late.id);
    assert.equal(lateMsgs[3].raw.extra?.hidden, true);
    assert.equal(lateMsgs[3].raw.extra?.['sigma-book']?.e, chapter.id);
    const prompt = await promptOf(late.id);
    assert.ok(prompt.some(m => m.content.includes('1st Summary Chapter Containing 20 Prior Turns')));
    // the parent is untouched
    assert.equal((await state(chatId)).entries.length, 1);
});

test('a message edited while Sigma Book is writing: nothing is filed, and the failure is kept', async () => {
    const chatId = await newChat(69);
    let release;
    mock.hold = new Promise(r => { release = r; });
    calls.length = 0;
    await append(chatId, 'The seventieth line.');
    const end = Date.now() + 5000;
    while (!calls.length && Date.now() < end) await new Promise(r => setTimeout(r, 30));
    assert.equal(calls.length, 1, 'the model was asked');
    assert.equal((await state(chatId)).working, 'running');
    const patched = await me.api(`/chats/${chatId}/messages/3`, 'PATCH', { mes: 'Line 3, rewritten while it wrote.' });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    mock.hold = null;
    release();
    const s = await settle(chatId);
    assert.deepEqual(s.entries, []);
    assert.match(s.failed?.message || '', /the chat changed while Sigma Book was writing; nothing was filed/);
    const all = await msgs(chatId);
    assert.ok(all.slice(0, 20).every(m => m.raw.extra?.hidden === undefined), 'nothing was hidden');
    // a retry (manual) files the chapter and clears the failure
    assert.equal((await books(`/chats/${chatId}/run`, 'POST', { action: 'all' })).status, 200);
    const done = await settle(chatId);
    assert.equal(done.failed, null);
    assert.equal(done.entries.length, 1);
});

test('an answer that is not JSON is asked again, then fails naming the answer', async () => {
    const chatId = await newChat(69);
    await set({ auto: false });
    try {
        await append(chatId, 'The seventieth line.');
        await new Promise(r => setTimeout(r, 300));
        assert.deepEqual((await state(chatId)).entries, [], 'auto is off');
        // one bad answer, then a good one: retries 2 absorbs it
        mock.junk = 1;
        calls.length = 0;
        assert.equal((await books(`/chats/${chatId}/run`, 'POST', { action: 'chapter' })).status, 200);
        const s = await settle(chatId);
        assert.equal(s.entries.length, 1);
        assert.equal(calls.length, 2);
    } finally { mock.junk = 0; await set({ auto: true }); }
    const chatTwo = await newChat(69);
    await set({ retries: 1, auto: false });
    try {
        await append(chatTwo, 'The seventieth line.');
        mock.junk = 10;
        calls.length = 0;
        assert.equal((await books(`/chats/${chatTwo}/run`, 'POST', { action: 'chapter' })).status, 200);
        const s = await settle(chatTwo);
        assert.equal(calls.length, 2, 'one try and one retry');
        assert.match(s.failed.message, /not the JSON asked for/);
        assert.match(s.failed.message, /I could not do that, sorry\./);
        assert.deepEqual(s.entries, []);
    } finally { mock.junk = 0; await set({ retries: 2, auto: true }); }
    // a failed chat is left alone by automation for a while: a new message asks the model nothing
    calls.length = 0;
    await append(chatTwo, 'The seventy-first line.');
    await new Promise(r => setTimeout(r, 500));
    assert.equal(calls.length, 0, 'no automatic retry right after a failure');
    assert.equal((await state(chatTwo)).working, null);
    // the manual verbs still work at once, and success clears the failure
    assert.equal((await books(`/chats/${chatTwo}/run`, 'POST', { action: 'chapter' })).status, 200);
    const after = await settle(chatTwo);
    assert.equal(after.failed, null);
    assert.equal(after.entries.length, 1);
});

test('the prompt preview answers the exact messages, or says why nothing would be filed', async () => {
    const chatId = await newChat(30);
    const none = await books(`/chats/${chatId}/dry-run?kind=chapter`);
    assert.equal(none.status, 409);
    assert.match(none.body.error, /never filed/);
    assert.equal((await books(`/chats/${chatId}/dry-run?kind=nonsense`)).status, 400);
    assert.equal((await books(`/chats/${chatId}/dry-run?kind=arc`)).status, 409);
    const big = await newChat(52);
    calls.length = 0;
    await new Promise(r => setTimeout(r, 300));
    await waitIdle(big);
    const dry = await books(`/chats/${big}/dry-run?kind=chapter`);
    assert.equal(dry.status, 200, JSON.stringify(dry.body));
    assert.equal(dry.body.messages.length, 2);
    assert.match(dry.body.messages[1].content, /<<SCENE TO SUMMARIZE/);
    assert.equal(calls.length, 0, 'a preview calls no model');
    assert.equal((await books(`/chats/${big}/run`, 'POST', { action: 'volume' })).status, 409);
});

test('regenerate keeps the id and the number; edit and delete rules', async () => {
    const chatId = await newChat(69);
    await append(chatId, 'The seventieth line.');
    const first = (await settle(chatId)).entries[0];
    mock.answer = () => JSON.stringify({ title: 'Redone', content: 'A fresh account.', keywords: ['k'], short_comment: 'Again.' });
    try {
        assert.equal((await books(`/chats/${chatId}/entries/${first.id}/regenerate`, 'POST')).status, 200);
        const s = await settle(chatId);
        const e = s.entries[0];
        assert.equal(e.id, first.id);
        assert.equal(e.number, 1);
        assert.equal(e.title, 'Redone');
        assert.equal(e.content, '1st Summary Chapter Containing 20 Prior Turns\n\nA fresh account.');
        assert.equal((await books(`/chats/${chatId}/entries/nope/regenerate`, 'POST')).status, 404);
    } finally { mock.answer = null; }
    // edit: as given
    assert.equal((await books(`/chats/${chatId}/entries/${first.id}`, 'PUT', { title: 'Mine', content: 'My own words.' })).status, 200);
    const edited = (await state(chatId)).entries[0];
    assert.equal(edited.title, 'Mine');
    assert.equal(edited.content, 'My own words.');
    assert.equal((await books(`/chats/${chatId}/entries/${first.id}`, 'PUT', { content: 'x'.repeat(20001) })).status, 400);
    assert.equal((await books(`/chats/${chatId}/entries/${first.id}`, 'PUT', {})).status, 400);
    assert.equal((await books(`/chats/${chatId}/entries/${first.id}`, 'PUT', { content: '  ' })).status, 400);
    assert.equal((await books(`/chats/${chatId}/entries/nope`, 'PUT', { title: 'x' })).status, 404);
    const prompt = await promptOf(chatId);
    assert.ok(prompt.some(m => m.content.includes('My own words.')));
});

test('resync hides a message the user unhid and lets go of one whose chapter is gone; wipe clears everything', async () => {
    const chatId = await newChat(69);
    await append(chatId, 'The seventieth line.');
    const s = await settle(chatId);
    const all = await msgs(chatId);
    // the user unhides message 2
    assert.equal((await me.api(`/chats/${chatId}/messages`, 'PATCH', { ids: [all[2].id], hidden: false })).status, 200);
    let now = await state(chatId);
    assert.equal(now.strays, 1);
    const resynced = (await books(`/chats/${chatId}/resync`, 'POST')).body;
    assert.deepEqual(resynced, { unhidden: 0, hidden: 1 });
    assert.equal((await msgs(chatId))[2].raw.extra?.hidden, true);
    assert.equal((await state(chatId)).strays, 0);
    // wipe
    const wiped = await books(`/chats/${chatId}/wipe`, 'POST');
    assert.equal(wiped.status, 200);
    assert.equal(wiped.body.released, 20);
    now = await state(chatId);
    assert.deepEqual(now.entries, []);
    assert.ok((await msgs(chatId)).every(m => m.raw.extra?.hidden === undefined && m.raw.extra?.['sigma-book'] === undefined));
    assert.ok(s.entries.length === 1);
});

test('pausing a chat stops the automatic filing; a bad body is a 400', async () => {
    const chatId = await newChat(69);
    assert.equal((await books(`/chats/${chatId}`, 'PUT', { paused: true })).status, 200);
    assert.equal((await state(chatId)).paused, true);
    await append(chatId, 'The seventieth line.');
    await new Promise(r => setTimeout(r, 500));
    assert.deepEqual((await state(chatId)).entries, []);
    assert.equal((await books(`/chats/${chatId}`, 'PUT', { paused: 'yes' })).status, 400);
    assert.equal((await books(`/chats/${chatId}/run`, 'POST', { action: 'dance' })).status, 400);
    assert.equal((await books(`/chats/${chatId}/run`, 'POST', {})).status, 400);
    // File all is a manual verb: it works while paused
    assert.equal((await books(`/chats/${chatId}/run`, 'POST', { action: 'all' })).status, 200);
    assert.equal((await settle(chatId)).entries.length, 1);
});

test('rebuild wipes and files again', async () => {
    const chatId = await newChat(69);
    await append(chatId, 'The seventieth line.');
    const first = (await settle(chatId)).entries[0];
    calls.length = 0;
    assert.equal((await books(`/chats/${chatId}/run`, 'POST', { action: 'rebuild' })).status, 200);
    const s = await settle(chatId);
    assert.equal(s.entries.length, 1);
    assert.notEqual(s.entries[0].id, first.id);
    assert.equal(s.entries[0].number, 1);
    assert.equal(calls.length, 1);
});

test('a filed message edited afterwards marks its chapter as written from changed sources', async () => {
    const chatId = await newChat(69);
    await append(chatId, 'The seventieth line.');
    const s = await settle(chatId);
    assert.equal(s.entries[0].sourcesChanged, false);
    assert.equal((await me.api(`/chats/${chatId}/messages/4`, 'PATCH', { mes: 'Line 4, changed later.' })).status, 200);
    const now = await state(chatId);
    assert.equal(now.entries[0].sourcesChanged, true);
    // the entry stays placed: a change is shown, never silently re-filed
    assert.equal(now.entries.length, 1);
    assert.equal(now.entries[0].active, true);
});

// the page half, run in node against the real host: the window and the settings draw
test('the page half loads; the window draws the filed books and the settings section draws', async () => {
    const chatId = await newChat(69);
    await append(chatId, 'The seventieth line.');
    await settle(chatId);
    const errors = [];
    const was = console.error;
    console.error = (...a) => { errors.push(a.join(' ')); };
    const page = await me.page();
    try {
        await page.boot();
        assert.equal(page.host.getExtensionStatus('sigma-book').state, 'loaded');
        const win = page.host.getChatWindows().find(w => w.id === 'shelf');
        assert.ok(win, 'the window is registered');
        assert.equal(win.label, 'Sigma Book');
        const el = page.document.createElement('div');
        win.render(el, { chatId, character: null, close() {} });
        await win.onOpen({ chatId, character: null, close() {} });
        const end = Date.now() + 8000;
        while (!/messages filed/.test(el.innerHTML) && Date.now() < end) await new Promise(r => setTimeout(r, 50));
        const html = el.innerHTML;
        assert.match(html, /20 of 70 messages filed/);
        assert.match(html, /Chapter 1 · Part \d+ · #1–#20 · 20 turns/);
        assert.match(html, /Window 10 \/ 20/);
        assert.match(html, /File automatically in this chat/);
        const sec = page.document.createElement('div');
        page.host.renderSettingsSection('sigma-book', sec);
        assert.match(sec.innerHTML, /Messages per chapter/);
        assert.match(sec.innerHTML, /Chapter prompt/);
        win.onClose?.({ chatId });
    } finally {
        console.error = was;
        await page.close();
    }
    assert.deepEqual(errors.filter(l => l.includes('sigma-book')), []);
});

test('an old long chat is filed a few entries per message, never whole unasked; a pause stops a running job', async () => {
    await set({ lag: 2, window: 2 });
    try {
        const chatId = await newChat(31);
        calls.length = 0;
        await append(chatId, 'A new line wakes it.');
        let s = await settle(chatId);
        assert.equal(s.failed, null);
        assert.equal(s.entries.length, 5, 'one automatic job files five chapters');
        assert.ok(s.counts.chapterDue, 'more is due; the next message carries on');
        // File all is the user's own verb: it files everything that is due
        assert.equal((await books(`/chats/${chatId}/run`, 'POST', { action: 'all' })).status, 200);
        s = await settle(chatId);
        assert.equal(s.counts.chapterDue, false);
        // a pause while an automatic job waits on the model stops it after that step
        const other = await newChat(31);
        let release;
        mock.hold = new Promise(r => { release = r; });
        calls.length = 0;
        await append(other, 'A new line wakes it.');
        const end = Date.now() + 5000;
        while (!calls.length && Date.now() < end) await new Promise(r => setTimeout(r, 30));
        assert.equal(calls.length, 1);
        assert.equal((await books(`/chats/${other}`, 'PUT', { paused: true })).status, 200);
        mock.hold = null;
        release();
        s = await settle(other);
        assert.equal(s.entries.length, 1, 'the step under way lands; no further step starts');
    } finally { mock.hold = null; await set({ lag: 40, window: 20 }); }
});

// ---- the voice: the character the reader picked as the Chat Assistant's Personality (core's account setting)
const setPersonality = async (id) => assert.equal((await me.api('/settings', 'PATCH', { assistantPersonalityId: id })).status, 200);
const voiceCard = { name: 'Captain Vale', description: 'A gruff sea captain who calls everyone lad.', personality: '', mes_example: '{{char}}: Aye, {{user}}, steady now.', first_mes: 'Ahoy.' };

test('voice: none leaves the character text out even when a Personality is picked', async () => {
    try {
        await set({ ...DEFAULTS, auto: false, voice: 'none' });
        const voice = await me.importCard(voiceCard);
        await setPersonality(voice.id);
        const chatId = await newChat(52);
        const dry = await books(`/chats/${chatId}/dry-run?kind=chapter`);
        assert.equal(dry.status, 200, JSON.stringify(dry.body));
        const system = dry.body.messages[0].content;
        assert.ok(!system.includes('gruff sea captain') && !system.includes('Captain Vale'), system);
        assert.match(system, /^You are a talented summarist/);
    } finally { await setPersonality(''); await set(DEFAULTS); }
});

test('voice: assistant puts the picked character fenced in the system message, in the preview and in the real call', async () => {
    try {
        await set({ ...DEFAULTS, auto: false, voice: 'assistant' });
        const voice = await me.importCard(voiceCard);
        await setPersonality(voice.id);
        const chatId = await newChat(52);
        const dry = await books(`/chats/${chatId}/dry-run?kind=chapter`);
        assert.equal(dry.status, 200, JSON.stringify(dry.body));
        const system = dry.body.messages[0].content;
        assert.ok(system.startsWith('Narrate this summary as "Captain Vale" would tell it'), system.slice(0, 200));
        assert.match(system, /~~~\n\[Description\]\nA gruff sea captain who calls everyone lad\./);
        assert.match(system, /\[Example dialogue\]\nCaptain Vale: Aye, User, steady now\./, 'only {{char}} and {{user}} are filled');
        assert.ok(!system.includes('Personality:'), 'an empty field is dropped');
        assert.ok(system.indexOf('Captain Vale') < system.indexOf('talented summarist'));
        calls.length = 0;
        assert.equal((await books(`/chats/${chatId}/run`, 'POST', { action: 'chapter' })).status, 200);
        const filed = await settle(chatId);
        assert.equal(filed.failed, null);
        assert.equal(calls.length, 1);
        assert.match(calls[0].system, /~~~\n\[Description\]\nA gruff sea captain/);
        assert.ok(!calls[0].user.includes('gruff sea captain'), 'the card text is in the system message only');
        assert.equal(filed.entries[0].comment, 'Such a lovely scene.');
    } finally { await setPersonality(''); await set(DEFAULTS); }
});

test('voice: assistant adds none when the Personality is the chat\'s own character', async () => {
    try {
        await set({ ...DEFAULTS, auto: false, voice: 'assistant' });
        const { id } = await me.importCard({ name: 'Own', description: 'Own character description.', first_mes: 'Hi.' });
        const c = await me.api(`/characters/${id}/chats`, 'POST', { name: 'Own chat' });
        const messages = Array.from({ length: 52 }, (_, i) => ({ name: i % 2 ? 'Own' : 'User', is_user: i % 2 === 0, is_system: false, mes: `Line ${i}.`, send_date: 1700000000000 + i * 1000 }));
        assert.equal((await me.api(`/chats/${c.body.id}/messages`, 'PUT', { messages })).status, 200);
        await setPersonality(id);
        const dry = await books(`/chats/${c.body.id}/dry-run?kind=chapter`);
        assert.equal(dry.status, 200, JSON.stringify(dry.body));
        assert.match(dry.body.messages[0].content, /^You are a talented summarist/);
        assert.ok(!dry.body.messages[0].content.includes('Own character description'));
    } finally { await setPersonality(''); await set(DEFAULTS); }
});

test('voice: assistant adds none when no Personality is chosen, or the one chosen is gone', async () => {
    try {
        await set({ ...DEFAULTS, auto: false, voice: 'assistant' });
        const chatId = await newChat(52);
        await setPersonality('');
        let dry = await books(`/chats/${chatId}/dry-run?kind=chapter`);
        assert.equal(dry.status, 200);
        assert.match(dry.body.messages[0].content, /^You are a talented summarist/);
        await setPersonality('no-such-character');
        dry = await books(`/chats/${chatId}/dry-run?kind=chapter`);
        assert.equal(dry.status, 200);
        assert.match(dry.body.messages[0].content, /^You are a talented summarist/);
    } finally { await setPersonality(''); await set(DEFAULTS); }
});

test('while Sigma Book works, wipe, resync, delete and edit are refused', async () => {
    const chatId = await newChat(69);
    await append(chatId, 'The seventieth line.');
    const first = await settle(chatId);
    assert.equal(first.entries.length, 1);
    const entryId = first.entries[0].id;
    let release;
    mock.hold = new Promise(r => { release = r; });
    calls.length = 0;
    try {
        assert.equal((await books(`/chats/${chatId}/entries/${entryId}/regenerate`, 'POST')).status, 200);
        const end = Date.now() + 5000;
        while (!calls.length && Date.now() < end) await new Promise(r => setTimeout(r, 30));
        for (const [p, m, b] of [['/wipe', 'POST'], ['/resync', 'POST'], [`/entries/${entryId}`, 'DELETE'], [`/entries/${entryId}`, 'PUT', { title: 'Mine' }]]) {
            const r = await books(`/chats/${chatId}${p}`, m, b);
            assert.equal(r.status, 409, `${m} ${p}`);
            assert.match(r.body.error, /Sigma Book is working/);
        }
    } finally { mock.hold = null; release(); }
    const s = await settle(chatId);
    assert.equal(s.entries.length, 1);
    assert.equal(s.failed, null);
});
