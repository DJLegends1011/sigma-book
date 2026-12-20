// SPDX-License-Identifier: AGPL-3.0-only

// Sigma Book, the client half: the open chat's books in a conversation window, and the settings.
// The window follows its chat with ctx.chats.follow (the way the bundled Memory window does): the head is
// painted on every read, the shelf only where an entry changed, and an entry being edited is left alone.
import { SETTING_LIMITS, TEXT_MAX, settingNumber, settingChoice } from './limits.js';
import { TIER_NAMES, TIERS, KINDS } from './core/books.js';

const ID = 'sigma-book';
const POLL_MS = 2000;
const SOON_MS = 400;

const fmt = (n) => Number(n || 0).toLocaleString('en-US');
const plural = (n, word) => `${fmt(n)} ${word}${n === 1 ? '' : 's'}`;

// the open window's follower, so dispose can stop its timers when the extension is switched off
let current = null;

export default {
    dispose() { current?.rest(); current = null; },
    init(ctx) {
        const { CoreAPI } = ctx;
        const esc = (s) => CoreAPI.escapeHtml(s);
        const call = ctx.server.call;
        const setting = (key) => settingNumber(key, ctx.settings.get(key), ctx.settings.defaults[key]);

        let view = null;
        ctx.ui.addChatWindow({
            id: 'shelf',
            label: 'Sigma Book',
            icon: 'fa-book-bookmark',
            min: { w: 26, h: 30 },
            // render runs once, then onOpen on every open (the first included), which reads
            render(bodyEl) { view = current = mountShelf(bodyEl); },
            onOpen: ({ chatId }) => view?.show(chatId),
            onClose: () => view?.rest(),
        });
        // the conversation switching chats under the open window
        ctx.events.on('conversation.changed', ({ chatId }) => {
            if (view?.isOpen() && chatId && chatId !== view.chatId()) view.show(chatId);
        });
        // the server's word on the shown chat's books, and the chat's messages moving under them
        ctx.events.on('chat.updated', ({ ids, fields }) => {
            if (view?.isOpen() && ids.includes(view.chatId()) && fields.some(f => f.startsWith(`${ID}.`))) view.reload();
        });
        for (const name of ['message.created', 'message.updated', 'message.deleted']) {
            ctx.events.on(name, ({ chatId }) => { if (view?.isOpen() && chatId === view.chatId()) view.reloadSoon(); });
        }
        ctx.events.on('library.changed', () => { if (view?.isOpen()) view.reloadSoon(); });
        // the account's switches, changed in Settings while the window is open, are what its verbs say
        ctx.events.on('settings.changed', ({ keys, all }) => {
            if (view?.isOpen() && (all || keys.some(k => k.startsWith(`ext:${ID}:`)))) view.reloadSoon();
        });

        function mountShelf(bodyEl) {
            const root = document.createElement('div');
            root.className = 'sbk';
            root.innerHTML = `
                <div class="sbk-head">
                    <span class="sbk-covers" data-sbk-covers></span>
                    <span class="sbk-chip" data-sbk-chip></span>
                </div>
                <div class="sbk-pills" data-sbk-pills></div>
                <div class="sbk-notes" data-sbk-notes></div>
                <div class="sbk-verbs" data-sbk-verbs>
                    <button type="button" class="cl-cwin-btn-text" data-sbk="chapter"><i class="fa-solid fa-file-lines" aria-hidden="true"></i> File chapter</button>
                    <button type="button" class="cl-cwin-btn-text" data-sbk="all"><i class="fa-solid fa-box-archive" aria-hidden="true"></i> File all</button>
                    <button type="button" class="cl-cwin-btn-text" data-sbk="arc"><i class="fa-solid fa-link" aria-hidden="true"></i> Bind arc</button>
                    <button type="button" class="cl-cwin-btn-text cl-hidden" data-sbk="volume"><i class="fa-solid fa-compress" aria-hidden="true"></i> Press volume</button>
                    <button type="button" class="cl-cwin-btn-text" data-sbk="preview" title="Show the exact prompt a filing would send, without calling a model"><i class="fa-solid fa-eye" aria-hidden="true"></i> Preview prompt</button>
                </div>
                <div class="sbk-autorow">
                    <label class="sbk-auto">
                        <input type="checkbox" class="cl-switch-input" data-sbk-auto><span class="cl-switch" aria-hidden="true"></span>
                        <span>File automatically in this chat</span>
                    </label>
                    <span class="cl-cwin-dim sbk-auto-off cl-hidden" data-sbk-auto-off>Automatic filing is off in Settings, so Sigma Book files only when you press a verb.</span>
                </div>
                <div class="sbk-shelf" data-sbk-shelf></div>
                <details class="cl-cwin-fold sbk-maint" data-sbk-maint>
                    <summary class="cl-cwin-fold-summary"><i class="fa-solid fa-chevron-right" aria-hidden="true"></i><span>Maintenance</span></summary>
                    <div class="cl-cwin-fold-body">
                        <div class="sbk-verbs">
                            <button type="button" class="cl-cwin-btn-text" data-sbk="resync" title="Hide filed messages that show again, and show messages whose entry is gone"><i class="fa-solid fa-eye-slash" aria-hidden="true"></i> Resync visibility</button>
                            <button type="button" class="cl-cwin-btn-text" data-sbk="rebuild" title="Wipe this chat's books and file them again from the first message"><i class="fa-solid fa-hammer" aria-hidden="true"></i> Rebuild books</button>
                            <button type="button" class="cl-cwin-btn-text is-danger" data-sbk="wipe" title="Delete this chat's books and show every filed message again"><i class="fa-solid fa-eraser" aria-hidden="true"></i> Wipe books</button>
                        </div>
                    </div>
                </details>
                <div class="cl-cwin-empty cl-hidden" data-sbk-blank><i class="fa-solid fa-book-bookmark" aria-hidden="true"></i><p data-sbk-blank-text></p></div>`;
            bodyEl.innerHTML = '';
            bodyEl.appendChild(root);

            const $ = (sel) => root.querySelector(sel);
            // the verb rows' own buttons: a note may carry a Retry or a Resync of its own
            const verb = (name) => $(`[data-sbk-verbs] [data-sbk="${name}"]`) || $(`[data-sbk-maint] [data-sbk="${name}"]`);
            const shelf = $('[data-sbk-shelf]');
            const auto = $('[data-sbk-auto]');

            let chatId = null;
            let state = null;
            let busy = false;
            // unsaved edits, by the chat and entry they belong to, so a chat switch never carries one to another
            const drafts = new Map();
            const draftKey = (id) => `${chatId}/${id}`;
            let noteSig = '';
            const sections = new Map();

            const follow = ctx.chats.follow({
                read: (id) => call(`/chats/${encodeURIComponent(id)}`),
                moved: (id) => {
                    chatId = id;
                    state = null;
                    noteSig = '';
                    for (const node of [...shelf.children]) node.remove();
                    sections.clear();
                    paint();
                },
                apply: (next) => { state = next; paint(); },
                fail: (e) => { state = { error: e.message }; paint(); },
                working: (next) => !!next.working,
                soonMs: SOON_MS,
                pollMs: POLL_MS,
            });
            const { show, rest, reload, reloadSoon } = follow;

            // ---- the head and the verbs: painted on every read, cheap
            function paint() {
                const blank = $('[data-sbk-blank]');
                const body = [...root.children].filter(el => el !== blank);
                const why = !chatId ? 'Open a chat to see its books.' : state?.error ? `The books could not be read: ${state.error}` : !state ? 'Reading the books...' : null;
                blank.classList.toggle('cl-hidden', !why);
                blank.classList.toggle('is-error', !!state?.error);
                for (const el of body) el.classList.toggle('cl-hidden', !!why);
                if (why) { $('[data-sbk-blank-text]').textContent = why; return; }
                const s = state;
                const c = s.counts;
                const working = !!s.working;

                $('[data-sbk-covers]').textContent = `${fmt(c.covered)} of ${fmt(c.messages)} messages filed · about ${fmt(s.placedTokens)} tokens placed`;
                const chip = $('[data-sbk-chip]');
                const failed = !working && !!s.failed;
                const word = working ? (s.working === 'running' ? 'Writing…' : 'Queued') : failed ? 'Failed' : s.paused ? 'Paused' : 'Idle';
                chip.className = `sbk-chip${working ? ' is-busy' : ''}${failed ? ' is-failed' : ''}`;
                chip.title = working && s.job ? s.job : '';
                chip.innerHTML = `${working ? '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> ' : ''}${esc(word)}`;

                const pills = [
                    { text: `Lag ${c.lag}`, title: 'The newest messages that are never filed' },
                    { text: `Window ${c.candidates} / ${c.window}`, on: c.candidates >= c.window, title: 'Messages waiting past the lag, and how many make a chapter' },
                    { text: `Arcs ${c.bindableChapters} / ${c.arcAfter} ready`, on: c.bindableChapters >= c.arcAfter, title: 'Chapters that can be bound, and how many make an arc' },
                ];
                if (s.volumes) pills.push({ text: `Volumes ${c.bindableArcs} / ${c.volumeAfter} ready`, on: c.bindableArcs >= c.volumeAfter, title: 'Arcs that can be pressed, and how many make a volume' });
                const pillSig = JSON.stringify(pills);
                const pillBox = $('[data-sbk-pills]');
                if (pillBox.dataset.sig !== pillSig) {
                    pillBox.dataset.sig = pillSig;
                    pillBox.innerHTML = pills.map(p => `<span class="sbk-pill${p.on ? ' is-ready' : ''}" title="${esc(p.title)}">${esc(p.text)}</span>`).join('');
                }

                paintNotes(s, working);
                paintVerbs(s, working);
                // the switch is what this chat's pause says, while the account's own switch is on
                auto.disabled = !s.auto;
                if (!busy) auto.checked = s.auto && !s.paused;
                $('[data-sbk-auto-off]').classList.toggle('cl-hidden', s.auto);
                paintShelf(s);
            }

            function paintNotes(s, working) {
                const notes = [];
                if (s.failed && !working) notes.push({ kind: 'error', text: `Sigma Book could not finish: ${s.failed.message}`, verb: 'retry', label: 'Retry' });
                if (s.strays || s.orphans) {
                    const bits = [];
                    if (s.strays) bits.push(`${plural(s.strays, 'filed message')} ${s.strays === 1 ? 'shows' : 'show'} again`);
                    if (s.orphans) bits.push(`${plural(s.orphans, 'message')} ${s.orphans === 1 ? 'points' : 'point'} at a chapter that is gone`);
                    notes.push({ kind: 'warn', text: `${bits.join('; ')}.`, verb: 'resync', label: 'Resync' });
                }
                const changed = s.entries.filter(e => e.active && e.sourcesChanged).length;
                if (changed) notes.push({ kind: 'info', text: `Sources changed: ${plural(changed, 'chapter')} written from messages that have been edited or removed since.`, verb: null });
                const sig = JSON.stringify(notes);
                if (sig === noteSig) return;
                noteSig = sig;
                $('[data-sbk-notes]').innerHTML = notes.map(n => `
                    <div class="sbk-note is-${n.kind}">
                        <i class="fa-solid ${n.kind === 'error' ? 'fa-triangle-exclamation' : n.kind === 'warn' ? 'fa-eye-slash' : 'fa-circle-info'}" aria-hidden="true"></i>
                        <span class="sbk-note-text">${esc(n.text)}</span>
                        ${n.verb ? `<span class="sbk-note-verbs"><button type="button" class="cl-cwin-btn-text" data-sbk="${n.verb}">${esc(n.label)}</button></span>` : ''}
                    </div>`).join('');
            }

            function paintVerbs(s, working) {
                const c = s.counts;
                const reasons = {
                    chapter: c.candidates >= 1 ? '' : `Nothing is waiting: the newest ${c.lag} messages are never filed.`,
                    all: c.chapterDue || c.arcDue || c.volumeDue ? '' : `Nothing is due yet: ${c.candidates} of ${c.window} messages wait for a chapter.`,
                    arc: c.bindableChapters >= 2 ? '' : 'There are fewer than two chapters free to bind.',
                    volume: c.bindableArcs >= 2 ? '' : 'There are fewer than two arcs free to press.',
                };
                const tips = {
                    chapter: 'File the oldest waiting messages as one chapter',
                    all: 'File every full chapter that is due, then bind and press what is due',
                    arc: 'Bind the oldest free chapters into an arc',
                    volume: 'Press the oldest free arcs into a volume',
                };
                for (const name of ['chapter', 'all', 'arc', 'volume']) {
                    const b = verb(name);
                    const reason = working ? 'Sigma Book is already working on this chat.' : reasons[name];
                    b.disabled = busy || !!reason;
                    b.title = reason || tips[name];
                }
                verb('volume').classList.toggle('cl-hidden', !s.volumes);
                verb('preview').disabled = busy;
                verb('resync').disabled = busy || !(s.strays || s.orphans);
                verb('wipe').disabled = busy || working || (!s.entries.length && !c.covered);
                verb('rebuild').disabled = busy || working || !c.messages;
            }

            // ---- the shelf: rebuilt entry by entry, only where one changed, and never while one is being edited
            const SECTIONS = [
                { key: 'vol', title: 'Volumes', tier: TIERS.volume },
                { key: 'arc', title: 'Arcs', tier: TIERS.arc },
                { key: 'chap', title: 'Chapters', tier: TIERS.chapter },
            ];

            function section(key, title) {
                let sec = sections.get(key);
                if (!sec) {
                    const el = document.createElement('div');
                    el.className = 'sbk-section';
                    el.dataset.sbkSection = key;
                    el.innerHTML = `<div class="sbk-section-title">${esc(title)}</div><div class="sbk-section-list"></div>`;
                    sec = { el, list: el.querySelector('.sbk-section-list'), nodes: new Map() };
                    sections.set(key, sec);
                }
                return sec;
            }

            function entryLine(e) {
                const parts = [`${TIER_NAMES[e.tier]} ${e.number}`];
                if (e.title) parts.push(e.title);
                if (e.tier === TIERS.chapter && Number.isInteger(e.firstSeq)) parts.push(`#${e.firstSeq + 1}–#${e.lastSeq + 1}`);
                if (e.tier !== TIERS.chapter) parts.push(plural(e.sources.length, e.tier === TIERS.arc ? 'chapter' : 'arc'));
                parts.push(plural(e.turns, 'turn'));
                parts.push(`~${fmt(e.inputTokens)} → ~${fmt(e.outputTokens)} tokens`);
                return parts.join(' · ');
            }

            const entryVer = (e) => `${e.updatedAt}:${e.active ? 1 : 0}`;

            function buildEntry(e, { readOnly, open }) {
                const node = document.createElement('details');
                node.className = 'cl-cwin-fold sbk-entry';
                node.dataset.sbkId = e.id;
                node.dataset.ver = entryVer(e);
                node.open = !!open;
                const draft = drafts.get(draftKey(e.id));
                node.innerHTML = `
                    <summary class="cl-cwin-fold-summary">
                        <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
                        <span class="sbk-line">${esc(entryLine(e))}</span>
                        ${e.comment ? `<span class="sbk-comment cl-cwin-dim">${esc(e.comment)}</span>` : ''}
                    </summary>
                    <div class="cl-cwin-fold-body sbk-entry-body"></div>`;
                fillEntryBody(node, e, { readOnly, editing: !!draft });
                if (draft) node.open = true;
                return node;
            }

            function fillEntryBody(node, e, { readOnly, editing }) {
                const body = node.querySelector('.sbk-entry-body');
                const draft = drafts.get(draftKey(e.id));
                node.dataset.editing = editing ? '1' : '';
                if (editing && draft) {
                    const drift = draft.ver !== entryVer(e);
                    body.innerHTML = `
                        ${drift ? '<div class="sbk-note is-warn sbk-drift"><i class="fa-solid fa-circle-info" aria-hidden="true"></i><span class="sbk-note-text">This entry changed while you were editing. Save replaces it with your text; Cancel shows the new one.</span></div>' : ''}
                        <input type="text" class="cl-cwin-input sbk-edit-title" data-sbk-edit="title" maxlength="${TEXT_MAX}" placeholder="Title" aria-label="Title of this entry">
                        <textarea class="cl-cwin-input cl-cwin-textarea sbk-edit-text" data-sbk-edit="content" spellcheck="true" aria-label="Text of this entry"></textarea>
                        <div class="sbk-entry-verbs">
                            <button type="button" class="cl-cwin-btn-text" data-sbk-entry="cancel" title="Drop these edits"><i class="fa-solid fa-xmark" aria-hidden="true"></i> Cancel</button>
                            <button type="button" class="cl-cwin-btn-text is-primary" data-sbk-entry="save" title="Save this entry's title and text"><i class="fa-solid fa-check" aria-hidden="true"></i> Save</button>
                        </div>`;
                    body.querySelector('[data-sbk-edit="title"]').value = draft.title;
                    body.querySelector('[data-sbk-edit="content"]').value = draft.content;
                    return;
                }
                const kw = e.keywords.length ? `<div class="sbk-keywords" aria-label="Keywords">${e.keywords.map(k => `<span class="sbk-kw">${esc(k)}</span>`).join('')}</div>` : '';
                const name = `${TIER_NAMES[e.tier].toLowerCase()} ${e.number}`;
                const verbs = readOnly ? '' : `
                    <div class="sbk-entry-verbs">
                        <button type="button" class="cl-cwin-btn-text" data-sbk-entry="edit" title="Edit the title and text of ${esc(name)}" aria-label="Edit ${esc(name)}"><i class="fa-solid fa-pen" aria-hidden="true"></i> Edit</button>
                        <button type="button" class="cl-cwin-btn-text" data-sbk-entry="regen" title="Write ${esc(name)} again from its sources" aria-label="Regenerate ${esc(name)}"><i class="fa-solid fa-arrows-rotate" aria-hidden="true"></i> Regenerate</button>
                        <button type="button" class="cl-cwin-btn-text is-danger" data-sbk-entry="delete" title="Delete ${esc(name)}: ${e.tier === TIERS.chapter ? 'its messages show again' : 'its sources are free again'}" aria-label="Delete ${esc(name)}"><i class="fa-solid fa-trash" aria-hidden="true"></i> Delete</button>
                    </div>`;
                body.innerHTML = `<div class="sbk-content">${esc(e.content)}</div>${kw}${e.sourcesChanged ? '<div class="cl-cwin-dim sbk-changed">Written from messages that have since changed.</div>' : ''}${verbs}`;
            }

            // lay the wanted entries into a section's list in order, reusing every node that is current or being edited
            function lay(sec, wanted, opts) {
                const keep = new Set();
                wanted.forEach((e, i) => {
                    keep.add(e.id);
                    let node = sec.nodes.get(e.id);
                    const stale = node && node.dataset.ver !== entryVer(e);
                    if (node && node.dataset.editing === '1') {
                        // never touched: only told when the stored entry moved under the edit
                        const draft = drafts.get(draftKey(e.id));
                        if (stale && draft && draft.ver !== entryVer(e) && !node.querySelector('.sbk-drift')) {
                            const note = document.createElement('div');
                            note.className = 'sbk-note is-warn sbk-drift';
                            note.innerHTML = '<i class="fa-solid fa-circle-info" aria-hidden="true"></i><span class="sbk-note-text">This entry changed while you were editing. Save replaces it with your text; Cancel shows the new one.</span>';
                            node.querySelector('.sbk-entry-body').prepend(note);
                        }
                    } else if (!node || stale) {
                        const next = buildEntry(e, { readOnly: opts.readOnly, open: node ? node.open : false });
                        if (node) node.replaceWith(next);
                        node = next;
                        sec.nodes.set(e.id, node);
                    }
                    if (sec.list.children[i] !== node) sec.list.insertBefore(node, sec.list.children[i] || null);
                });
                for (const [id, node] of [...sec.nodes]) {
                    if (!keep.has(id)) { node.remove(); sec.nodes.delete(id); }
                }
            }

            function paintShelf(s) {
                const byNewest = (a, b) => b.number - a.number;
                const active = (tier) => s.entries.filter(e => e.tier === tier && e.active).sort(byNewest);
                let anchor = null;
                const place = (el) => {
                    if (el.parentNode !== shelf || (anchor ? anchor.nextSibling : shelf.firstChild) !== el) shelf.insertBefore(el, anchor ? anchor.nextSibling : shelf.firstChild);
                    anchor = el;
                };
                for (const { key, title, tier } of SECTIONS) {
                    const wanted = active(tier);
                    const sec = section(key, title);
                    if (!wanted.length) { sec.el.remove(); sec.nodes.clear(); sec.list.innerHTML = ''; continue; }
                    lay(sec, wanted, { readOnly: false });
                    place(sec.el);
                    sec.el.querySelector('.sbk-section-title').textContent = `${title} (${wanted.length})`;
                }
                // what was bound into arcs and volumes: read-only
                const bound = s.entries.filter(e => !e.active).sort((a, b) => b.tier - a.tier || b.number - a.number);
                let fold = sections.get('bound');
                if (!bound.length) {
                    fold?.el.remove();
                    sections.delete('bound');
                } else {
                    if (!fold) {
                        const el = document.createElement('details');
                        el.className = 'cl-cwin-fold sbk-bound';
                        el.innerHTML = '<summary class="cl-cwin-fold-summary"><i class="fa-solid fa-chevron-right" aria-hidden="true"></i><span data-sbk-bound-title></span></summary><div class="cl-cwin-fold-body"><div class="sbk-section-list"></div></div>';
                        fold = { el, list: el.querySelector('.sbk-section-list'), nodes: new Map() };
                        sections.set('bound', fold);
                    }
                    fold.el.querySelector('[data-sbk-bound-title]').textContent = `Bound into arcs and volumes (${bound.length})`;
                    lay(fold, bound, { readOnly: true });
                    place(fold.el);
                }
                // the empty shelf says what Sigma Book does and when the first chapter comes
                let empty = sections.get('empty');
                if (s.entries.length) {
                    empty?.el.remove();
                    sections.delete('empty');
                } else {
                    if (!empty) {
                        const el = document.createElement('div');
                        el.className = 'cl-cwin-empty sbk-empty';
                        el.innerHTML = '<i class="fa-solid fa-book-bookmark" aria-hidden="true"></i><p></p>';
                        empty = { el };
                        sections.set('empty', empty);
                    }
                    const c = s.counts;
                    const left = Math.max(0, c.lag + c.window - c.visible);
                    const when = left ? `The first chapter comes after ${plural(left, 'more message')}.` : 'The first chapter is due now.';
                    empty.el.querySelector('p').textContent = `Sigma Book files old messages into chapters, binds old chapters into arcs and presses old arcs into volumes. Each summary stands in the prompt where its messages were, and those messages are hidden from it. ${when}`;
                    place(empty.el);
                }
            }

            // ---- verbs: one at a time, each ending in a re-read
            async function run(fn, failWord) {
                if (busy || !chatId) return;
                const id = encodeURIComponent(chatId);
                busy = true;
                if (state && !state.error) paint();
                try { await fn(id); } catch (e) {
                    CoreAPI.showToast(`${failWord}: ${e.message}`, 'error');
                } finally {
                    busy = false;
                }
                await reload();
            }
            const queue = (action, failWord) => run(async (id) => { await call(`/chats/${id}/run`, 'POST', { action }); }, failWord);

            auto.addEventListener('change', () => {
                const paused = !auto.checked;
                return run((id) => call(`/chats/${id}`, 'PUT', { paused }), 'Could not change it');
            });

            const verbs = {
                chapter: () => queue('chapter', 'Could not file a chapter'),
                all: () => queue('all', 'Could not file'),
                arc: () => queue('arc', 'Could not bind an arc'),
                volume: () => queue('volume', 'Could not press a volume'),
                retry: () => {
                    const c = state?.counts;
                    if (!c) return undefined;
                    return queue(c.chapterDue || c.arcDue || c.volumeDue ? 'all' : 'chapter', 'Could not retry');
                },
                preview: () => openPreview(),
                resync: () => run(async (id) => {
                    const out = await call(`/chats/${id}/resync`, 'POST', {});
                    CoreAPI.showToast(`Resynced: ${plural(out.hidden, 'message')} hidden, ${plural(out.unhidden, 'message')} shown`, 'info');
                }, 'Could not resync'),
                rebuild: () => run(async (id) => {
                    const ok = await CoreAPI.showConfirm({
                        title: 'Rebuild the books?',
                        message: 'Every entry is deleted and its messages show again, then Sigma Book files the chat from its first message, a model call for every chapter. Your edits to entries are lost.',
                        confirmLabel: 'Rebuild',
                        icon: 'fa-solid fa-hammer',
                    });
                    if (ok === true) await call(`/chats/${id}/run`, 'POST', { action: 'rebuild' });
                }, 'Could not rebuild'),
                wipe: () => run(async (id) => {
                    const ok = await CoreAPI.showConfirm({
                        title: 'Wipe the books?',
                        message: 'Every entry of this chat is deleted and every filed message shows again. Nothing is filed again until you ask or new messages arrive.',
                        confirmLabel: 'Wipe',
                        danger: true,
                        icon: 'fa-solid fa-eraser',
                    });
                    if (ok === true) await call(`/chats/${id}/wipe`, 'POST', {});
                }, 'Could not wipe'),
            };

            // ---- an entry's own verbs
            const entryById = (id) => state?.entries?.find(e => e.id === id);
            const entryVerbs = {
                edit: (node, e) => {
                    drafts.set(draftKey(e.id), { title: e.title, content: e.content, ver: entryVer(e) });
                    fillEntryBody(node, e, { readOnly: false, editing: true });
                    node.open = true;
                    node.querySelector('[data-sbk-edit="content"]')?.focus();
                    return undefined;
                },
                cancel: (node, e) => {
                    drafts.delete(draftKey(e.id));
                    fillEntryBody(node, e, { readOnly: false, editing: false });
                    node.dataset.ver = entryVer(e);
                    return undefined;
                },
                save: (node, e) => run(async (id) => {
                    const draft = drafts.get(draftKey(e.id));
                    if (!draft) return;
                    if (!draft.content.trim()) throw new Error('the text cannot be empty');
                    await call(`/chats/${id}/entries/${encodeURIComponent(e.id)}`, 'PUT', { title: draft.title, content: draft.content });
                    drafts.delete(draftKey(e.id));
                    node.dataset.editing = '';
                    node.dataset.ver = '';
                }, 'Could not save the entry'),
                regen: (node, e) => run(async (id) => {
                    await call(`/chats/${id}/entries/${encodeURIComponent(e.id)}/regenerate`, 'POST', {});
                }, 'Could not write it again'),
                delete: (node, e) => run(async (id) => {
                    const ok = await CoreAPI.showConfirm({
                        title: `Delete ${TIER_NAMES[e.tier].toLowerCase()} ${e.number}?`,
                        message: e.tier === TIERS.chapter
                            ? 'The entry is deleted and the messages it covers show in the prompt again.'
                            : `The entry is deleted and the ${e.tier === TIERS.arc ? 'chapters' : 'arcs'} it binds are free again.`,
                        confirmLabel: 'Delete',
                        danger: true,
                        icon: 'fa-solid fa-trash',
                    });
                    if (ok === true) {
                        drafts.delete(draftKey(e.id));
                        await call(`/chats/${id}/entries/${encodeURIComponent(e.id)}`, 'DELETE');
                    }
                }, 'Could not delete the entry'),
            };

            root.addEventListener('click', (ev) => {
                const entryVerb = ev.target.closest('[data-sbk-entry]');
                if (entryVerb) {
                    const node = entryVerb.closest('[data-sbk-id]');
                    const e = node && entryById(node.dataset.sbkId);
                    if (e) void entryVerbs[entryVerb.dataset.sbkEntry]?.(node, e);
                    return;
                }
                const name = ev.target.closest('[data-sbk]')?.dataset.sbk;
                if (name && verbs[name]) void verbs[name]();
            });
            // typing in an editor only keeps the draft; nothing repaints under the cursor
            root.addEventListener('input', (ev) => {
                const field = ev.target.closest?.('[data-sbk-edit]');
                const node = field?.closest('[data-sbk-id]');
                const draft = node && drafts.get(draftKey(node.dataset.sbkId));
                if (draft) draft[field.dataset.sbkEdit] = field.value;
            });

            return { show, rest, reload, reloadSoon, chatId: () => chatId, isOpen: follow.isOpen };
        }

        // ---- the prompt preview: a dry run, in a dialog
        const preview = ctx.ui.dialog({ id: 'preview', label: 'Prompt preview', icon: 'fa-eye', size: true, min: { w: 320, h: 260 } });
        function openPreview() {
            const chatId = view?.chatId();
            if (!chatId) return;
            const body = preview.open();
            const root = document.createElement('div');
            root.className = 'sbk-preview';
            root.innerHTML = `
                <div class="cl-seg sbk-preview-seg" role="group" aria-label="Which entry to preview">
                    ${KINDS.map((k, i) => `<button type="button" class="cl-seg-btn${i === 0 ? ' active' : ''}" data-sbk-kind="${k}">${esc(TIER_NAMES[i + 1])}</button>`).join('')}
                </div>
                <div class="sbk-preview-out" data-sbk-preview-out></div>`;
            body.innerHTML = '';
            body.appendChild(root);
            const out = root.querySelector('[data-sbk-preview-out]');
            let token = 0;
            const load = async (kind) => {
                const mine = ++token;
                out.innerHTML = '<p class="cl-cwin-dim">Reading the prompt...</p>';
                let html;
                try {
                    const got = await call(`/chats/${encodeURIComponent(chatId)}/dry-run?kind=${kind}`);
                    html = `<p class="cl-cwin-dim">This is what a filing would send for the next ${esc(kind)}; no model was called. About ${fmt(got.targetTokens)} tokens are asked for.</p>${got.messages.map(m => `
                        <details class="cl-cwin-fold" open>
                            <summary class="cl-cwin-fold-summary"><i class="fa-solid fa-chevron-right" aria-hidden="true"></i><span>${esc(m.role)}</span></summary>
                            <div class="cl-cwin-fold-body"><pre class="sbk-prompt">${esc(m.content)}</pre></div>
                        </details>`).join('')}`;
                } catch (e) {
                    html = `<p class="cl-cwin-dim">${esc(e.message)}</p>`;
                }
                if (mine === token) out.innerHTML = html;
            };
            root.addEventListener('click', (ev) => {
                const btn = ev.target.closest('[data-sbk-kind]');
                if (!btn) return;
                for (const b of root.querySelectorAll('[data-sbk-kind]')) b.classList.toggle('active', b === btn);
                void load(btn.dataset.sbkKind);
            });
            void load('chapter');
        }

        // ---- settings
        ctx.ui.addSettingsSection((el) => {
            const range = (key) => `min="${SETTING_LIMITS[key][0]}" max="${SETTING_LIMITS[key][1]}"`;
            const num = (key, label, hint, step = 1) => `
                <div class="settings-row">
                    <label>${esc(label)}</label>
                    <div class="settings-input-group u-row">
                        <input type="number" class="glass-input settings-input-sm sbk-count" data-sbk-num="${key}" ${range(key)} step="${step}" value="${esc(setting(key))}">
                        ${hint ? `<span class="settings-hint u-m-0">${esc(hint)}</span>` : ''}
                    </div>
                </div>`;
            const flag = (key, label, hint) => `
                <div class="settings-row">
                    <label>
                        <input type="checkbox" class="cl-switch-input" data-sbk-flag="${key}"${ctx.settings.get(key) === true ? ' checked' : ''}><span class="cl-switch" aria-hidden="true"></span>
                        <span>${esc(label)}</span>
                    </label>
                    ${hint ? `<span class="settings-hint">${esc(hint)}</span>` : ''}
                </div>`;
            const choice = (key, label, options, hint) => `
                <div class="settings-row">
                    <label>${esc(label)}</label>
                    <select class="cl-select-fluid" data-sbk-choice="${key}">${options.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join('')}</select>
                    ${hint ? `<span class="settings-hint">${esc(hint)}</span>` : ''}
                </div>`;
            const prompt = (key, label) => `
                <div class="settings-row">
                    <label>${esc(label)}</label>
                    <textarea class="glass-input sbk-prompt-field" rows="4" maxlength="${TEXT_MAX}" data-sbk-text="${key}" placeholder="The built-in prompt is used while this is empty."></textarea>
                </div>`;
            el.innerHTML = `
                <div class="settings-group-title sbk-group">Writing</div>
                <span class="settings-hint sbk-group-hint">Sigma Book's model calls, for every chat.</span>
                <div class="settings-row">
                    <label>Connection</label>
                    <select class="cl-select-fluid" data-sbk-profile><option value="">The one the chat uses</option></select>
                    <span class="settings-hint cl-hidden" data-sbk-profile-gone>The connection picked here was deleted, so the one the chat uses runs instead.</span>
                </div>
                ${flag('auto', 'File automatically after messages', 'Off: Sigma Book files only when you press a verb in a chat\'s Sigma Book window. Each chat has its own switch there too.')}
                ${num('temperature', 'Temperature', '', 0.1)}
                ${flag('jsonMode', 'Ask the connection for JSON', 'Some hosts refuse this; leave it off unless answers keep coming back as prose.')}
                ${num('retries', 'Retries', 'When an answer is not the JSON asked for')}
                ${choice('voice', 'Voice', [['none', 'None'], ['assistant', 'Same as Chat Assistant']], 'None: summaries are written plainly. Same as Chat Assistant: written in the voice of the character chosen as the Chat Assistant\'s Personality (none chosen means plain). It costs that card\'s size in tokens on every filing.')}
                <div class="settings-group-title sbk-group">Chapters</div>
                <span class="settings-hint sbk-group-hint">Oldest messages first. The newest ones are never filed, so the prompt still holds them.</span>
                ${num('lag', 'Newest messages never filed', 'Messages the prompt reads, counted from the newest')}
                ${num('window', 'Messages per chapter', '')}
                ${choice('chapterStyle', 'Chapter style', [['summary', 'Summary'], ['synopsis', 'Synopsis'], ['summarize', 'Structured'], ['minimal', 'Minimal']], 'Summary: story beats in prose. Synopsis: a long structured log. Structured: headed bullets. Minimal: only what changes the story.')}
                ${num('chapterTarget', 'Length, % of the source', 'About; tokens are counted at four characters each')}
                ${num('previous', 'Earlier summaries shown as context', 'How many, when Sigma Book files a chapter; 0 shows none')}
                <div class="settings-group-title sbk-group">Arcs</div>
                <span class="settings-hint sbk-group-hint">Sigma Book binds old chapters into an arc, oldest first.</span>
                ${num('arcAfter', 'Chapters per arc', '')}
                ${num('arcLag', 'Newest chapters never bound', '')}
                ${num('arcTarget', 'Length, % of the chapters', '')}
                <div class="settings-group-title sbk-group">Volumes</div>
                <span class="settings-hint sbk-group-hint">Off by default: a volume presses old arcs into one entry.</span>
                ${flag('volumes', 'Press arcs into volumes', '')}
                ${num('volumeAfter', 'Arcs per volume', '')}
                ${num('volumeLag', 'Newest arcs never pressed', '')}
                ${num('volumeTarget', 'Length, % of the arcs', '')}
                <div class="settings-group-title sbk-group">Placement</div>
                <span class="settings-hint sbk-group-hint">The books sit right before the chat history, where the filed messages were.</span>
                ${choice('placement', 'Where it goes in the prompt', [['pre_history', 'Before the conversation'], ['none', 'Only where a preset writes {{sigma_book}}']], '')}
                ${choice('role', 'Role of the placed text', [['assistant', 'Assistant'], ['system', 'System'], ['user', 'User']], 'Assistant reads as part of the story; System reads as an instruction.')}
                <div class="settings-group-title sbk-group">Prompts</div>
                <span class="settings-hint sbk-group-hint">Your own prompt replaces the built-in one for that kind of entry. It must ask for the same JSON (title, content, keywords, short_comment); {{TARGET_DIRECTIVE}}, {{target_words}}, {{target_tokens}}, {{target_percent}}, {{opener}} and {{short_comment_rules}} are filled in.</span>
                ${prompt('chapterPrompt', 'Chapter prompt')}
                ${prompt('arcPrompt', 'Arc prompt')}
                ${prompt('volumePrompt', 'Volume prompt')}`;
            for (const input of el.querySelectorAll('[data-sbk-num]')) {
                input.addEventListener('change', () => {
                    const key = input.dataset.sbkNum;
                    const v = settingNumber(key, input.value, ctx.settings.defaults[key]);
                    input.value = String(v);
                    ctx.settings.set(key, v);
                });
            }
            for (const input of el.querySelectorAll('[data-sbk-flag]')) {
                input.addEventListener('change', () => ctx.settings.set(input.dataset.sbkFlag, input.checked));
            }
            for (const select of el.querySelectorAll('[data-sbk-choice]')) {
                const key = select.dataset.sbkChoice;
                select.value = settingChoice(key, ctx.settings.get(key), ctx.settings.defaults[key]);
                select.addEventListener('change', () => ctx.settings.set(key, select.value));
                CoreAPI.initCustomSelect?.(select);
            }
            for (const area of el.querySelectorAll('[data-sbk-text]')) {
                const key = area.dataset.sbkText;
                area.value = String(ctx.settings.get(key) ?? '');
                area.addEventListener('change', () => ctx.settings.set(key, area.value.slice(0, TEXT_MAX)));
            }
            // a pick deleted since shows the chats' own connection, which the server runs instead, and says why
            void ctx.ui.connectionSelect(el.querySelector('[data-sbk-profile]')).then(({ gone }) => el.querySelector('[data-sbk-profile-gone]')?.classList.toggle('cl-hidden', !gone));
        });
    },
};
