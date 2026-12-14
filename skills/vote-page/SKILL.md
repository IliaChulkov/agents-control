---
name: vote-page
description: Build a local HTML page for a vote on a list of items. Each item has decision buttons (by default 👍 Do it / 👎 Skip it / 💬 Discuss / ⏳ Later, an item can have its own options) and a comment field. On top there are search, filters, counters and an export to JSON that the user sends back into the chat. Use when the user writes "/vote-page", "make a page to vote on", "let me vote on the items", "make a questionnaire", "I want to mark what we do and what we do not", or when by the rule `~/.claude/rules/vote-page.md` there are too many questions for the user to ask in the chat. Also use it to handle a JSON answer sent from such a page.
---

# /vote-page - a page for votes and answers

The main path is the local agents-control service (`~/.agents-control/bin/agc`): the page lives in its UI, and the answer comes to the agent with no JSON copying. The fallback offline path is the builder `~/.claude/skills/vote-page/scripts/build.py` and the template `~/.claude/skills/vote-page/assets/template.html`: a self-contained HTML file that needs no network and opens from a file.

## When to make it

- The user directly asks for a page - always make it.
- By yourself - only by the rule `~/.claude/rules/vote-page.md`, when it is installed (it is one of the optional style rules): there are many questions or items to decide (about 6 or more). If there are few items, ask in the chat or through AskUserQuestion.

## Step 1. Collect the items into JSON

Write `<name>.vote.json` (UTF-8):

```json
{
  "title": "Shop API review",
  "source": ".claude/tasks/review.md",
  "intro": "Mark what we take into work. You can leave a comment with any decision",
  "items": [
    {"id": "S3", "section": "Security", "group": "API", "title": "Order export includes customer emails",
     "body": "Remove email addresses from the CSV in `src/orders/export.ts:42`.",
     "tags": [{"text": "high", "tone": "high"}, {"text": "S", "tone": "muted"}]}
  ]
}
```

Fields:
- `title` - required. `source` - where the items come from, it goes into the export. `intro` - optional, one short phrase under the title, up to 120 characters. Write it only if without it the user does not understand what to do. Do not retell the task, do not write the number of questions or how to vote: the page shows that. Put sources, threads and commits into `source` or into the `body` of the item, not into `intro`.
- `decisions` - your own set of buttons for all items (`[{"key","label"}]`), by default approve/reject/discuss/later. The keys `comment_only`, `counts`, `title`, `source`, `exported_at`, `unanswered` are reserved.
- `storage_key` - the localStorage key. By default, a slug of the title. Change it if you need a new clean page with the same title.
- `comment_placeholder` - the hint in the comment field.
- An item: `id` and `title` are required, `id` is unique and stable (answers are restored by it). `body` - 1-3 sentences of context, enough to decide without opening the source. `section` and `group` group the items. `tags` - strings or `{"text","tone"}`, where tone is one of `critical|high|med|low|muted|ok`. `done: true` - already done, hidden by default. `options` - own options for this item (a question with choices). `placeholder` - own hint in the field.
- `title`/`body` support `` `code` ``, `**bold**` and `[link](https://...)`.
- An option in `options` or `decisions` can have a `body` - markdown with the content of the option. Such options stand as cards side by side, left to right, and a click on a card selects the option. Use this for a choice "1, 2 or 3" when the difference is easier to show than to describe: two pieces of code, two diagrams, two mockups, screenshots.

### Not only text

In the `body` of an item and of an option (in the service only: the offline page shows the `body` of an item as source text and does not show the `body` of an option at all, so the `label` of an option must be clear without it):
- ` ```mermaid ` - a diagram: flowchart, sequence, state and so on. The cheapest way to show a flow or an architecture
- ` ```svg ` - your own drawing `<svg viewBox=...>...</svg>`: a screen mockup, a layout, a size comparison. It costs more tokens, keep it simple
- ` ```diff ` - a diff, the `+`/`-` lines are highlighted. ` ```ts ` and others - plain code
- `![caption](/absolute/path.png)` or `~/...` - a local image (png, jpg, gif, webp, svg), for example a screenshot from the browser or the simulator
- a screenshot with a marked area: `~/.agents-control/bin/agc img mark shot.png --rect x,y,w,h:label [--arrow ...] [--crop ...] [--frame WxH]` prints the path to the svg and a ready `![](path)`. Details are in `agc --help`

Use these only when the picture or the code really helps to decide, not for decoration. In JSON, write line breaks inside `body` as `\n`.

An example of an item with card options:

```json
{"id": "Q2", "title": "How do we store sessions?", "options": [
  {"key": "a", "label": "A (recommended)", "body": "```mermaid\nflowchart LR\n  UI --> API --> Redis\n```\nFast, but lost on restart"},
  {"key": "b", "label": "B", "body": "```diff\n- const store = new MemoryStore()\n+ const store = new SqliteStore(db)\n```"}
]}
```

For questions to the user: one question is one item, `title` has the question, `body` has the context and your recommendation, `options` has the answers (the recommended one first, marked "(recommended)"). If the answer is free text, do not set `options` and ask in `intro` to write the answer into the comment.

If the items come from a markdown document that will still change, write a small parser next to it that generates `.vote.json` from the document, so that the page can be rebuilt.

## Step 2. Send it to the user

First check the agents-control service:

```bash
~/.agents-control/bin/agc health
```

### The service works (exit code 0)

```bash
~/.agents-control/bin/agc vote create <name>.vote.json
```

The command prints `id` and `url`. It does not open the browser: the vote appears on the board and in the inbox by itself. Do not open it yourself and do not pass `--open` unless the user directly asked. Give the user the url and say that the answer goes on the page.

The items changed before the answer (you added a question, removed a solved one) - do not create a new page, update this one: `~/.agents-control/bin/agc vote update <id> <name>.vote.json`. The id and the link stay the same, and an open page reloads the items by itself. An answered vote does not change (409): then make a new one with `vote create`. Delete a vote that is not needed with `~/.agents-control/bin/agc vote delete <id>`.

Then there are two ways:
- Nothing else to do - wait for the answer with a blocking call: `~/.agents-control/bin/agc vote wait <id>` (up to 30 minutes by default, `--timeout <sec>` changes it). It prints the answer JSON; exit code 2 is a timeout (you can call it again).
- There is other work to do in parallel - run `vote wait` through Bash with `run_in_background: true` and continue, or do not wait at all: after the answer is sent, the service types into your agterm session `vote answer "<title>" is ready: ~/.agents-control/bin/agc vote get <id>`. Then get the answer with `~/.agents-control/bin/agc vote get <id>` (exit code 3 - no answer yet).

After the answer (in service mode), turn the approved items, if they are work, into subtasks of the card: `~/.agents-control/bin/agc vote tasks <id>` (`--decision <key>` for another group, `approve` by default). The command prints the created tasks; then keep their statuses with `~/.agents-control/bin/agc task set <extId> --state ..` (see `/status-page`). If the items are questions, not work, skip this step. Error 409 means that the vote is not answered or is not linked to a card.

Where to put `<name>.vote.json`: next to the source document (for example `.claude/tasks/`), otherwise into `.claude/votes/`; outside a project, into the scratchpad of the session.

### The service is not available (exit code 10) - the offline path

```bash
python3 ~/.claude/skills/vote-page/scripts/build.py <name>.vote.json -o <name>.html --open
```

The script validates the input (unique ids, required fields, option keys) and prints the number of items. The HTML goes to the same place as the JSON. Give the user an absolute path. The page keeps the answers in the browser localStorage by itself (they survive a reload and a rebuild as long as `storage_key` and the item ids do not change).

If the page is built from a new template, or the template changed, check it in the browser by the user's rules (click a button, write a comment, export), then delete the test answers (`localStorage.removeItem('vote-page:<storage_key>')`). For a page from an unchanged template the validation of the builder is enough.

To the user, in short: where the page is, how many items, what to press at the end (the button that copies the JSON, then send it into the chat).

## Step 3. Handle the JSON that came back

The export format:

```json
{
  "title": "...", "source": "...", "exported_at": "...",
  "counts": {"approve": 1, "reject": 0, "discuss": 0, "later": 0, "comment_only": 1, "unanswered": 0},
  "approve": [{"id": "S3", "title": "...", "comment": "keep the order number"}],
  "reject": [], "discuss": [], "later": [],
  "comment_only": [{"id": "S7", "title": "...", "comment": "..."}]
}
```

For items with their own `options`, the group keys are the option keys.

How to read it:
- A comment matters more than the button: it holds conditions, limits or a scope clarification. Take it into account when you do the work.
- `approve` - do it. If there are many items, suggest an order and a split into tasks, unless the user said "go".
- `discuss` - raise them in the chat before you work on them, in short for each: what the question is and your recommendation.
- `reject` - do not do it. If the items come from a document, mark the decision in it, if the user keeps the status there.
- `later` - postponed, do nothing.
- `comment_only` - an answer without a decision: read it and take it into account, ask if it is not clear.
- Do not read unanswered items as a yes or a no.

An answer from the service (`agc vote wait` / `agc vote get`) has the same format as the export of the old page.

In service mode, after you handle `approve`, call `~/.agents-control/bin/agc vote tasks <id>` if the items are work: they become subtasks of the card, then statuses go through `agc task set`.

If the user sent JSON with no explanation, treat it as the answer to the last page of this session (compare `title`/`source`) and move on to the actions for `approve` according to the conversation context.
