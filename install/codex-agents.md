## UI screenshots in agents-control

If you change UI in an agterm session that has an agents-control card, open the screen before you change the code and save a PNG to a local file with an available browser tool. In Chrome DevTools MCP use `take_screenshot` with an absolute `filePath`.

- Before the change, attach the shot with `~/.agents-control/bin/agc shot add "<path.png>" --before --label "<screen>"`.
- After the change, capture the same screen in the same state and at the same window size. Attach the PNG with `~/.agents-control/bin/agc shot add "<path.png>" --after --label "<screen>"` and the same label.

Wait for the confirmation from `agc` for each file. If you could not capture or attach a shot, give the reason in the task report.

## Codex model for delegation

When you create child sessions and hand tasks to other Codex instances, review and testing included, leave the choice of the model and the reasoning effort to Codex. In a `spawn_agent` call, omit the `model` and `reasoning_effort` parameters and inherit the settings. When you start a separate Codex process, omit the model and effort parameters and the profiles that override them. This rule also applies to nested workers, even if a skill suggests a cheaper model.

Do not send the `/model` command to a Codex session and do not change the shared Codex settings for delegation, even for a short time.
