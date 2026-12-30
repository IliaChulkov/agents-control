[← README](../README.md)

# Board, cards and review

Contents: [Board](#board) · [Projects board](#projects-board) · [Inbox](#inbox) · [Session diff](#session-diff) · [Review rounds](#review-rounds) · [Column auto-check](#column-auto-check) · [Worktrees and launch templates](#worktrees-and-launch-templates) · [Subtasks](#subtasks) · [Before / after](#before--after) · [Artifacts](#artifacts) · [Backlog](#backlog) · [Signals and journal](#signals-and-journal) · [Votes](#votes) · [YouTrack board](#youtrack-board)

Other pages: [settings](config.md) · [shortcuts](shortcuts.md) · [the `agc` command](cli.md) · [phone](phone.md) · [security](../SECURITY.md)

The examples write `agc` for `~/.agents-control/bin/agc`.

## Board

On the board and in Projects, Open shows sessions you can message, excluding hidden sessions. Recent includes sessions closed in the last 24 hours. All also shows older and hidden cards. Press `A` to cycle through Open → Recent → All → Open. Phones start on Open and desktops start on Recent. Your browser remembers the selection for both boards and the repository filters on the stage board.

A card is a top-level session: repo and branch, title, summary, stage, and what happens now. Columns: Waiting for you, Planning, In progress, Testing, Review, Done. The stage, the title and the summary are set automatically. The summarizer does this through your own `claude` or `codex` command, see [summarizer](config.md#summarizer). The first auto summary sets the title once. After that only the agent (`agc card --title`) or you (`e`) change it.

- Ticket number. If the task has a ticket number (`ABC-12`, `#123`), the title starts with it. The number is clickable and opens the issue in the tracker if `config.json` has a link for its prefix: `"tickets": { "ABC": "https://jira.example.com/browse/{id}", "#": "https://github.com/org/repo/issues/{n}" }`. `{id}` is the whole number, `{n}` is the digits only. Each machine has its own links. This works with any tracker, see [tickets](config.md#tickets).
- Branch behind. If the branch in the card folder is behind its base (`origin/HEAD`, else `origin/main`, else `origin/master`), the card says "The branch is N commits behind origin/main", and a live idle agent gets the "Ask to update" button. The service runs `git fetch` for the card repo in the background when you open the card, at most once in 15 minutes.
- Big tasks. Open a card to see subtasks with statuses, votes and git. Subtasks usually come from a vote: `agc vote tasks <id>`. Built-in Claude subagents (the Agent tool) are also shown as subtasks `A1`, `A2`..: in progress while the subagent runs, and done with the first line of its report.
- Service agents (reviewers, testers, workers) are not on the board. Their tabs start with `AGC_PARENT_SESSION`, `AGC_ROLE`, `AGC_TASK`. The hook passes them as `X-Agc-*` headers, and the service attaches such sessions to the parent card.
- Messages go only to a running agent. The board types your message into the agterm tab only when the foreground program of the tab is a known agent (`claude`, `codex`, `kilo` and a few others, also `node <agent>`). If the agent quit and a shell is at the prompt, the card offers "Resume" and refuses the message. An agent started inside tmux, ssh or a wrapper that does not `exec` it cannot get messages from the board.
- While Codex or Claude is working, use Queue or press Enter on desktop to wait for the final answer. Use Now to send a clarification directly to the terminal. The card and Inbox share a queue across devices. Above the composer, reorder, edit, remove or send individual messages. Editing pauses that item until you save or cancel. The controller stores the queue in SQLite and sends one message per final answer even with the browser closed. If delivery is uncertain, check the chat before retrying manually.
- Remote control. The "Remote" button (`r c`) types `/remote-control` into the session. It works only if Claude Code is logged in with a claude.ai account.
- Hide and delete. You can hide (`h`) only a closed session. Resuming it puts it back on the board. Delete a card completely with the "Delete" button (press twice): the agterm tab closes, and the subtasks, child sessions and votes of the card are deleted. Transcripts stay.
- Votes. Delete a vote the same way on its page or with `agc vote delete <id>`. The agent changes the items of a vote that is not answered yet in place: `agc vote update <id> <file.vote.json>`. The link stays the same.
- Wrong auto status. The agent corrects the card itself: `agc card --title .. --summary .. --stage planning|working|testing|review|done|auto`.
- What is not shown. The hook ignores service calls with `AGC_INTERNAL=1`. `claude -p` without `AGC_PARENT_SESSION` (scripts, batch runs) is not on the board either.
- Empty sessions. An empty Claude session, with no prompt, no answer and no transcript, is deleted when it closes: you closed it at once, or the tab switched to another session through `/resume`. There is nothing to read or restore in it. An empty session outside agterm (an IDE warm-up without `SessionEnd`) is deleted after 10 minutes without hooks.
- Terminal dialogs. The service reads Claude dialogs in the terminal (trust folder before the first hooks, permission for computer use and other tools) from the tab screen. The card moves to "Waiting for you" and shows the text and the options. A click picks the option in the tab.
- Quick reply. On desktop, click the suggestion to the left of "Send" or press `⌥Enter`. Your draft stays in the input. On mobile, suggestions are available only when the input is empty and there are no attachments. They stay hidden during voice recording and transcription. For Claude the board reads the dimmed prompt suggestion from the terminal. For Codex, opening the card or viewing it in Inbox asks `summarizer.codexModel` (Luna by default) for a reply based on the last exchange. Codex suggestions are omitted when the summarizer is disabled or no follow-up fits.
- Command menu. Type `/` or `$` in chat, in the Inbox, or in the "Task" field of the new session form. Both characters open the same list for the selected agent and folder. Press Tab, click a suggestion, or use the arrow keys and Enter. Selecting a suggestion inserts `$` for Codex skills and `/` for Codex built-ins, Claude and Kilo. The Send button preserves manually typed text.
- Screenshots in the new session form are added the same way as in the chat: `⌘V`, drag and drop, or the "Attach an image" button. The agent gets their paths in the first message.

Buttons in the card header are chosen in the "Buttons" menu at the end of the row. A checked button is shown. An unchecked button is hidden, but its shortcut works. At first you see "Chat", "Diff", "Review", "Commit" and "Hand off". "Stop" for a working agent and "Resume" for a closed session are always shown. The choice is stored in the browser, so the phone and the Mac each have their own.

To delegate a follow-up from the latest agent reply, click "Hand off" or press `T` then `R` within 400 ms. To delegate a specific part, quote one or more lines first. Press `Esc` before the shortcut if the message field has focus. When the draft contains lines starting with `> `, only those lines go to the assignment generator. Quotes can contain up to 20,000 characters.

Choose an open session, review the assignment and add optional instructions. Click "Hand off" or press `⌘Enter`. The receiving chat immediately gets the assignment and a link back to the original card. Successful delivery removes the quoted lines if they are unchanged. Other text, including dictation, stays in the draft. Canceling or a delivery error leaves the draft intact. The main work continues in the original session.

Click the magnifying glass with a check mark on a session tile to choose review or testing. Click the tile itself to open the card. The Review button opens with Auto selected each time. The agent checks the task in the conversation against the working tree and Git history, reports the chosen changes and starts the review. You can manually select uncommitted changes, the branch or a commit for one run.

Turn on **Settings → View → Agent icons** to show the Claude logo for Claude sessions and the OpenAI logo for Codex sessions before the task title on both boards and in the Inbox. Icons are hidden by default. The browser remembers your choice. The open card always shows the icon.

The chat shows progress updates and their tool calls by default. Use the arrow to expand or collapse each group. A group with only tool calls is labeled “Expand tool calls”. Long pauses keep their timestamps inside the group. Turn on **Settings → View → Auto-collapse progress updates** to fold the group when the agent finishes. The final reply stays visible.

Claude and Codex tiles show the percentage of the context window in use. Open a card to see the token count and window size. The indicator turns amber at 75% and red at 90%. For Claude, it changes color sooner if usage reaches 400,000 tokens (amber) or 500,000 tokens (red) first. Until Claude Code reports the window size through `statusLine`, the board assumes 1,000,000 tokens. If Codex does not report a window size, the card shows the token count alone.

To compact manually, wait for Codex to finish and click “Compact” (`C P`). Enable it in “Buttons” if hidden. The board sends `/compact` and waits for confirmation in the Codex log. You can retry after two minutes without confirmation. The chat marks both automatic and manual compactions.

A Codex card with a conversation is kept when the agterm tab closes. Closed cards stay on the board for 24 hours after the last activity. Older ones are found through "all". If the transcript is still available, click "Resume" or press R then S. The board runs `codex resume` in a new agterm tab and reconnects the original card to that conversation. For the auto summary and the "Suggest a title" button the service runs `codex exec` with the model `gpt-6-luna` (`summarizer.codexModel`), read-only and without saving a session. While there is no summary, or the auto summary is off, the current step, the last answer or the request is shown under the title.

## Projects board

Projects opens at `/` by default, including when you return home. Set `home.start` to `false` to use the Board tab as your home page. On phones the app still starts in the Inbox. The "All sessions" column has all cards, the most recent on top. Project columns are to the right. A card can be in one project column and is always in "All sessions".

- To assign a card to a project, drag it from "All sessions" or another column into the project column. Without an attachment the card goes to a column by folder: to the one whose folder, or one of its extra folders, is exactly the card repo (worktrees count as their repo), or the launch folder if it is not a repo. A folder like `~/git/*` takes all repos inside. An exact match wins over such a mask. Everything that matched nothing goes to the column with the checkbox "Everything that fits no other column goes here" (only one column has it). A manual attachment wins. Drag the card from its project column to "All sessions" to restore the automatic choice by folder.
- Column order: drag a column by its header.
- The "+" button in a column header starts a new session in the column folder. The card goes to the column by itself.
- The pencil in the header: name, folder, the "everything else" checkbox, auto-check with review and test (see below), delete the column. "+" after the last column adds a new one.
- The eye in the header hides the column. Hidden columns are shown as chips "hidden:" in the top panel, with the name and the number of cards. A click on a chip returns the column.
- Columns, attachments and hiding are stored on the server (`/api/home`). A second browser tab updates by itself.

The `home` block of `config.json` sets the start page, the tab name and the starting columns, see [home](config.md#home).

The "Update KB" button (`b`) exists only when `config.json` has `kb.prompt`: it sends this text to the agent. In the columns listed in `home.kbColumns`, closing the tab (`x`) asks for confirmation first if nobody pressed "Update KB" for this card. See [kb](config.md#kb).

## Inbox

You can attach images to a reply or send them without text. On phones, the message input starts open in the Inbox and on session cards. Tap the arrow next to the microphone to make more room for reading. Tap “Expand message input” to return to your draft and attachments.

The "Inbox" tab (`/inbox`, `g i`) lets you clear the queue without opening cards. On the left are all cards that wait for you: first permissions, questions and plans, then votes and answers. Inside a group older ones are higher. On the right is the current card: the agent's question with options, the terminal dialog, the plan or the last answer, and the "Write to the agent" field. When you answer, the card leaves the queue and the next one opens. `j k` move through the queue, `v` marks the reply or vote as seen, `Enter` opens the card, `i` opens its diff. The "Waiting for you" counter in the header sits on this tab.

A tile on the board shows in its main line what the agent needs from you: the text of the question or the plan, or the first line of the answer. The card title goes under it. A working card shows the current step ("edits cards.ts").

## Session diff

The "Diff" button on a card (`i`) opens `/cards/:id/diff`: the changes in the session folder.

- "Whole branch" shows the branch commits and the working folder against the base. The base is the base branch of the task board, else `origin/HEAD`, else `main`, else `master`. For a subtask in its own branch the base is the target branch of the board.
- "Uncommitted" shows only the working folder against `HEAD`.
- "Main checkout" shows uncommitted changes to files the agent edited there according to the session transcript. If the session runs in a linked worktree and its default diff is empty, this view opens automatically when those files have changes. Use "Session checkout" to switch back.
- New files that are not in git are shown too.
- A click on a line opens a comment field. "comment on the file" in the file header applies to the whole file.
- The "Send to the agent" button (`⌘Enter`) sends all comments in one message: path, line number, the line itself and the text.
- The draft of the comments is stored in the browser until you send it.
- A big diff is cut: 1500 lines per file, 15000 lines and 300 files in total.

## Review rounds

The diff keeps the review as rounds, like a pull request.

- A round. Each "Send to the agent" with comments becomes round 1, 2 and so on. The message to the agent starts with `Diff review comments, N in total.` and numbers the comments "1.", "2.". The service keeps the last 10 rounds of a card.
- Marks. After the agent's turn each comment of a round gets a mark by itself: "line changed", "untouched" or "line is gone". The line of a round reads like "round 1: 3 comments, 2 fixed, 1 untouched".
- "what changed since the last review" shows only the changes that the agent made after the round was sent.
- Threads. The agent answers a disputed comment with `agc review reply <number> "<text>"` (`--round <n>` for an older round). The answer appears in the diff under the comment. "reply" sends your answer to the agent as a message. "close" hides a thread, "close the round" hides all comments of the round. An answer of the agent opens a closed thread again.
- A question about a hunk. You can ask the agent about a hunk without a round, the default text is "Why this change?". The question gets the number `q1`, `q2`.., and the agent answers with `agc review reply q1 "<text>"`.
- A suggested change. In a comment you can insert the code of the line and edit it: the agent gets the exact replacement.
- Reviewer drafts. "Call a reviewer" starts a separate read-only agent in its own agterm tab (the same reviewer as `/ag-review --claude`; what it may run: [SECURITY.md](../SECURITY.md#reviewer-and-tester)). The button shows "Reviewer is working…" while it runs. Its comments appear as drafts next to the lines, with the level HIGH, MEDIUM or LOW. For each draft choose "accept", "edit" or "discard", or use "Accept all" and "Discard all". An accepted draft becomes your ordinary comment and goes to the agent with "Send to the agent". A new run replaces the drafts you have not handled.
- The "Approve ▾" menu works when you have no unsent comments. "ok, commit": the agent commits the changes. "ok, commit and push": the agent commits and pushes the branch. The item is sent to the agent as a message. In the main checkout, approval asks the agent to commit its own edits in the listed files without pushing. When viewing changes since a review round, open the full main checkout diff before approving it.

## Column auto-check

The settings of a project column (the pencil) have the checkboxes "review" and "testing". When an agent in such a column changed files and finished its turn, the board itself types `/ag-review` into its session, and `/ag-test` after its answer. During this the card stays "in progress" and calls you only after the last check. The tile shows the steps: `review ✓`, `testing ✗`.

- The board takes the result of a step from the last line of the answer. It asks the agent to end the answer with the line `Check result: ok` or `Check result: problems found` (with the Russian interface: `Итог проверки: ок` or `Итог проверки: есть проблемы`; the board accepts both forms). After "problems found" the next steps do not run.
- `/ag-review` and `/ag-test` wait for reviewers in the background and end the turn at once with the word "started". The board understands this: the step runs while reviewers and testers work, or while the background wait task of the skill runs. Other background tasks, for example a dev server, and ordinary subtasks do not hold the step. A step without a result line ends with no verdict when none of them is left.
- If you started `/ag-review` or `/ag-test` yourself (the "Review" and "Test" buttons), the auto-check does not start after them: the edits of that turn count as fixes for the check.
- The check does not start if the agent did not change files (Edit, Write), works in plan mode, the card has an open vote, or service agents are working.
- Your message to the session or the "Stop" button cancels the check. A cancelled check does not restart by itself until the agent changes files again. A service restart also cancels running checks. A check with no events from the session for 60 minutes cancels itself.
- It works only for Claude Code sessions with an open agterm tab. Change the commands in `config.json`: `"pipeline": { "review": "/ag-review --claude --raw", "test": "/ag-test --claude" }`.

## Worktrees and launch templates

Enable Auto-run for a new session, a backlog task or a subtask. It is off by default. Describe the task or attach a screenshot to start. A backlog task with no description uses its title.

The board adds instructions to the first message. After implementation the agent checks the changed scenarios, runs the relevant project tests, runs `ag-review --auto` and handles findings. It repeats the tests only if task files changed during review. It reports results and any checks it could not complete. Auto-run includes the subtask review. Claude column checks skip this request and resume with the next ordinary message.

The new session form has the checkbox "in a new worktree". The service runs `git worktree add` next to the repo: the folder is `<repo>-<branch>`, the branch is new from `HEAD` of the chosen folder or an existing one. Without a name the branch is called `agc/<month-day>-<time>`. The agent starts in the same subfolder of the new worktree. This way two agents in one repo do not disturb each other. The card goes to the column of its repo as before. The service does not delete the worktree: use `git worktree remove <folder>`.

"Save as template" stores the task, the agent, the model, the effort, worktree and auto-run settings under a name. A template is common, or only for the column from which the form was opened. A template chip in the form fills all fields. "delete template" removes the chosen one.

## Subtasks

A card can hand out parts of its task. The "Subtask" button (`s`) opens a form: the task, the agent, the model. The service starts a worker in a new agterm tab. The worker is a child session of the card, not a new card. The card shows a table of subtasks with status, branch, review and browser check. An agent creates subtasks itself: from a vote with `agc vote tasks <id>`, or with `agc task set <id> --title ..`. Open the table with `l`, move with `j k`.

The merge column shows which branch received the changes. If the main repository lacks the branch, the card checks the child sessions’ projects. The unmerged count includes each shared branch once.

The board progress counter and the card’s subtask list both count a review or testing task as done when a merge commit includes the branch tip after the last task update. A live worker or a failed check keeps the task open. The stored status stays intact. A built-in Claude subagent stays in progress while waiting for background commands and returns to that state when resumed.

### Subtask questions go to the parent first

A subtask asks its parent, not you: `agc ask-parent "<question>" [--option "<option>"]...`. The service types the question into the parent tab. The subtask ends its turn and waits.

- The parent answers itself with `agc child reply S1 "<answer>"` if the answer is in the task context. The answer comes to the subtask as a new message.
- If the decision is yours, the parent runs `agc child escalate S1 --note "<why>"`.
- The question also goes to you by itself if the parent did not answer in 15 minutes or its tab is closed.
- Then the card moves to "Waiting for you" with the text of the subtask question (in the push too). The inbox and the card show an answer form with the options. Your answer goes straight to the subtask tab.
- Permission requests and AskUserQuestion of a subtask still go straight to you.
- When a subtask closes, its open questions are dropped.

## Before / after

An agent that edits the UI takes a screenshot before and after the edit and attaches both to the card: `agc shot add <png> --before|--after --label "<screen>" [--task S1]`. The service copies the file to `~/.agents-control/shots/<card>/`, so you can clean the temporary folder with the original. The card has a "Before / after" section: pairs by `--label`, "before" on the left, "after" on the right. A click opens the full screenshot. Press `Esc` to close the viewer and return to the same card, including when comparing two screenshots. If subtasks have screenshots, a filter by subtask is on top, and the subtask table shows the number of screenshots. Delete a screenshot with a double press. Deleting a card deletes its screenshots too. Formats: png, jpeg, gif, webp, svg, up to 10 MB.

Agents take these screenshots by themselves only with the optional style rules, see [Optional style rules](../README.md#optional-style-rules). With them the installer also adds a rule about screenshots to the global `AGENTS.md` for Codex (`~/.codex/AGENTS.md` or `$CODEX_HOME/AGENTS.md`), and the service asks workers of subtasks for the same. After an install restart Codex so that it reads the rule. In Chrome DevTools MCP save the PNG through `take_screenshot` with an absolute `filePath`.

## Artifacts

Open **Settings → All sessions → Artifacts** to turn off collection for current and future sessions on this server. This also blocks `agc artifact add`. Existing entries and files stay available. Collection is on by default. Turning it back on only collects new activity.

Files that the agents of a card made for you are shown in the card header. One file is a chip link with its name. Several files are a button "N artifacts" with a list, the newest on top.

- Added automatically: documents that the agent or its child session writes with the `Write` tool (md, html, pdf, pptx, docx, xlsx, csv, key, pages, numbers and the like), and pages published with the `Artifact` tool, with their claude.ai link. An `Edit` of such a file moves it to the top. Code, `node_modules`, `.git` and Claude files in `.claude/` (except `plans/`) do not count. A task file that the agent passed to `agc launch` or `agc backlog add --prompt-file` leaves the list.
- A file made by a script (python built a pptx) or an external link is added by the agent: `agc artifact add <file|url> [--title ..]`.
- Click: md opens on the board page `/cards/:id/artifacts/:aid` with mermaid and images. html, pdf and csv open in a new tab. pptx, docx, xlsx and the like open in the Mac application (on the phone they are downloaded). An html page runs in a sandbox and sees its css, scripts and images from the same folder.
- Put a page with assets into its own folder. Only an html artifact serves files next to it, only asset types (css, js, json, images, fonts, video, html), never dot-files and never files outside its folder. A page that lies right in the home folder or above gets no neighbour files at all. Office documents open in their Mac application. Any other file is shown in Finder and never run. Details: [SECURITY.md](../SECURITY.md#artifacts-and-images).
- The list also has "Show in Finder", the claude.ai link and "Remove from the list" (press twice): the file stays on disk. A deleted file is shown struck through. Files are not copied. Deleting a card clears only the list.

## Backlog

The "Backlog" tab (`/backlog`, `g l`) holds tasks for later. An agent puts there work that it noticed on the way but that is not part of its task: `agc backlog add --title .. [--prompt-file ..] [--cwd .. | --project ..]`. The default folder is the session repo. For a different project, choose a name from `agc backlog projects` or set the launch folder with `--cwd`. The link to the original card stays intact. You can add a task yourself with the "+ Task" button. By default, open tasks appear in a single list ordered by creation date, newest first. Use “By project” to toggle grouping by the columns of the projects board.

Click a task or select it with `j` and `k` and press `Enter` or `E`. In the dialog, Save (`⌘Enter` or `Ctrl+Enter`) stores the title, folder, prompt and auto-run setting. Template instructions are appended to the message only at launch. The task controls auto-run. Screenshots can only be sent at launch. To start a session, choose the agent, model and other session options and press Launch. Task edits are saved before launch. Launched tasks appear in "Launched this week" with a link to the card. To delete a task, press Delete twice.

## Signals and journal

Warnings appear on the tile and in the card:

- "looping ×5": in one turn the agent ran the same Bash command 5 times or more. A file edit resets the counter, so the usual cycle "edit, run the test" does not count.
- "silent for 12 min": the agent is working, but there are no events from it for 10 minutes or longer. It is a long command or a hang.

The "Journal" tab (`/journal`, `g j`) shows a day by projects: the sessions you worked with and the number of prompts, your commits in local branches of these repos (by the repo `user.email`), finished subtasks and answered votes. `h l` move through days, `t` returns to today, `c` copies the day as markdown for a standup or a release note. Sessions are shown for 7 days: hook events live that long.

## Votes

A vote is a page with a list of items. An agent makes it when it has many questions for you, or when it needs a decision on a long list: review findings, a plan, ideas. The `/vote-page` skill builds it.

- Each item has decision buttons (by default Do it, Skip it, Discuss, Later) and a comment field. An item can have its own options, also as cards with code, a diff, a mermaid diagram or an image.
- The "Votes" tab (`/votes`, `g v`) lists all votes. A new or updated vote moves the card to "Waiting for you". Selecting "Seen" in the inbox or sending a new prompt removes earlier votes from the queue. They stay open on the card and in the "Votes" tab.
- On the vote page: `j k` move through the items, `1-9` pick a decision, `c` or `Enter` focuses the comment field below the selected item, `/` searches, `⌘Enter` sends the answer to the agent.
- Links to votes open in the same tab. After a successful submission, you return to the linked task card. Votes without a card stay open.
- The agent gets a message that the answer is ready and reads it with `agc vote get <id>`. `agc vote tasks <id>` turns the approved items into subtasks of the card.
- The agent changes the items of a vote that has no answer yet in place: `agc vote update <id> <file.vote.json>`. The link stays the same. Delete a vote on its page (open "…" and press "Delete" twice) or with `agc vote delete <id>`.
- Without the service `/vote-page` builds a self-contained HTML file. You export the answer as JSON and paste it into the chat. This mode needs `python3`.

## YouTrack board

YouTrack is optional. The tab, the `g y` shortcut and its help group appear only when `config.json` has `youtrack.query` and `youtrack.agile`, see [youtrack](config.md#youtrack). For any other tracker use [tickets](config.md#tickets).

The "YouTrack board" tab in the header (`g y`) shows your YouTrack issues by a query, with columns as on the agile board.

- A click on an issue opens a page with its sessions and the "+ New session for the issue" button. The agent starts in `cwd` with the issue description.
- A session is attached to an issue by itself if the branch name has the issue number. When YouTrack is configured, a card in a projects board column whose name contains "YouTrack" is also attached by the issue number in its title. An agent can attach its card explicitly: `agc card --issue ABC-12`. `--issue none` detaches it.
- Dragging a card to another column changes the issue State in YouTrack to the first State of the column. Empty columns are shown only while you drag.

