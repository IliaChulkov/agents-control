[← README](../README.md)

# Shortcuts

The interface is driven from the keyboard. `?` opens the list for the current page.

- Shortcuts work on any keyboard layout: the service reads the key, not the letter.
- Shortcuts are off while the cursor is in an input field.
- A combination like `G then B` is two keys one after another. The first key waits 1.2 s for the second one, then resets. After `N`, press the second key within 0.4 s or the single-key action runs.
- On the boards and in the card the actions on `R` and `C` are two-key only: one letter does nothing.
- A row marked "YouTrack" works only with the `youtrack` block in `config.json`, a row marked "KB" only with `kb.prompt`. See [settings](config.md).
- The buttons in the card header are chosen in the "Buttons" menu. A hidden button still works by its shortcut.

The source of this list is `web/src/shortcuts.ts`.

## Everywhere

| Keys | Action |
| --- | --- |
| ? | Shortcuts list |
| Backspace | Back to the previous page |
| G then B | Stages board |
| G then P or G then G | Projects board |
| G then Y | YouTrack board (YouTrack) |
| G then V | Votes |
| G then I | Inbox: go through the queue |
| G then J | Journal of the day |
| G then L | Backlog: tasks for later |
| N | New session |
| N then A | New Claude session with the cursor in the task field |
| N then O | New Codex session with the cursor in the task field |
| N then M | New session preset to Sonnet, medium effort, with the cursor in the task field |
| Esc | Close the dialog, drop focus, go back |

## Projects board

| Keys | Action |
| --- | --- |
| J K or ↑ ↓ | Card above and below |
| H L or ← → | Column to the left and right |
| Enter or O | Open the card |
| Shift+O | Go to the chat (agterm tab) |
| R then R | Send to review |
| T | Send to testing |
| . | Stop the agent |
| / | Search: Enter or ↓ to the first card, Esc back to the board, / and Backspace to clear |
| A | Cycle through Open → Recent → All |
| P | Pin the selected card to the top of its column, or unpin it |
| 1 - 9 | Filter by repo |
| 0 | Clear the repo filter |
| Esc | Clear the selection |
| Drag card | Drop in a project column to assign it, or back in "All sessions" to match by folder |
| Drag header | Reorder the project columns |
| Pencil in header | Settings: folders, automatic review and testing after the agent replies |

## Stages board

| Keys | Action |
| --- | --- |
| J K or ↑ ↓ | Card above and below |
| H L or ← → | Column to the left and right |
| Enter or O | Open the card |
| Shift+O | Go to the chat (agterm tab) |
| R then R | Send to review |
| T | Send to testing |
| . | Stop the agent |
| / | Search: Enter or ↓ to the first card, Esc back to the board, / and Backspace to clear |
| A | Cycle through Open → Recent → All |
| P | Pin the selected card to the top of its column, or unpin it |
| 1 - 9 | Filter by repo |
| 0 | Clear the repo filter |
| Esc | Clear the selection |

## YouTrack board

Only with YouTrack.

| Keys | Action |
| --- | --- |
| Drag | A card to another column: changes the issue State in YouTrack |
| R | Refresh the board |
| Esc | Back to the YouTrack board |

## Card

| Keys | Action |
| --- | --- |
| M or / | Write to the session |
| A | Jump to the agent question in the chat, A again for the next question. Tab through options, Enter or Space to pick, ⌘Enter to answer |
| 1-9 | Pick an option in a terminal dialog (trust folder, permission) when the card shows it |
| Enter | Send the message, Shift+Enter for a new line |
| ⌥Enter | Send the suggested reply next to the "Send" button |
| ⌥M | Voice input: start recording, ⌥M again to transcribe and insert the text into the field |
| O | Go to the chat (agterm tab) |
| F | Open the project folder in Finder |
| V | Open the task worktree or the project folder in the editor |
| V then V | Open the same folder in Winc (if installed) |
| I | Session diff with line comments |
| R then R | Review |
| T | Test after 400 ms |
| T then R | Delegate a task from a quote or the latest reply |
| S | Subtask |
| L | Go to the subtask list |
| J K or ↑ ↓ | Move through subtasks, Enter to open, Esc to leave the list |
| Q | Question in a separate tab |
| W | Full-width chat: the card collapses into a bar with buttons at the top. W again brings the card back |
| E | Rename |
| C then C | Commit |
| B | Update KB (KB) |
| R then N | Ask the agent to write a release note |
| R then C | Remote: send /remote-control to the session |
| C then P | Compact |
| R then S | Restore a closed session |
| . | Stop the agent |
| X | Close tab |
| D | Delete the card for good, a second D confirms. Top-level cards only |
| H | Hide a closed session from the board, or bring it back |
| P | Pin to the top of the column, or unpin |
| ⌘Enter | Submit the review, testing, commit, subtask or question form |
| Esc | Close the form, drop focus, go back to the board |
| "Buttons" button | Choose the buttons in the card header. Hidden buttons still work through shortcuts |

## Inbox

| Keys | Action |
| --- | --- |
| J K or ↑ ↓ | Next and previous card in the queue |
| V | Seen: remove the reply or vote from the queue |
| M or / | Write to the agent |
| ⌥Enter | Send the suggested reply next to the "Send" button |
| ⌥M | Voice input: start recording, ⌥M again to transcribe and insert the text into the field |
| A | Jump to the agent question. Tab through options, Enter or Space to pick, ⌘Enter to answer |
| 1-9 | Pick an option in a terminal dialog |
| Enter or O | Open the card |
| Shift+O | Go to the chat (agterm tab) |
| I | Session diff |
| R then R | Send to review |
| T | Send to testing |
| ⌘Enter | Submit the review or testing form |
| Esc | Drop focus, then go to the board |

## Session diff

| Keys | Action |
| --- | --- |
| Click line | Comment on the line. ⌘Enter to save, Esc to cancel |
| ↓ ↑ | Next and previous diff line (cursor) |
| N P | Next and previous hunk. N does not open a new session here |
| C or Enter | Comment on the line under the cursor |
| Shift+↓ or Shift+↑ | Extend the selection: comment on a range of lines. Esc clears it |
| O | Open the line under the cursor in the editor |
| J K | Next and previous file |
| R | Refresh the diff |
| B | Cycle through the branch, session checkout and main checkout diffs |
| ⌘Enter | Send the comments to the agent |
| Esc | Back to the card |

## Journal

| Keys | Action |
| --- | --- |
| H L or ← → | Previous and next day |
| T | Today |
| C | Copy the day as markdown |
| Esc | To the board |

## Votes

| Keys | Action |
| --- | --- |
| J K or ↑ ↓ | Select a vote |
| Enter or O | Open |
| Esc | To the board |

## Vote

| Keys | Action |
| --- | --- |
| J K or ↑ ↓ | Item below and above |
| 1 - 9 | Decision for the selected item, press again to clear it |
| C | Comment on the selected item |
| / | Search |
| F | Filter by decision |
| H | Toggle search and filters |
| D | Show done items |
| ⌘Enter | Send to the agent |
| Shift+C | Copy JSON |
| Shift+R | Reset, press twice |
| Esc | Drop focus, then go back to the list |

## Backlog

| Keys | Action |
| --- | --- |
| J K or ↑ ↓ | Task below and above |
| Enter / E | Open the task to edit or launch it |
| ⌘Enter / Ctrl+Enter | Save the task without launching it |
| A | Add a task |
| Esc | Clear the selection, then go back |
