<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Sigma Book

A Project Σ extension. Sigma Book files the old messages of a chat into **chapters** (a summary of a
window of messages), binds old chapters into **arcs** and, if you switch volumes on, presses old arcs into
**volumes**. Each summary sits in the prompt where the messages it covers used to be, and those messages are hidden
from the prompt, so the story keeps its order and a long chat fits. A port of AMousePad's
[LumiBooks](https://github.com/AMousePad/LumiBooks) for Lumiverse (2.0.1), the Books part of it.

## Use it

1. Switch Sigma Book on in Settings > Extensions and pick a connection for it (or leave it empty: it uses the
   chat's own).
2. Chat. Once the chat holds more than the **lag** (40) plus a **window** (20) of messages the prompt reads, Sigma Book
   files the oldest 20 as chapter 1. It works in the background with no tab open; the bell shows its job.
3. Open the **Sigma Book** window in a chat (the book icon). It shows how much is filed, what is ready, every
   chapter, arc and volume (open one to read, edit, write it again or delete it), and a **Preview prompt** that
   shows the exact messages a filing would send without calling a model.

Numbers: the newest `lag` messages are never filed; a chapter takes `window` messages; `arcAfter` chapters make an
arc (the newest `arcLag` chapters are never bound); with volumes on, `volumeAfter` arcs make a volume. Token counts
are about a quarter of the characters, because no tokenizer reaches an extension, so the window says "about".

When a filing fails (the connection is down, or the model doesn't answer the JSON asked for), the window says why,
and automation leaves that chat alone for 10 minutes so a broken connection isn't asked again on every message.
**Retry** and the other buttons work at once. One automatic job files at most five entries, so an old long chat
catches up a few entries per message; **File all** files everything that is due at once.

`{{sigma_book}}` in a preset writes the placed books wherever you like (set Placement to "Only where a preset writes
{{sigma_book}}" to stop the automatic block).

## What it reads, writes and sends

- **Reads:** the chat's messages (their text, and the speaker names the prompt uses) and its own entries.
- **Writes:** its two tables (`x_sigma_book_entries`, `x_sigma_book_chats`, both declared for LAN Sync), and
  `extra['sigma-book']` and `extra.hidden` on every message it has filed. Deleting an entry, wiping the books or
  Resync visibility clears them again where they no longer belong.
- **Sends:** the covered messages (and the earlier summaries, as context) to the connection you pick, as the user
  message of a filing call, fenced as quoted text. Nothing leaves Sigma otherwise.

## Differences from LumiBooks

- Summaries live in this extension's own table and are placed by a prompt block right before the chat history, not
  as world-book entries. Because the covered messages are always the oldest and hidden, that is where they were.
- Token windows and lags, the tiers above volume (series … universe), accept/discard previews, regex passes over
  summaries, "release to lorebook", import/export, profiles, lessons and the original's mascot picture are not here.
- Tokens are estimated (`ceil(characters / 4)`).
- The original's librarian persona is not carried over. Summaries are plain unless you pick a **Voice** (below); each entry keeps a one-line comment, shown in the window and never placed in the prompt.

## Voice

Settings > Sigma Book > Writing > **Voice**. **None** (the default) writes summaries plainly. **Same as Chat
Assistant** writes them in the voice of the character you picked as the Chat Assistant's Personality (pick it in the
Assistant; none picked means plain). The card's description, personality and example dialogue are put in the
summary prompt as quoted text about how that character sounds, so it **costs that card's size in tokens on every
filing**. The summary rules and the JSON shape still win over the voice, and a chat whose own character is the
Personality gets no voice. The Preview prompt shows the voice block when it applies.

Your own prompts can use `{{opener}}` and `{{short_comment_rules}}` (the older `{{memoria_opener}}` and
`{{memoria_short_comment_rules}}` still work).

## Before you switch it off

The messages Sigma Book filed stay hidden when Sigma Book is switched off or removed, but the books stop reaching the
prompt, so the model loses that part of the story. First open the Sigma Book window in each filed chat and use
**Maintenance > Wipe books**: it shows every filed message again and deletes the books.

A branch keeps the books that end before the branch point. A chapter the branch cuts through is dropped (its
messages show again), and so is a chapter whose messages were deleted after it was filed.

## Coexistence

The bundled **Memory** extension also summarizes a chat and places its summary in the prompt. Switch Memory off for
chats Sigma Book files, or both summarize the same messages.

## Next steps

The Codex (agent-kept character, world and timeline records; needs a lorebook candidates door and a JSON-mode agent,
since `ctx.llm` has no tool calling), tiers above volume, token-unit lags and windows, accept/discard previews, regex
script passes, "release to lorebook", summary import/export, root/rebase across chats, profiles, lessons and the
mascot picture, live stream watching.

## Development

    node --test test/books.test.mjs test/kit.test.mjs

The kit test boots a throwaway Sigma (`tools/extension-kit` of a Project Σ checkout; set `SIGMA_DIR` if it is not
the sibling `ProjectSigma-main`) with a loopback model. `node dev/shots.mjs` draws the window in headless Chromium.

## Licence

AGPL-3.0-only, see [LICENSE](LICENSE). Parts adapted from Project Σ's bundled Memory extension (MIT) are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Credits

LumiBooks by AMousePad, <https://github.com/AMousePad/LumiBooks>, AGPL-3.0-only. The prompts
come from it. This extension is not affiliated with LumiBooks or its author.
