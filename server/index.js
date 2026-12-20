// SPDX-License-Identifier: AGPL-3.0-only

// Sigma Book, the server half: it files a chat's old messages into chapters, binds old chapters into
// arcs and presses old arcs into volumes. Each summary is placed in the prompt where the messages it
// covers used to be, and those messages are hidden from the prompt.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    TIERS, KINDS, approxTokens, headerFor, tagOf, isActive, planChat, pickChapter, pickBind, nextNumber, placedOrder,
    placedText, whyNothing, digestSources, branchPlan, buildPrompt, parseSummary, entryContent,
} from '../client/core/books.js';
import { SETTING_LIMITS, TEXT_MAX, settingNumber, settingChoice, settingFlag } from '../client/limits.js';

const ENTRIES = 'x_sigma_book_entries';
const CHATS = 'x_sigma_book_chats';
const CHANGED = 'the chat changed while Sigma Book was writing; nothing was filed';
const STEP_CAP = 5000;
// one automatic job files at most this many entries; the next message carries on, so an old long chat is not filed whole unasked
const AUTO_STEPS = 5;
const FAILURE_CHARS = 600;
// after a failed filing, automation leaves the chat alone this long: a broken connection is not asked again on every message
const AUTO_BACKOFF_MS = 10 * 60 * 1000;

// append-only: an entry that ran is never edited, a change is a new entry
export const migrations = [
    `CREATE TABLE x_sigma_book_entries (
        chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        tier INTEGER NOT NULL,
        number INTEGER NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL,
        keywords TEXT NOT NULL DEFAULT '[]',
        comment TEXT NOT NULL DEFAULT '',
        sources TEXT NOT NULL DEFAULT '[]',
        turns INTEGER NOT NULL,
        first_seq INTEGER,
        last_seq INTEGER,
        digest TEXT NOT NULL DEFAULT '',
        superseded_by TEXT,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        model TEXT NOT NULL DEFAULT '',
        style TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (chat_id, id));
    CREATE INDEX x_sigma_book_entries_by_chat ON x_sigma_book_entries (chat_id, tier, number);
    CREATE TABLE x_sigma_book_chats (
        chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
        paused INTEGER NOT NULL DEFAULT 0,
        failure TEXT,
        failure_at INTEGER);`,
];

const here = path.dirname(fileURLToPath(import.meta.url));
const template = (name) => fs.readFileSync(path.join(here, 'prompts', name), 'utf8').replace(/\r\n/g, '\n').trim();

const safeJson = (text, fallback) => {
    try {
        const v = JSON.parse(text);
        return Array.isArray(v) ? v : fallback;
    } catch { return fallback; }
};

const entryOf = (r) => ({
    id: r.id, tier: r.tier, number: r.number, title: r.title, content: r.content,
    keywords: safeJson(r.keywords, []), comment: r.comment, sources: safeJson(r.sources, []), turns: r.turns,
    firstSeq: r.first_seq, lastSeq: r.last_seq, digest: r.digest, supersededBy: r.superseded_by,
    inputTokens: r.input_tokens, outputTokens: r.output_tokens, model: r.model, style: r.style,
    createdAt: r.created_at, updatedAt: r.updated_at,
});

const httpFail = (res, status, error) => res.status(status).json({ error });

export function register(router, ctx) {
    const defaults = ctx.manifest.settings;
    const T = {
        chapter: {
            summary: template('chapter-summary.txt'), synopsis: template('chapter-synopsis.txt'),
            summarize: template('chapter-summarize.txt'), minimal: template('chapter-minimal.txt'),
        },
        arc: template('arc-default.txt'),
        volume: template('volume-default.txt'),
        directive: template('target-directive.txt'),
    };

    // ---- settings, each held to its range as the settings section holds it
    const readSettings = (db) => {
        const get = (key) => ctx.setting(db, key);
        const num = (key) => settingNumber(key, get(key), defaults[key]);
        const flag = (key) => settingFlag(get(key), defaults[key]);
        const own = (key) => (typeof get(key) === 'string' ? get(key).slice(0, TEXT_MAX) : '');
        return {
            auto: flag('auto'),
            lag: num('lag'), window: num('window'), chapterStyle: settingChoice('chapterStyle', get('chapterStyle'), defaults.chapterStyle),
            chapterTarget: num('chapterTarget'), previous: num('previous'),
            arcAfter: num('arcAfter'), arcLag: num('arcLag'), arcTarget: num('arcTarget'),
            volumes: flag('volumes'), volumeAfter: num('volumeAfter'), volumeLag: num('volumeLag'), volumeTarget: num('volumeTarget'),
            placement: settingChoice('placement', get('placement'), defaults.placement),
            role: settingChoice('role', get('role'), defaults.role),
            voice: settingChoice('voice', get('voice'), defaults.voice), temperature: num('temperature'), jsonMode: flag('jsonMode'), retries: num('retries'),
            prompts: { chapter: own('chapterPrompt'), arc: own('arcPrompt'), volume: own('volumePrompt') },
        };
    };

    // ---- rows
    const entriesOf = (db, chatId) => db.prepare(`SELECT * FROM ${ENTRIES} WHERE chat_id = ? ORDER BY tier, number`).all(chatId).map(entryOf);
    const chatRow = (db, chatId) => db.prepare(`SELECT * FROM ${CHATS} WHERE chat_id = ?`).get(chatId) || null;
    const report = (db, chatId) => ctx.report(db, { entity: 'chat', op: 'updated', ids: [chatId], fields: ['sigma-book.entries'] });
    const shown = (msg) => ctx.messages.shown(msg);
    const digestRows = (rows) => digestSources(rows.map(r => shown(r.msg)), ctx.messages.digest);

    const load = (db, chatId) => {
        const names = ctx.prompt.names(db, chatId);
        if (!names) return null;
        const rows = ctx.stores.chats.listMessageRows(db, chatId);
        const entries = entriesOf(db, chatId);
        const settings = readSettings(db);
        return { names, rows, entries, settings, plan: planChat({ rows, entries, isVisible: ctx.prompt.visible, settings }) };
    };

    // a message's own flags: filed (tagged and hidden) or let go
    const fileMessage = (db, chatId, row, entryId) => ctx.stores.chats.patchChatMessage(db, chatId, row.seq, { extra: { hidden: true, 'sigma-book': { e: entryId } } }, { messageId: row.id });
    const releaseMessage = (db, chatId, row) => ctx.stores.chats.patchChatMessage(db, chatId, row.seq, { extra: { hidden: null, 'sigma-book': null } }, { messageId: row.id });

    // ---- one chat's steps never overlap, whatever job started them
    const chains = new Map();
    const serial = (user, chatId, fn) => {
        const key = `${user}\u0000${chatId}`;
        const run = (chains.get(key) || Promise.resolve()).then(fn);
        const tail = run.catch(() => {});
        chains.set(key, tail);
        void tail.then(() => { if (chains.get(key) === tail) chains.delete(key); });
        return run;
    };

    // ---- failures
    const setFailure = (db, chatId, message) => db.transaction(() => {
        if (!ctx.stores.chats.chatExists(db, chatId)) return;
        db.prepare(`INSERT INTO ${CHATS} (chat_id, paused, failure, failure_at) VALUES (?, 0, ?, ?)
            ON CONFLICT(chat_id) DO UPDATE SET failure = excluded.failure, failure_at = excluded.failure_at`)
            .run(chatId, String(message).slice(0, FAILURE_CHARS), Date.now());
        report(db, chatId);
    })();
    const clearFailure = (db, chatId) => db.prepare(`UPDATE ${CHATS} SET failure = NULL, failure_at = NULL WHERE chat_id = ?`).run(chatId);

    // STOPGAP: the Chat Assistant's Personality is an account setting of core's, `assistantPersonalityId`
    // (server/routes/assistant.js). It is undocumented for extensions as of Sigma 1.7.0; a missing or renamed
    // key reads '' and just means no voice. A door for it would replace this.
    const assistantPersonalityId = (db) => {
        const v = ctx.settingValue(db, 'assistantPersonalityId', '');
        return typeof v === 'string' ? v.trim() : '';
    };

    // the voice summaries are written in: the Assistant's Personality when the reader asked for it, never the chat's own character
    const VOICE_FIELDS = [['description', 'Description'], ['personality', 'Personality'], ['mes_example', 'Example dialogue']];
    function voiceFor(db, chatId, names, s) {
        if (s.voice !== 'assistant') return null;
        const id = assistantPersonalityId(db);
        if (!id || ctx.stores.chats.getChatRow(db, chatId)?.char_id === id) return null;
        const card = ctx.stores.characters.getCharacter(db, id)?.card?.data;
        if (!card) return null;
        const name = String(card.name || '').trim() || 'Character';
        // only these two names are filled; any other macro in a card stays as written
        const filled = (text) => text.replace(/\{\{\s*char\s*\}\}/gi, () => name).replace(/\{\{\s*user\s*\}\}/gi, () => names.userName);
        const fields = VOICE_FIELDS
            .map(([key, label]) => ({ label, text: filled(typeof card[key] === 'string' ? card[key].trim() : '') }))
            .filter(f => f.text);
        return fields.length ? { name, fields } : null;
    }

    // ---- what one step sends: the sources, the previous summaries and the prompt
    const speaker = (msg, names) => msg.name || (msg.is_user ? names.userName : names.charName);

    /**
     * The step `spec` asks for, planned from the chat as it stands now; null when nothing is due.
     * spec: { kind, manual } for the next entry, or { kind, regen: entryId } to write one again.
     */
    function prepare(db, chatId, spec, state = load(db, chatId)) {
        if (!state) return null;
        const { names, entries, settings: s, plan } = state;
        const tier = TIERS[spec.kind];
        const old = spec.regen ? entries.find(e => e.id === spec.regen) : null;
        if (spec.regen && (!old || old.tier !== tier || !isActive(old))) throw new Error('that entry is gone or already bound into another');
        const percent = tier === TIERS.chapter ? s.chapterTarget : tier === TIERS.arc ? s.arcTarget : s.volumeTarget;
        const custom = s.prompts[spec.kind];
        const base = {
            kind: spec.kind, tier, regen: old,
            style: custom.trim() ? 'custom' : tier === TIERS.chapter ? s.chapterStyle : spec.kind,
        };
        const voice = voiceFor(db, chatId, names, s);
        const templates = { base: tier === TIERS.chapter ? T.chapter[s.chapterStyle] : T[spec.kind], directive: T.directive };
        let prompt;
        if (tier === TIERS.chapter) {
            const rows = old ? taggedBy(state.rows, old.id) : pickChapter(plan, s, { manual: !!spec.manual });
            if (!rows.length) {
                if (old) throw new Error('the messages this chapter was filed from are gone');
                return null;
            }
            const number = old ? old.number : nextNumber(entries, tier);
            const header = headerFor(tier, number, { turns: rows.length });
            const before = placedOrder(entries).filter(e => !old || e.tier > old.tier || (e.tier === old.tier && e.number < old.number));
            const previous = s.previous > 0 ? before.slice(-s.previous).map(e => e.content) : [];
            prompt = buildPrompt({
                kind: 'chapter', templates, custom, voice, header, percent, previous, fence: ctx.prompt.fence,
                sources: rows.map(r => ({ name: speaker(r.msg, names), seq: r.seq, text: shown(r.msg) })),
            });
            return { ...base, number, header, rows, turns: rows.length, digest: digestRows(rows), stamps: null, ...prompt };
        }
        const group = old ? old.sources.map(id => entries.find(e => e.id === id)) : pickBind(plan, tier, s, { manual: !!spec.manual });
        if (old && group.some(e => !e)) throw new Error('a source of this entry is gone');
        if (!old && tier === TIERS.volume && !s.volumes) return null;
        if (!group.length) return null;
        const number = old ? old.number : nextNumber(entries, tier);
        const turns = group.reduce((n, e) => n + e.turns, 0);
        const header = headerFor(tier, number, { children: group.length, turns });
        prompt = buildPrompt({
            kind: spec.kind, templates, custom, voice, header, percent, fence: ctx.prompt.fence,
            sources: group.map(e => ({ number: e.number, title: e.title, content: e.content })),
        });
        return { ...base, number, header, group, rows: null, turns, digest: '', stamps: group.map(e => [e.id, e.updatedAt]), ...prompt };
    }
    const taggedBy = (rows, entryId) => rows.filter(r => tagOf(r.msg) === entryId);

    // ---- the model's answer, asked again when it is not the JSON asked for
    async function ask(db, chatId, prep, s, signal) {
        let reason = 'no answer';
        let last = '';
        for (let attempt = 0; attempt <= s.retries; attempt++) {
            if (signal?.aborted) throw new Error('stopped');
            const out = await ctx.llm.chat(db, {
                messages: prep.messages, profileSetting: 'profileId', chatId,
                params: { temperature: s.temperature, ...(s.jsonMode ? { json: true } : {}) },
            }, { signal });
            last = String(out?.content ?? '');
            const parsed = parseSummary(last);
            if (parsed.ok) return { ...parsed, model: typeof out.model === 'string' ? out.model : '' };
            reason = parsed.reason;
        }
        throw new Error(`the model's answer was not the JSON asked for (${reason}). It began: ${last.slice(0, 200)}`);
    }

    // ---- writing an entry: one transaction that checks nothing moved under the model call
    function commit(db, chatId, prep, result) {
        return db.transaction(() => {
            if (!ctx.stores.chats.chatExists(db, chatId)) return 'gone';
            const now = Date.now();
            const entries = entriesOf(db, chatId);
            const content = entryContent(prep.header, result.content);
            const stored = {
                title: result.title, content, keywords: JSON.stringify(result.keywords), comment: result.comment, digest: prep.digest,
                input_tokens: prep.inputTokens, output_tokens: approxTokens(content), model: result.model, style: prep.style,
            };
            if (prep.tier === TIERS.chapter) {
                const rows = ctx.stores.chats.listMessageRows(db, chatId);
                const byId = new Map(rows.map(r => [r.id, r]));
                const now_ = prep.rows.map(r => byId.get(r.id));
                if (now_.some(r => !r)) throw new Error(CHANGED);
                if (digestRows(now_) !== prep.digest) throw new Error(CHANGED);
                if (prep.regen) {
                    const live = entries.find(e => e.id === prep.regen.id);
                    const tagged = taggedBy(rows, prep.regen.id);
                    if (!live || !isActive(live) || live.updatedAt !== prep.regen.updatedAt) throw new Error(CHANGED);
                    if (tagged.length !== prep.rows.length || tagged.some((r, i) => r.id !== prep.rows[i].id)) throw new Error(CHANGED);
                    db.prepare(`UPDATE ${ENTRIES} SET title = ?, content = ?, keywords = ?, comment = ?, digest = ?, turns = ?,
                        input_tokens = ?, output_tokens = ?, model = ?, style = ?, updated_at = ? WHERE chat_id = ? AND id = ?`)
                        .run(stored.title, stored.content, stored.keywords, stored.comment, stored.digest, prep.turns,
                            stored.input_tokens, stored.output_tokens, stored.model, stored.style, now, chatId, prep.regen.id);
                } else {
                    if (now_.some(r => !ctx.prompt.visible(r.msg) || tagOf(r.msg) !== null)) throw new Error(CHANGED);
                    const id = crypto.randomUUID();
                    db.prepare(`INSERT INTO ${ENTRIES} (chat_id, id, tier, number, title, content, keywords, comment, sources, turns, first_seq, last_seq,
                        digest, superseded_by, input_tokens, output_tokens, model, style, created_at, updated_at)
                        VALUES (?, ?, 1, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`)
                        .run(chatId, id, prep.number, stored.title, stored.content, stored.keywords, stored.comment, prep.turns,
                            now_[0].seq, now_[now_.length - 1].seq, stored.digest, stored.input_tokens, stored.output_tokens, stored.model, stored.style, now, now);
                    for (const r of now_) fileMessage(db, chatId, r, id);
                }
            } else {
                const byId = new Map(entries.map(e => [e.id, e]));
                for (const [id, stamp] of prep.stamps) {
                    const live = byId.get(id);
                    if (!live || live.updatedAt !== stamp) throw new Error(CHANGED);
                    // a source stays active only until its binder lands: it must not be bound already, unless it is the entry being rewritten
                    if (prep.regen ? live.supersededBy !== prep.regen.id : !isActive(live)) throw new Error(CHANGED);
                }
                if (prep.regen) {
                    const live = byId.get(prep.regen.id);
                    if (!live || !isActive(live) || live.updatedAt !== prep.regen.updatedAt) throw new Error(CHANGED);
                    db.prepare(`UPDATE ${ENTRIES} SET title = ?, content = ?, keywords = ?, comment = ?, turns = ?,
                        input_tokens = ?, output_tokens = ?, model = ?, style = ?, updated_at = ? WHERE chat_id = ? AND id = ?`)
                        .run(stored.title, stored.content, stored.keywords, stored.comment, prep.turns,
                            stored.input_tokens, stored.output_tokens, stored.model, stored.style, now, chatId, prep.regen.id);
                } else {
                    const id = crypto.randomUUID();
                    const seqs = prep.group.flatMap(e => [e.firstSeq, e.lastSeq]).filter(Number.isInteger);
                    db.prepare(`INSERT INTO ${ENTRIES} (chat_id, id, tier, number, title, content, keywords, comment, sources, turns, first_seq, last_seq,
                        digest, superseded_by, input_tokens, output_tokens, model, style, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', NULL, ?, ?, ?, ?, ?, ?)`)
                        .run(chatId, id, prep.tier, prep.number, stored.title, stored.content, stored.keywords, stored.comment,
                            JSON.stringify(prep.group.map(e => e.id)), prep.turns, seqs.length ? Math.min(...seqs) : null, seqs.length ? Math.max(...seqs) : null,
                            stored.input_tokens, stored.output_tokens, stored.model, stored.style, now, now);
                    const mark = db.prepare(`UPDATE ${ENTRIES} SET superseded_by = ?, updated_at = ? WHERE chat_id = ? AND id = ?`);
                    for (const e of prep.group) mark.run(id, now, chatId, e.id);
                }
            }
            clearFailure(db, chatId);
            report(db, chatId);
            return 'done';
        })();
    }

    /** One step: plan, ask, write. Answers 'done', 'gone' (the chat is deleted), or false (nothing due). */
    function step(db, user, chatId, spec, signal) {
        return serial(user, chatId, async () => {
            if (signal?.aborted) return false;
            try {
                const prep = prepare(db, chatId, spec);
                if (!prep) return false;
                const s = readSettings(db);
                const result = await ask(db, chatId, prep, s, signal);
                if (signal?.aborted) return false;
                return commit(db, chatId, prep, result);
            } catch (e) {
                if (!signal?.aborted) setFailure(db, chatId, e.message || String(e));
                throw e;
            }
        });
    }

    // chapters while due, then arcs, then volumes
    async function loop(db, user, chatId, signal, progress, { auto = false } = {}) {
        let done = 0;
        // an automatic run stops when the account switches filing off or the chat is paused meanwhile
        const stopAuto = () => auto && (done >= AUTO_STEPS || !readSettings(db).auto || !!chatRow(db, chatId)?.paused);
        for (const kind of KINDS) {
            for (let i = 0; i < STEP_CAP; i++) {
                if (signal.aborted || stopAuto()) return;
                progress({ done, note: `the ${kind} after ${done} filed` });
                const out = await step(db, user, chatId, { kind }, signal);
                if (out === 'gone') return;
                if (!out) break;
                done++;
            }
        }
        progress({ done });
    }

    // wipes every filing of a chat: its messages let go, its entries deleted; the chat's row stays for a rebuild
    function wipe(db, chatId, { keepRow }) {
        return db.transaction(() => {
            const rows = ctx.stores.chats.listMessageRows(db, chatId).filter(r => tagOf(r.msg) !== null);
            for (const r of rows) releaseMessage(db, chatId, r);
            db.prepare(`DELETE FROM ${ENTRIES} WHERE chat_id = ?`).run(chatId);
            if (keepRow) clearFailure(db, chatId); else db.prepare(`DELETE FROM ${CHATS} WHERE chat_id = ?`).run(chatId);
            report(db, chatId);
            return rows.length;
        })();
    }

    // ---- jobs
    const jobKeys = (chatId) => [`auto:${chatId}`, `act:${chatId}`];
    const jobsOf = (db, chatId) => ctx.jobs.list(db).filter(j => jobKeys(chatId).includes(j.key));
    const onTheWay = (jobs) => jobs.filter(j => j.status === 'queued' || j.status === 'running');
    const chatName = (db, chatId) => ctx.stores.chats.getChatRow(db, chatId)?.name || 'a chat';

    const enqueueAuto = (db, chatId) => ctx.jobs.run(db, {
        key: `auto:${chatId}`,
        label: `Sigma Book is filing ${chatName(db, chatId)}`,
        run: ({ db: jobDb, user, signal, progress }) => loop(jobDb, user, chatId, signal, progress, { auto: true }),
    });

    const ACTIONS = {
        chapter: { label: 'filing a chapter of', run: (db, user, chatId, job) => step(db, user, chatId, { kind: 'chapter', manual: true }, job.signal) },
        all: { label: 'filing', run: (db, user, chatId, job) => loop(db, user, chatId, job.signal, job.progress) },
        arc: { label: 'binding an arc of', run: (db, user, chatId, job) => step(db, user, chatId, { kind: 'arc', manual: true }, job.signal) },
        volume: { label: 'pressing a volume of', run: (db, user, chatId, job) => step(db, user, chatId, { kind: 'volume', manual: true }, job.signal) },
        rebuild: {
            label: 'rebuilding the books of',
            run: async (db, user, chatId, job) => {
                wipe(db, chatId, { keepRow: true });
                await loop(db, user, chatId, job.signal, job.progress);
            },
        },
    };
    const enqueueAction = (db, chatId, run, label) => ctx.jobs.run(db, {
        key: `act:${chatId}`,
        label: `Sigma Book is ${label} ${chatName(db, chatId)}`,
        run: ({ db: jobDb, user, signal, progress }) => run(jobDb, user, chatId, { signal, progress }),
    });

    // a change to the books while Sigma Book writes would be undone or doubled by its commit: refused until it is done
    const busy = (db, chatId) => onTheWay(jobsOf(db, chatId)).length > 0;
    const BUSY = 'Sigma Book is working on this chat; wait for its job to end (or cancel it in the bell)';

    // ---- events
    // a branch keeps the parent's books as far as the branch reaches
    const COLUMNS = 'id, tier, number, title, content, keywords, comment, sources, turns, first_seq, last_seq, digest, superseded_by, input_tokens, output_tokens, model, style, created_at, updated_at';
    function carryToBranch(db, branchId, parentId) {
        db.transaction(() => {
            if (!ctx.stores.chats.chatExists(db, branchId)) return;
            const parent = chatRow(db, parentId);
            const copied = db.prepare(`INSERT OR IGNORE INTO ${ENTRIES} (chat_id, ${COLUMNS}) SELECT ?, ${COLUMNS} FROM ${ENTRIES} WHERE chat_id = ?`).run(branchId, parentId).changes;
            if (!copied && !parent) return;
            if (parent) db.prepare(`INSERT OR IGNORE INTO ${CHATS} (chat_id, paused) VALUES (?, ?)`).run(branchId, parent.paused ? 1 : 0);
            const entries = entriesOf(db, branchId);
            const rows = ctx.stores.chats.listMessageRows(db, branchId);
            const counts = new Map();
            for (const r of rows) {
                const e = tagOf(r.msg);
                if (e) counts.set(e, (counts.get(e) || 0) + 1);
            }
            const { dropped, revived } = branchPlan(entries, counts);
            const gone = new Set(dropped);
            for (const r of rows) if (gone.has(tagOf(r.msg))) releaseMessage(db, branchId, r);
            const del = db.prepare(`DELETE FROM ${ENTRIES} WHERE chat_id = ? AND id = ?`);
            for (const id of dropped) del.run(branchId, id);
            const revive = db.prepare(`UPDATE ${ENTRIES} SET superseded_by = NULL, updated_at = ? WHERE chat_id = ? AND id = ?`);
            for (const id of revived) revive.run(Date.now(), branchId, id);
            report(db, branchId);
        })();
    }

    // new messages in a chat: file them when enough wait past the lag
    function maybeFile(db, chatId) {
        if (!ctx.stores.chats.chatExists(db, chatId)) return;
        const s = readSettings(db);
        const row = chatRow(db, chatId);
        if (!s.auto || row?.paused) return;
        if (row?.failure && Date.now() - (row.failure_at || 0) < AUTO_BACKOFF_MS) return;
        if (onTheWay(jobsOf(db, chatId)).length) return;
        // nothing is filed yet and too few messages to reach the first chapter: no need to read them
        const any = db.prepare(`SELECT 1 FROM ${ENTRIES} WHERE chat_id = ? LIMIT 1`).get(chatId);
        if (!any && ctx.stores.chats.countMessages(db, chatId) - s.lag < s.window) return;
        const state = load(db, chatId);
        if (state && (state.plan.chapterDue || state.plan.arcDue || state.plan.volumeDue)) enqueueAuto(db, chatId);
    }

    ctx.events.on((records, { db }) => {
        const touched = new Set();
        for (const r of records) {
            try {
                if (r.entity === 'chat' && r.op === 'created' && r.branchOf && r.ids?.length) carryToBranch(db, r.ids[0], r.branchOf.chatId);
                else if (r.entity === 'message' && r.op === 'created' && r.chatId) touched.add(r.chatId);
            } catch (e) {
                console.warn(`[sigma-book] ${e.message}`);
            }
        }
        for (const chatId of touched) {
            try { maybeFile(db, chatId); } catch { /* the next message tries again */ }
        }
    });

    // ---- the prompt: the books where the filed messages used to be
    const placedFor = (db, chatId) => {
        if (!chatId) return '';
        const rows = db.prepare(`SELECT content FROM ${ENTRIES} WHERE chat_id = ? AND superseded_by IS NULL ORDER BY tier DESC, number ASC`).all(chatId);
        return rows.map(r => r.content).join('\n\n');
    };
    ctx.macros.add('sigma_book', ({ db, chatId }) => placedFor(db, chatId));
    ctx.prompt.addBlock({
        id: 'books',
        text: ({ db, chatId }) => {
            const s = readSettings(db);
            if (s.placement === 'none') return '';
            const text = placedFor(db, chatId);
            return text ? { text, position: 'pre_history', role: s.role } : '';
        },
    });

    // ---- routes
    const entryOut = (e, sourcesChanged) => ({
        id: e.id, tier: e.tier, number: e.number, title: e.title, content: e.content, comment: e.comment, keywords: e.keywords,
        sources: e.sources, turns: e.turns, firstSeq: e.firstSeq, lastSeq: e.lastSeq, active: isActive(e), supersededBy: e.supersededBy,
        sourcesChanged, inputTokens: e.inputTokens, outputTokens: e.outputTokens, model: e.model, style: e.style,
        createdAt: e.createdAt, updatedAt: e.updatedAt,
    });

    router.get('/chats/:chatId', ctx.requireChat, (req, res) => {
        const { chatId } = req.params;
        const state = load(req.db, chatId);
        if (!state) return httpFail(res, 404, 'no such chat');
        const { rows, entries, settings: s, plan } = state;
        const row = chatRow(req.db, chatId);
        const jobs = onTheWay(jobsOf(req.db, chatId));
        const running = jobs.find(j => j.status === 'running');
        const byChapter = new Map();
        for (const r of rows) {
            const e = tagOf(r.msg);
            if (e) byChapter.set(e, [...(byChapter.get(e) || []), r]);
        }
        const changed = new Map();
        for (const e of entries) {
            if (e.tier === TIERS.chapter && isActive(e)) changed.set(e.id, digestRows(byChapter.get(e.id) || []) !== e.digest);
        }
        res.json({
            chatId,
            paused: !!row?.paused,
            auto: s.auto,
            volumes: s.volumes,
            counts: {
                messages: plan.messages, visible: plan.visible, covered: plan.covered, candidates: plan.candidates.length,
                lag: s.lag, window: s.window, arcAfter: s.arcAfter, volumeAfter: s.volumeAfter,
                chapterDue: plan.chapterDue, arcDue: plan.arcDue, volumeDue: plan.volumeDue,
                bindableChapters: plan.bindableChapters.length, bindableArcs: plan.bindableArcs.length,
            },
            entries: entries.map(e => entryOut(e, !!changed.get(e.id))),
            strays: plan.strays.length,
            orphans: plan.orphans.length,
            placedTokens: approxTokens(placedText(entries)),
            working: running ? 'running' : jobs.length ? 'queued' : null,
            job: (running || jobs[0])?.label || null,
            failed: row?.failure ? { message: row.failure, at: row.failure_at } : null,
        });
    });

    router.put('/chats/:chatId', ctx.requireChat, (req, res) => {
        const { chatId } = req.params;
        const { paused } = req.body || {};
        if (typeof paused !== 'boolean') return httpFail(res, 400, 'paused is true or false');
        req.db.transaction(() => {
            req.db.prepare(`INSERT INTO ${CHATS} (chat_id, paused) VALUES (?, ?) ON CONFLICT(chat_id) DO UPDATE SET paused = excluded.paused`).run(chatId, paused ? 1 : 0);
            report(req.db, chatId);
        })();
        res.json({ ok: true });
    });

    router.post('/chats/:chatId/run', ctx.requireChat, (req, res) => {
        const { chatId } = req.params;
        const action = req.body?.action;
        if (!Object.hasOwn(ACTIONS, action)) return httpFail(res, 400, `action is one of ${Object.keys(ACTIONS).join(', ')}`);
        if (onTheWay(jobsOf(req.db, chatId)).length) return httpFail(res, 409, 'Sigma Book is already working on this chat');
        const state = load(req.db, chatId);
        if (!state) return httpFail(res, 404, 'no such chat');
        const { plan, settings: s } = state;
        let why = '';
        if (action === 'chapter') why = whyNothing('chapter', plan, s);
        else if (action === 'arc') why = whyNothing('arc', plan, s);
        else if (action === 'volume') why = whyNothing('volume', plan, s);
        else if (action === 'all' && !plan.chapterDue && !plan.arcDue && !plan.volumeDue) {
            why = `Nothing is due: ${plan.candidates.length} of ${s.window} messages wait for a chapter.`;
        } else if (action === 'rebuild' && !plan.messages) why = 'This chat has no messages.';
        if (why) return httpFail(res, 409, why);
        const a = ACTIONS[action];
        res.json({ queued: true, id: enqueueAction(req.db, chatId, a.run, a.label).id });
    });

    router.post('/chats/:chatId/entries/:entryId/regenerate', ctx.requireChat, (req, res) => {
        const { chatId, entryId } = req.params;
        const entry = entriesOf(req.db, chatId).find(e => e.id === entryId);
        if (!entry) return httpFail(res, 404, 'no such entry');
        if (!isActive(entry)) return httpFail(res, 409, 'that entry is bound into another; write the one that binds it again');
        if (onTheWay(jobsOf(req.db, chatId)).length) return httpFail(res, 409, 'Sigma Book is already working on this chat');
        const kind = KINDS[entry.tier - 1];
        const run = (db, user, id, job) => step(db, user, id, { kind, regen: entryId }, job.signal);
        res.json({ queued: true, id: enqueueAction(req.db, chatId, run, 'writing again an entry of').id });
    });

    router.put('/chats/:chatId/entries/:entryId', ctx.requireChat, (req, res) => {
        const { chatId, entryId } = req.params;
        const { title, content } = req.body || {};
        for (const [name, v] of [['title', title], ['content', content]]) {
            if (v !== undefined && (typeof v !== 'string' || v.length > TEXT_MAX)) return httpFail(res, 400, `${name} is text of at most ${TEXT_MAX} characters`);
        }
        if (title === undefined && content === undefined) return httpFail(res, 400, 'name the title or the content');
        if (busy(req.db, chatId)) return httpFail(res, 409, BUSY);
        if (content !== undefined && !content.trim()) return httpFail(res, 400, 'the content cannot be empty');
        const found = req.db.transaction(() => {
            const now = Date.now();
            const sets = [];
            const args = [];
            if (title !== undefined) { sets.push('title = ?'); args.push(title); }
            if (content !== undefined) { sets.push('content = ?'); args.push(content); }
            const n = req.db.prepare(`UPDATE ${ENTRIES} SET ${sets.join(', ')}, updated_at = ? WHERE chat_id = ? AND id = ?`).run(...args, now, chatId, entryId).changes;
            if (n) report(req.db, chatId);
            return n > 0;
        })();
        if (!found) return httpFail(res, 404, 'no such entry');
        res.json({ ok: true });
    });

    router.delete('/chats/:chatId/entries/:entryId', ctx.requireChat, (req, res) => {
        const { chatId, entryId } = req.params;
        if (busy(req.db, chatId)) return httpFail(res, 409, BUSY);
        const out = req.db.transaction(() => {
            const entries = entriesOf(req.db, chatId);
            const entry = entries.find(e => e.id === entryId);
            if (!entry) return 404;
            if (!isActive(entry)) return 409;
            const now = Date.now();
            if (entry.tier === TIERS.chapter) {
                for (const r of taggedBy(ctx.stores.chats.listMessageRows(req.db, chatId), entryId)) releaseMessage(req.db, chatId, r);
            } else {
                const live = req.db.prepare(`UPDATE ${ENTRIES} SET superseded_by = NULL, updated_at = ? WHERE chat_id = ? AND id = ? AND superseded_by = ?`);
                for (const id of entry.sources) live.run(now, chatId, id, entryId);
            }
            req.db.prepare(`DELETE FROM ${ENTRIES} WHERE chat_id = ? AND id = ?`).run(chatId, entryId);
            report(req.db, chatId);
            return 200;
        })();
        if (out === 404) return httpFail(res, 404, 'no such entry');
        if (out === 409) return httpFail(res, 409, 'that entry is bound into another; delete the one that binds it');
        res.json({ ok: true });
    });

    // a tagged message whose entry is gone is let go; a tagged one the user made visible is hidden again
    router.post('/chats/:chatId/resync', ctx.requireChat, (req, res) => {
        const { chatId } = req.params;
        if (busy(req.db, chatId)) return httpFail(res, 409, BUSY);
        if (!load(req.db, chatId)) return httpFail(res, 404, 'no such chat');
        const out = req.db.transaction(() => {
            const { plan } = load(req.db, chatId);
            for (const r of plan.orphans) releaseMessage(req.db, chatId, r);
            for (const r of plan.strays) fileMessage(req.db, chatId, r, tagOf(r.msg));
            if (plan.orphans.length || plan.strays.length) report(req.db, chatId);
            return { unhidden: plan.orphans.length, hidden: plan.strays.length };
        })();
        res.json(out);
    });

    router.post('/chats/:chatId/wipe', ctx.requireChat, (req, res) => {
        if (busy(req.db, req.params.chatId)) return httpFail(res, 409, BUSY);
        res.json({ ok: true, released: wipe(req.db, req.params.chatId, { keepRow: false }) });
    });

    router.get('/chats/:chatId/dry-run', ctx.requireChat, (req, res) => {
        const { chatId } = req.params;
        const kind = String(req.query.kind || 'chapter');
        if (!KINDS.includes(kind)) return httpFail(res, 400, `kind is one of ${KINDS.join(', ')}`);
        const state = load(req.db, chatId);
        if (!state) return httpFail(res, 404, 'no such chat');
        const why = whyNothing(kind, state.plan, state.settings);
        if (why) return httpFail(res, 409, why);
        const prep = prepare(req.db, chatId, { kind, manual: true }, state);
        if (!prep) return httpFail(res, 409, 'Nothing would be filed.');
        res.json({ messages: prep.messages, header: prep.header, targetTokens: prep.targetTokens });
    });
}
