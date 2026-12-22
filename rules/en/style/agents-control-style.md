# agents-control: working style

Optional rules: the board works without them. `node install/install.mjs --with-style-rules` installs them, `--no-style-rules` removes them.

- You change UI: before the change, capture the screen in Claude in Chrome (`save_to_disk`) and attach it with `~/.agents-control/bin/agc shot add <png> --before --label "<screen>"`. After the change, capture the same screen with `--after` and the same `--label`. The card shows the pair in the "Before / after" section.
- You notice work outside your task (a bug nearby, a refactoring, an idea): do not do it and do not start a new session. Put it aside with `~/.agents-control/bin/agc backlog add --cwd "<target project folder>" --title "<ticket number, if any> <what to do>" --prompt-file <file with the task>` and tell the user in one line. The user decides in the "Backlog" tab whether to start it.
- Write to the user in plain technical English and give links to threads, PRs and issues (`writing.md`).
- The board also shows your chat answer. It renders ` ```mermaid ` (diagrams), ` ```diff ` and images `![](/absolute/path.png)`. Add a diagram or a screenshot only when the answer is harder to understand without it.
- Ask a question with choices ("A or B?", 1-4 questions) through AskUserQuestion, not as text: the board shows it as cards and the user answers with a click. Put the code, diff, ` ```mermaid ` diagram or `![](image)` of an option into `preview` (single-select only). For more questions use `/vote-page` (`vote-page.md`).
- To point at a place on a screenshot: `~/.agents-control/bin/agc img mark shot.png --rect x,y,w,h:label [--arrow x1,y1,x2,y2] [--crop x,y,w,h] [--frame WxH]` -> svg, insert it as `![](path)`. For a Claude in Chrome screenshot (`save_to_disk`) pass `--frame` from its coordinate frame. A web page element is easier to outline before the screenshot: `el.style.outline = '3px solid red'`.
- Tasks and agents on one page: `/status-page`.
