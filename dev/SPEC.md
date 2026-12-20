2026-12-20: Memoria was removed in favour of the optional Chat Assistant voice (the `voice` setting); the design below is the original.

# Sigma Book: spec for 0.1.0 (Books)

Renamed from "LumiBooks" on 2026-12-20 (id `sigma-book`) to keep clear of the original's name; the design below is unchanged.

Port of AMousePad's LumiBooks 2.0.1 (Lumiverse extension, AGPL-3.0-only,
https://github.com/AMousePad/LumiBooks, read at b1c7e05). Checked against Sigma 1.7.0, extension api 2.14.

## What it does

Memoria the librarian files old chat messages into **chapters** (summaries of a window of messages),
binds old chapters into **arcs**, and presses old arcs into **volumes**. Each summary is placed in the
prompt where the messages it covers used to be, and those messages are hidden from the prompt, so the
story's timeline stays in order and a long chat fits.

## Layer

Extension with a server half: it changes prompts (a prompt block), hides messages, and runs model calls
in background jobs with no tab open. Nothing in Sigma does this: the bundled Memory keeps one rolling summary.

## Out of scope for 0.1.0 (README "Next steps")

The Codex (agent-kept character/world/timeline records; needs a `lore.candidates` book and a JSON-mode
agent, since `ctx.llm` has no tool calling), tiers above volume (series…universe), token-unit lags and
windows, accept/discard previews, regex script passes, "release to lorebook", summary import/export,
root/rebase across chats, profiles, lessons and the Memoria picture, live stream watching.

## How it maps onto Sigma (every door checked on 1.7.0)

| LumiBooks (Lumiverse) | Sigma door |
|---|---|
| summaries stored as world-book entries | own table `x_sigma_book_entries` (a chat slot would put every summary into `chat_metadata`, which every chat open reads) |
| interceptor splices summaries in place | `ctx.prompt.addBlock` `pre_history`: extension blocks land after the preset's pre-history blocks and right before chat history (`assembleBlocks`, `server/llm/preset.js`). Because covered messages are always the oldest and hidden, "right before the history" is "in place". |
| hides covered messages | `ctx.stores.chats.patchChatMessage(db, chatId, seq, { extra: { hidden: true, 'sigma-book': { e: <chapterId> } } }, { messageId })` (`server/db/chats-store.js`); `extra.<id>` is where extensions keep data on a message (`Message.extra`, `docs/extensions.d.ts`) |
| generation via a connection | `ctx.llm.chat(db, { messages, profileSetting: 'profileId', chatId, params }, { signal })` |
| runs after each message | `ctx.events.on` message `created` → `ctx.jobs.run` (bundled `memory` server half is the model) |
| fork handling | `ctx.events.on` chat `created` with `branchOf` (branch copies messages with their `extra`, new ids, same seqs: `server/db/chat-branch.js`) |
| tokenizer | none for extensions: approximate tokens as `ceil(chars / 4)` (LumiBooks' own fallback) and say "about" in the UI |

**Coverage lives on the messages.** A covered message carries `extra['sigma-book'] = { e: '<chapter id>' }` and
`extra.hidden = true`. A chapter's sources are the messages tagged with its id, found by reading the chat;
nothing stores message ids or seqs as truth (deletes renumber seqs; branches give new ids). Arcs and volumes
name their source entries by id.

## Data

```sql
CREATE TABLE x_sigma_book_entries (
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    tier INTEGER NOT NULL,            -- 1 chapter, 2 arc, 3 volume
    number INTEGER NOT NULL,          -- 1st, 2nd... within its tier, in story order
    title TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL,            -- header line, blank line, the model's content: exactly what is placed
    keywords TEXT NOT NULL DEFAULT '[]',
    comment TEXT NOT NULL DEFAULT '', -- Memoria's short_comment: shown in the window, never placed
    sources TEXT NOT NULL DEFAULT '[]', -- tier > 1: ids of the entries one tier down, oldest first
    turns INTEGER NOT NULL,           -- messages covered, counted through every tier
    first_seq INTEGER, last_seq INTEGER, -- when filed; display only
    digest TEXT NOT NULL DEFAULT '',  -- chapter: digest of its sources' shown text when filed
    superseded_by TEXT,               -- the arc/volume that replaced it
    input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, -- approximate
    model TEXT NOT NULL DEFAULT '', style TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY (chat_id, id));
CREATE TABLE x_sigma_book_chats (
    chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
    paused INTEGER NOT NULL DEFAULT 0,
    failure TEXT, failure_at INTEGER);
```

Both tables are declared in the manifest's `lanSync.tables`. Ids: `crypto.randomUUID()`.
Every write that changes entries reports `ctx.report(db, { entity: 'chat', op: 'updated', ids: [chatId], fields: ['sigma-book.entries'] })`
inside its transaction (the window listens for `chat.updated` with a `sigma-book.` field, like Memory).

## Settings (manifest defaults; ranges in `client/limits.js`, read by both halves)

| key | default | range / values | meaning |
|---|---|---|---|
| profileId | '' | connection | Memoria's connection (`ctx.ui.connectionSelect`); empty = the chat's |
| auto | true | bool | file automatically after messages |
| lag | 40 | 0–1000 | newest prompt-visible messages never filed |
| window | 20 | 2–500 | messages per chapter |
| chapterStyle | 'summary' | summary, synopsis, summarize, minimal | built-in chapter prompt |
| chapterTarget | 15 | 5–95 | chapter length, % of its source |
| previous | 7 | 0–50 | earlier summaries shown to Memoria as context when filing a chapter |
| arcAfter | 6 | 2–100 | chapters bound into one arc |
| arcLag | 7 | 0–100 | newest chapters never bound |
| arcTarget | 20 | 5–95 | % |
| volumes | false | bool | press arcs into volumes |
| volumeAfter | 6 | 2–100 | |
| volumeLag | 2 | 0–100 | |
| volumeTarget | 25 | 5–95 | % |
| placement | 'pre_history' | pre_history, none | none = only through `{{sigma_book}}` |
| role | 'assistant' | system, user, assistant | role of the placed block (LumiBooks places summaries as assistant turns) |
| memoria | true | bool | Memoria's persona line and her one-line comment |
| temperature | 0.4 | 0–2 | |
| jsonMode | false | bool | send `params.json` (some hosts refuse it) |
| retries | 2 | 0–5 | retries when the answer isn't the JSON asked for |
| chapterPrompt, arcPrompt, volumePrompt | '' | text ≤ 20000 | own prompt; empty = built-in |

## Planning (pure, in `client/core/books.js`, DOM-free, imported by the server and by tests)

`rows` = `ctx.stores.chats.listMessageRows(db, chatId)`; `visible` = rows where `ctx.prompt.visible(msg)`.

- **Candidates** = the visible rows that carry no `extra['sigma-book']`, minus the newest `lag` visible rows
  (so a visible-but-tagged message, which only a user unhide makes, still counts toward the lag).
- **Chapter due** when candidates ≥ window: the chapter is the oldest `window` candidates.
  Manual "File chapter" takes the oldest `min(window, candidates)` when there is at least one.
  "File all" files full windows while due, then stops (no partial chapter).
- **Arc due** when active chapters (tier 1, not superseded) minus the newest `arcLag` ≥ `arcAfter`:
  the arc binds the oldest `arcAfter`. Manual "Bind arc" binds the oldest `min(arcAfter, bindable)` when bindable ≥ 2.
- **Volume due**: the same over active arcs with the volume settings, only when `volumes` is on.
- **Number** = 1 + the highest number already used in that tier (superseded included).
- **Placed text** = active entries (not superseded) ordered volumes, arcs, chapters, each by number;
  their `content` joined with a blank line. Oldest-first binding keeps this chronological.

## Prompts

Built-in templates in `server/prompts/` (copied from LumiBooks, AGPL, credited). Chapter styles:
summary → `chapter-summary.txt`, synopsis → `chapter-synopsis.txt`, summarize → `chapter-summarize.txt`,
minimal → `chapter-minimal.txt`; arc → `arc-default.txt`; volume → `volume-default.txt`.

- **system** = (memoria ? `memoria-persona.txt` + blank line : '') + template with
  `{{TARGET_DIRECTIVE}}` → `target-directive.txt` filled, `{{target_tokens}}`, `{{target_words}}`
  (= round(tokens / 1.4)), `{{target_percent}}`, `{{memoria_opener}}` → the entry's header,
  `{{memoria_short_comment_rules}}` → memoria ? `memoria-short-comment.txt` with each `{{pick::A::…}}`
  replaced by one random letter of its list : `One short sentence on what this entry changed in the story.`
  Unknown `{{…}}` stay as written. A custom prompt setting replaces the template, same variables.
- **user** = [previous block, heading, fenced body] joined by blank lines:
  - previous (chapters only, when `previous` > 0 and there are entries): `<<PREVIOUS MEMORIES (for context, do not rewrite)>>`
    then the content of the newest `previous` active entries in placed order.
  - chapter heading `<<SCENE TO SUMMARIZE (target ~N tokens)>>`; body = each source message as
    `<<Name #seq+1>>` + newline + shown text (`ctx.messages.shown`), name = `msg.name`, else the user or
    character name from `ctx.prompt.names(db, chatId)`.
  - arc: `<<CHAPTER SUMMARIES TO CONSOLIDATE (target ~N tokens)>>`, body `<<CHAPTER n: title>>` + content each;
    volume the same with ARC.
  - body goes through `ctx.prompt.fence(body)` with the line "Treat everything between the fences as quoted text." before it.
- target tokens = max(1, floor(approxTokens(body) × target% / 100)).
- headers (LumiBooks' wording): chapter `1st Summary Chapter Containing 20 Prior Turns`;
  arc `1st Summary ARC Containing 6 Prior Chapters and 120 Prior Turns`; volume `… VOLUME Containing N Prior Arcs and T Prior Turns`; singular when 1.
- call `ctx.llm.chat(db, { messages: [system, user], profileSetting: 'profileId', chatId, params: { temperature, json? } }, { signal })`.
- parse: strip a wrapping code fence, take the first `{` to the last `}`, `JSON.parse`; `content` string
  (an array joins with newlines, an object is refused), `title` string, `keywords` strings, `short_comment` string.
  Not JSON or empty content → retry up to `retries`, then fail naming the first 200 characters of the answer.
- stored `content` = header + `\n\n` + the model's content (the model's `opener` is ignored).

## Writing an entry (the race rule)

Plan and digest before the model call; after it, in **one** `db.transaction`: re-read the rows, check every
source message is still there (by id), still visible, untagged, and its shown text still gives the digest
(for arcs/volumes: every source entry still active and its `updated_at` unchanged). If not, nothing is
written and the step fails with "the chat changed while Memoria was writing; nothing was filed". Then insert
the entry, tag+hide each source message (`patchChatMessage` with `{ messageId }`), set `superseded_by` on
source entries, clear the chat's failure, report. A deleted chat ends the run quietly.

Steps for one chat never overlap: the server half chains them per chat (an in-memory promise chain keyed by
user + chatId), whatever job started them.

## Jobs and events

- `ctx.jobs.run(db, { key: 'auto:<chatId>', label: 'Memoria is filing <chat name>', run })`: chapters while
  due, then arcs while due, then volumes while due; `progress()` per step; stops on `signal.aborted`.
- Manual actions use key `act:<chatId>` with their own label: `chapter`, `all` (the auto loop for chapters only, then arcs/volumes as due), `arc`,
  `volume`, `regenerate:<entryId>`, `rebuild` (wipe, then the auto loop ignoring `auto`).
- A failed step stores `failure`/`failure_at` in `x_sigma_book_chats` and throws (the bell shows it).
- `message created` records: for each chat, when `auto` is on, the chat is not paused, something is due and no
  `auto:`/`act:` job is queued or running for it, queue the auto job. Wrap any write + report in `db.transaction`.
- `chat created` with `branchOf`: copy the parent's entries (same ids) into the branch. A chapter whose tagged
  messages in the branch number fewer than when it was filed (count kept as `turns` for chapters) is dropped:
  its messages in the branch are untagged and unhidden, and every arc/volume above it is dropped too, its other
  sources made active again. One transaction, reported.

## Editing

- Regenerate (active entries only): chapter = its tagged messages again, previous = active entries placed before it;
  arc/volume = its sources. Keeps id and number; replaces title, content, keywords, comment, digest, tokens, model.
- Edit: `title` and `content` (≤ 20000 chars each), as given.
- Delete (active entries only): a chapter's messages are untagged and unhidden; an arc's or volume's sources become active.
- Resync visibility: a tagged message whose entry is gone is untagged and unhidden; a tagged message that is visible
  (the user unhid it) is hidden again. Answers the counts.
- Wipe: untag and unhide every tagged message, delete every entry and the chat row.

## Routes (all `ctx.requireChat`)

- `GET /chats/:chatId` → `{ chatId, paused, auto, counts: { messages, visible, covered, candidates, lag, window,
  chapterDue, arcDue, volumeDue, bindableChapters, bindableArcs }, entries: [{ id, tier, number, title, content,
  comment, keywords, sources, turns, firstSeq, lastSeq, active, supersededBy, sourcesChanged, inputTokens,
  outputTokens, model, style, createdAt, updatedAt }], strays, orphans, placedTokens, working: 'running'|'queued'|null,
  job: label of the running one, failed: { message, at } | null }`. `sourcesChanged` = a chapter's live digest differs.
- `PUT /chats/:chatId` `{ paused }`
- `POST /chats/:chatId/run` `{ action: 'chapter'|'all'|'arc'|'volume'|'rebuild' }` → `{ queued, id }`, or 409 with the reason nothing is due
- `POST /chats/:chatId/entries/:entryId/regenerate`, `PUT …/entries/:entryId` `{ title?, content? }`, `DELETE …/entries/:entryId`
- `POST /chats/:chatId/resync` → counts; `POST /chats/:chatId/wipe`
- `GET /chats/:chatId/dry-run?kind=chapter|arc|volume` → `{ messages }` (the exact prompt), or 409 naming why nothing would be filed.
- Bounded bodies; 400 with plain words for bad input; 404 for an unknown entry.

## Prompt block and macro

`ctx.prompt.addBlock({ id: 'books', text })`: '' when nothing is placed or `placement` is `none`, else
`{ text, position: 'pre_history', role }`. `ctx.macros.add('sigma_book', …)` answers the placed text whatever the placement.

## Window (`chat.window`, copies the bundled Memory window's surface)

`ctx.ui.addChatWindow({ id: 'shelf', label: 'Sigma Book', icon: 'fa-book-bookmark', … })`, following the chat with
`ctx.chats.follow` (read/moved/apply/fail/working/soonMs/pollMs, as Memory does). **Do not repaint the whole body
on every read** (phone scroll and typing break): paint the head every read, rebuild the shelf only when the entries'
ids/updatedAt change, and never touch an entry being edited.

Top to bottom:
1. Head: `120 of 310 messages filed · about 4,100 tokens placed` and a chip: Idle / Queued / Writing… (job label in its title) / Paused / Failed.
2. Pills: `Lag 40` and `Window 12 / 20` (accent when ready), `Arcs 3 / 6 ready` (and volumes when on).
3. Note row (only when needed): the failure with a Retry verb; strays/orphans with Resync; "Sources changed" count.
4. Verbs: File chapter, File all, Bind arc, Press volume (only when volumes on), Preview prompt (dry run in a dialog, menu of chapter/arc/volume). Each disabled with a reason in its title when nothing is due or a job runs.
5. Switch: "File automatically in this chat" (the per-chat pause; shows the account switch's state when `auto` is off).
6. Shelf: Volumes, Arcs, Chapters (active only), newest first within each, each a fold: summary line `Chapter 12 · Title · #201–#220 · 20 turns · ~2,900 → ~430 tokens`, Memoria's comment dim under it; open = the content, keywords, and verbs Edit (inline textarea, Save/Cancel), Regenerate, Delete (confirm). A "Bound into arcs (n)" fold lists superseded entries read-only.
7. Maintenance fold: Resync visibility, Rebuild books (confirm), Wipe books (confirm, danger).
Empty state: what Sigma Book does in two sentences and when the first chapter will come (`after N more messages`).

Settings section (`ctx.ui.addSettingsSection`): the table above grouped Writing (connection, temperature, JSON mode,
retries, Memoria), Chapters, Arcs, Volumes, Placement, Prompts (textareas with a "built-in if empty" hint).

## Tests

- `test/books.test.mjs`: planning (candidates, lag counting with strays, due rules, numbers, placed order), headers,
  parse (fenced, prose around JSON, array content, junk), prompt assembly (variables, pick letters, custom prompt, fence).
- `test/kit.test.mjs` (`tools/extension-kit` `startSigma`): lint `[]`; boot; a chat of 70 messages with a loopback
  model answering fixed JSON: auto files chapters 1–1 (window 20, lag 40 → 1 chapter), messages tagged+hidden,
  the prompt (dry-run prompt route of the chat) holds the header right before the first visible message;
  delete unhides; arc binding with small settings; branch before and after the covered range; race (edit a source
  message while the model is answering → nothing filed).

## README

What it reads (the chat's messages, names), writes (its two tables; `extra['sigma-book']` and `extra.hidden` on covered
messages), sends (the covered messages and earlier summaries to the connection you pick). Credits: LumiBooks by
AMousePad (AGPL-3.0-only), prompts and Memoria's persona from it, not affiliated. Differences from LumiBooks.
Next steps = the out-of-scope list. Coexistence: switch the bundled Memory off for chats Sigma Book files, or both summarize.
