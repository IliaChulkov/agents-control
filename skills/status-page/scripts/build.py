#!/usr/bin/env python3
"""Build a local status page: tasks, agents (agterm tabs), branches and worktrees.

Usage: python3 build.py <status.json> [-o out.html] [--open]

The static part (tasks, notes) comes from the JSON, the live part from git and
agtermctl at build time. Rebuild the page whenever the state changes.
"""
import argparse
import datetime
import html
import json
import os
import subprocess
import sys
from pathlib import Path



def read_lang():
    """AGC_LANG, then `lang` of ~/.agents-control/config.json (AGC_HOME moves it), then English."""
    lang = os.environ.get("AGC_LANG")
    if lang in ("ru", "en"):
        return lang
    home = Path(os.environ.get("AGC_HOME") or Path.home() / ".agents-control")
    try:
        lang = json.loads((home / "config.json").read_text(encoding="utf-8")).get("lang")
    except (OSError, ValueError, AttributeError):
        lang = None
    return lang if lang in ("ru", "en") else "en"


LANG = read_lang()


def T(ru, en):
    return ru if LANG == "ru" else en


STATES = {
    "done": (T("Готово", "Done"), "ok"),
    "in_progress": (T("В работе", "In progress"), "run"),
    "review": (T("На ревью", "In review"), "run"),
    "fixing": (T("Фиксы после ревью", "Fixes after review"), "run"),
    "testing": (T("Проверка", "Testing"), "run"),
    "waiting": (T("Ждет решения", "Waiting for a decision"), "warn"),
    "blocked": (T("Блок", "Blocked"), "bad"),
    "todo": (T("Не начато", "Not started"), "muted"),
}
YES = T("да", "yes")
NO = T("нет", "no")


def esc(s):
    return html.escape(str(s if s is not None else ""))


def run(args, cwd):
    try:
        r = subprocess.run(args, cwd=cwd, capture_output=True, text=True, timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return r.stdout.strip() if r.returncode == 0 else None


def check_cell(value, note=None):
    """true / false / null / "n/a" / free text -> pill."""
    if value is True:
        pill = f'<span class="pill ok">{YES}</span>'
    elif value is False:
        pill = f'<span class="pill warn">{NO}</span>'
    elif value is None:
        pill = '<span class="pill muted">-</span>'
    elif str(value).lower() in ("n/a", "na", "не нужно", "not needed"):
        pill = f'<span class="pill muted">{T("не нужно", "not needed")}</span>'
    else:
        pill = f'<span class="pill run">{esc(value)}</span>'
    return pill + (f'<div class="sub">{esc(note)}</div>' if note else "")


def default_base(git):
    """The default branch of the repo: origin/HEAD, then a local main, then master."""
    head = git("rev-parse", "--abbrev-ref", "origin/HEAD")
    if head and head != "origin/HEAD":
        return head
    for name in ("main", "master"):
        if git("rev-parse", "--verify", "-q", name):
            return name
    return "main"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("config")
    ap.add_argument("-o", "--out")
    ap.add_argument("--open", action="store_true")
    a = ap.parse_args()

    cfg_path = Path(a.config).resolve()
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    out = Path(a.out).resolve() if a.out else cfg_path.with_suffix("").with_suffix(".html")
    if out == cfg_path:
        sys.exit("output would overwrite the config")

    repo = Path(cfg.get("repo") or run(["git", "rev-parse", "--show-toplevel"], cfg_path.parent) or cfg_path.parent)
    git = lambda *args: run(["git", *args], repo)  # noqa: E731
    target = cfg.get("target_branch")
    base = cfg.get("base") or default_base(git)
    tasks = cfg.get("tasks", [])
    for t in tasks:
        if "id" not in t or "title" not in t:
            sys.exit(f"task without id/title: {t}")
        if t.get("state", "todo") not in STATES:
            sys.exit(f"{t['id']}: unknown state {t.get('state')!r}, use one of {', '.join(STATES)}")

    def branch_info(b):
        head = git("rev-parse", "--short", b)
        if not head:
            return {"exists": False}
        merged = bool(target) and subprocess.run(
            ["git", "merge-base", "--is-ancestor", b, target], cwd=repo).returncode == 0
        return {"exists": True, "head": head, "merged": merged}

    t_head = git("rev-parse", "--short", target) if target else None
    t_count = git("rev-list", "--count", f"{base}..{target}") if t_head else None
    upstream = git("rev-parse", "--abbrev-ref", f"{target}@{{u}}") if t_head else None
    if upstream:
        ahead = git("rev-list", "--count", f"{upstream}..{target}")
        push_state = T(f"запушена ({upstream}), не запушено коммитов: {ahead}", f"pushed ({upstream}), commits not pushed: {ahead}")
    else:
        push_state = T("не запушена", "not pushed")
    t_log = (git("log", "--first-parent", "--format=%h\t%s\t%cr", "-30", f"{base}..{target}") or "").splitlines() if t_head else []
    current = git("branch", "--show-current")

    worktrees, cur = [], {}
    for line in (git("worktree", "list", "--porcelain") or "").splitlines() + [""]:
        if not line:
            if cur:
                worktrees.append(cur)
            cur = {}
        elif line.startswith("worktree "):
            cur["path"] = line[9:]
        elif line.startswith("branch "):
            cur["branch"] = line[7:].replace("refs/heads/", "")
        elif line.startswith("HEAD "):
            cur["head"] = line[5:12]

    agents = []
    prefix = str(cfg.get("agent_cwd_prefix") or repo)
    tree_raw = run(["agtermctl", "tree", "--json"], repo)
    if tree_raw:
        try:
            for ws in json.loads(tree_raw)["result"]["tree"].get("workspaces", []):
                for s in ws.get("sessions", []):
                    cwd = str(s.get("cwd", ""))
                    if not cwd.startswith(prefix):
                        continue
                    fg = " ".join(s.get("foreground") or []) or s.get("foregroundShell", "")
                    agents.append({"name": s.get("name"), "ws": ws.get("name"), "status": s.get("status") or "idle",
                                   "cwd": cwd, "fg": fg})
        except (KeyError, ValueError, TypeError):
            pass

    home = str(Path.home())
    short = lambda p: str(p or "").replace(home, "~")  # noqa: E731

    target_col = T("В таргет бранче", "In the target branch") + (f" ({esc(target)})" if target else "")
    rows, unmerged = [], 0
    for t in tasks:
        label, tone = STATES[t.get("state", "todo")]
        b = t.get("branch")
        if not b:
            branch_cell, merge_cell = '<span class="sub">-</span>', '<span class="pill muted">-</span>'
        else:
            bi = branch_info(b)
            branch_cell = f"<code>{esc(b)}</code>" + (f' <code class="h">{esc(bi["head"])}</code>' if bi["exists"] else "")
            if b == target:
                merge_cell = '<span class="pill muted">' + T("это таргет", "this is the target") + "</span>"
            elif not bi["exists"]:
                merge_cell = '<span class="pill bad">' + T("ветки нет", "no such branch") + "</span>"
            elif bi["merged"]:
                merge_cell = f'<span class="pill ok">{YES}</span>'
            else:
                unmerged += 1
                merge_cell = f'<span class="pill warn">{NO}</span>'
        sub = "".join(f'<div class="sub">{esc(k)}: {esc(t[f])}</div>'
                      for k, f in ((T("агент", "agent"), "agent"), (T("заметка", "note"), "note")) if t.get(f))
        rows.append(
            f'<tr><td class="id">{esc(t["id"])}</td>'
            f'<td><div class="t">{esc(t["title"])}</div>{sub}</td>'
            f'<td><span class="pill {tone}">{esc(label)}</span></td>'
            f'<td>{branch_cell}</td>'
            f'<td>{check_cell(t.get("browser"), t.get("browser_note"))}</td>'
            f'<td>{check_cell(t.get("ag_review"), t.get("review_note"))}</td>'
            f'<td>{merge_cell}</td></tr>')

    done = sum(t.get("state") == "done" for t in tasks)
    working = sum(1 for x in agents if x["status"] == "active")

    agent_rows = "".join(
        f'<tr><td>{esc(x["name"])}<div class="sub">{esc(x["ws"])}</div></td>'
        f'<td><span class="pill {"run" if x["status"] == "active" else "warn" if x["status"] == "blocked" else "muted"}">{esc(x["status"])}</span></td>'
        f'<td><code>{esc(short(x["cwd"]))}</code></td><td class="sub mono">{esc(short(x["fg"])[:90])}</td></tr>'
        for x in agents) or f'<tr><td colspan="4" class="sub">{T("Нет вкладок agterm в папках проекта", "No agterm tabs in the project folders")}</td></tr>'
    wt_rows = "".join(
        f'<tr><td><code>{esc(short(w["path"]))}</code></td><td><code>{esc(w.get("branch", "detached"))}</code></td>'
        f'<td><code class="h">{esc(w.get("head"))}</code></td></tr>' for w in worktrees)
    log_rows = "".join(
        f'<tr><td><code class="h">{esc(h)}</code></td><td>{esc(s)}</td><td class="sub nowrap">{esc(w)}</td></tr>'
        for h, s, w in (l.split("\t", 2) for l in t_log if l.count("\t") == 2)) or f'<tr><td class="sub">{T("нет коммитов", "no commits")}</td></tr>'

    def plain_list(items):
        out_ = []
        for i in items:
            if isinstance(i, dict):
                out_.append(f'<li><b>{esc(i.get("id"))}</b> {esc(i.get("title"))}</li>')
            else:
                out_.append(f"<li>{esc(i)}</li>")
        return "".join(out_) or f'<li class="sub">{T("нет", "none")}</li>'

    side = ""
    for key, title in (("later", T("Отложено", "Postponed")), ("rejected", T("Отклонено", "Rejected"))):
        if cfg.get(key):
            side += f'<h2>{title}</h2><div class="card"><ul>{plain_list(cfg[key])}</ul></div>'

    target_stat = (f'<div class="stat"><b><code class="h">{esc(t_head)}</code></b><span>{esc(target)}: {esc(t_count)} {T("коммитов от", "commits from")} {esc(base)}, {esc(push_state)}</span></div>'
                   if t_head else (f'<div class="stat"><b>-</b><span>{esc(target)} {T("еще не создана", "does not exist yet")}</span></div>' if target else ""))
    now = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    rebuild = f"python3 ~/.claude/skills/status-page/scripts/build.py {short(cfg_path)} --open"
    default_title = T("Статус работ", "Work status")
    title = cfg.get("title", default_title)

    page = f"""<!doctype html>
<html lang="{LANG}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{esc(cfg.get("page_title", default_title))}</title>
<style>
:root{{--bg:#f7f7f5;--card:#fff;--fg:#1d1d1b;--mut:#6b6b66;--line:#e4e3de;--ok:#1f7a4d;--okb:#e3f3ea;--run:#1d5fbf;--runb:#e4edfb;--warn:#9a6200;--warnb:#fbf0dc;--bad:#b3261e;--badb:#fbe5e3;--code:#f0efeb}}
@media (prefers-color-scheme:dark){{:root:not([data-theme="light"]){{--bg:#151514;--card:#1e1e1c;--fg:#ecebe6;--mut:#9a9993;--line:#30302d;--ok:#5fd09a;--okb:#173326;--run:#7fb0ff;--runb:#182a45;--warn:#f0b65a;--warnb:#3a2c12;--bad:#ff8a80;--badb:#3d1a17;--code:#2a2a27}}}}
:root[data-theme="dark"]{{--bg:#151514;--card:#1e1e1c;--fg:#ecebe6;--mut:#9a9993;--line:#30302d;--ok:#5fd09a;--okb:#173326;--run:#7fb0ff;--runb:#182a45;--warn:#f0b65a;--warnb:#3a2c12;--bad:#ff8a80;--badb:#3d1a17;--code:#2a2a27}}
*{{box-sizing:border-box}}body{{margin:0;background:var(--bg);color:var(--fg);font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}}
main{{max-width:1240px;margin:0 auto;padding:24px 16px 48px}}
h1{{font-size:22px;margin:0 0 4px}}h2{{font-size:13px;margin:28px 0 10px;text-transform:uppercase;letter-spacing:.05em;color:var(--mut)}}
.meta{{color:var(--mut);font-size:13px}}
.stats{{display:flex;flex-wrap:wrap;gap:10px;margin:18px 0 0}}
.stat{{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 14px;min-width:130px}}
.stat b{{display:block;font-size:20px}}.stat span{{color:var(--mut);font-size:12px}}
.card{{background:var(--card);border:1px solid var(--line);border-radius:10px;overflow-x:auto}}
table{{width:100%;border-collapse:collapse}}td,th{{padding:9px 12px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}}
tr:last-child td{{border-bottom:0}}th{{font-size:12px;color:var(--mut);font-weight:600;white-space:nowrap}}
td.id{{font-weight:600;white-space:nowrap}}.t{{font-weight:500}}.sub{{color:var(--mut);font-size:12px}}.nowrap{{white-space:nowrap}}
code{{background:var(--code);border-radius:4px;padding:1px 5px;font:12px ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap}}
code.h{{color:var(--mut)}}.mono{{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}}
.pill{{display:inline-block;border-radius:999px;padding:2px 9px;font-size:12px;font-weight:600;white-space:nowrap}}
.ok{{color:var(--ok);background:var(--okb)}}.run{{color:var(--run);background:var(--runb)}}.warn{{color:var(--warn);background:var(--warnb)}}.bad{{color:var(--bad);background:var(--badb)}}.muted{{color:var(--mut);background:var(--code)}}
.cols{{display:grid;grid-template-columns:1fr 1fr;gap:16px}}@media (max-width:760px){{.cols{{grid-template-columns:1fr}}}}
ul{{margin:0;padding:12px 16px 12px 32px}}li{{margin:3px 0}}
</style></head><body><main>
<h1>{esc(title)}</h1>
<div class="meta">{T("Снимок на", "Snapshot at")} {now}. {T("Обновить", "Rebuild")}: <code>{esc(rebuild)}</code></div>
<div class="stats">
<div class="stat"><b>{done} / {len(tasks)}</b><span>{T("задач готово", "tasks done")}</span></div>
<div class="stat"><b>{len(tasks) - done}</b><span>{T("не закрыто", "not closed")}</span></div>
<div class="stat"><b>{working}</b><span>{T("агентов работает", "agents working")}</span></div>
<div class="stat"><b>{unmerged}</b><span>{T("веток не влито", "branches not merged")}</span></div>
{target_stat}
</div>
<h2>{T("Задачи", "Tasks")}</h2>
<div class="card"><table><tr><th>ID</th><th>{T("Задача", "Task")}</th><th>{T("Статус", "Status")}</th><th>{T("Ветка", "Branch")}</th><th>{T("Протестировано в браузере", "Tested in the browser")}</th><th>{T("Прошел ag-review", "Passed ag-review")}</th><th>{target_col}</th></tr>{"".join(rows)}</table></div>
<h2>{T("Агенты (вкладки agterm в папках проекта)", "Agents (agterm tabs in the project folders)")}</h2>
<div class="card"><table><tr><th>{T("Вкладка", "Tab")}</th><th>{T("Статус", "Status")}</th><th>{T("Папка", "Folder")}</th><th>{T("Процесс", "Process")}</th></tr>{agent_rows}</table></div>
<h2>{esc(target or T("Таргет бранч", "Target branch"))}: {T("история (first-parent, последние 30)", "history (first-parent, last 30)")}</h2>
<div class="card"><table>{log_rows}</table></div>
<div class="cols">
<div><h2>Worktree</h2><div class="card"><table>{wt_rows}</table></div>
<div class="sub" style="margin-top:6px">{T("Ветка основной папки", "Branch of the main folder")}: <code>{esc(current)}</code></div></div>
<div>{side}</div>
</div>
{f'<h2>{T("Хвосты и заметки", "Loose ends and notes")}</h2><div class="card"><ul>{plain_list(cfg["notes"])}</ul></div>' if cfg.get("notes") else ""}
</main></body></html>"""

    out.write_text(page, encoding="utf-8")
    print(f"{len(tasks)} tasks ({done} done), {len(agents)} agent tabs, {unmerged} unmerged -> {out}")
    if a.open:
        subprocess.run(["open", str(out)])


if __name__ == "__main__":
    main()
