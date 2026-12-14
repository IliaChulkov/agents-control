---
name: release-note
description: Write a release note for the changes made - a post per component with bullet items and links to issues, PRs or threads. Run as `/release-note [range | since <ref|date>] [--component "<Name>"]`. The source of changes is the work done in the current conversation, otherwise the git range since the last release. If there is a personal override `~/.agents-control/overrides/release-note.md`, its rules win. Use when the user writes "/release-note", "write a release note", "post for the releases channel", "what do I write in releases", "release notes", "I deployed, write the post".
---

# /release-note - release note

## 0. Override

First check `~/.agents-control/overrides/release-note.md`. If the file exists, read all of it. Its rules win over this file: channel, format, style, component names, where to put links, where to find past releases. Take from here what the override does not cover.

Give the finished text in a code block. Do not post anywhere yourself: send only when the user directly asks and after the user confirmed the final text.

## 1. Collect the changes

In order of priority:
1. **Argument** `range` (`abc123..HEAD`, `main..feature`) or `since <ref|YYYY-MM-DD>`.
2. **Conversation.** If features or fixes were made and rolled out in this session, write about them. Check the details against the commits.
3. **Since the last release.** The last tag (`git describe --tags --abbrev=0`), or the date of the last release note if the override says where to find them. Then `git log --first-parent <base>..origin/<main branch>`. Show the range in one line.

For each commit or PR look at `git show --stat`, the commit body and the PR description (`gh pr view` for GitHub). Take links to issues and threads from PR descriptions, commits, task files and the conversation.

## 2. Filter

- Leave out: merges, syncs with main, refactoring without a visible effect, tests, lint, CI, documentation for agents. The exception is what matters to the team: secrets, keys, runtime versions, security, migrations.
- Leave out reverted changes. If the revert happened in this same release, say so.
- First the features the user can see, then the fixes, and small things in one line at the end.

## 3. Default format

```
<Component>
• <item>
• <item>
```

- The first line is the component name: a service or a repo. One component, one post. Several services, several code blocks.
- An item starts with `• ` and describes the result for the product, not the code, usually in 5-20 words. No period at the end.
- The link to the issue, PR or thread goes on the first words of the item: `[the Watch button](url) is now on the right`. Do not invent a link: no link means an item without one.
- If another person did the work and commits or PRs show it, mention that person.
- Write in the user's language and style. Follow any writing guidelines the user has provided.

## 4. Answer

One line with the source or the range, then the post(s) in a code block. If you dropped items, or you are not sure about a wording or a link, add a short list under the block. Offer to send it if the override names where. Send only after a direct "yes".
