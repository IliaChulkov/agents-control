#!/usr/bin/env python3
"""Build a self-contained vote page (decisions + comments + JSON export).

Usage:
  python3 build.py <items.json> [-o out.html] [--open]

items.json:
{
  "title": "Review triage",                # required
  "source": ".claude/tasks/review.md",       # optional, echoed into the export
  "intro": "What to mark and why",         # optional, shown under the title
  "storage_key": "review-2026-11",          # optional, defaults to a slug of the title
  "decisions": [{"key": "approve", "label": "👍 Do it"}, ...],    # optional
  "comment_placeholder": "Comment",     # optional
  "items": [
    {"id": "S1", "title": "...", "body": "...", "section": "...", "group": "...",
     "tags": ["high", {"text": "S", "tone": "muted"}], "done": false,
     "options": [{"key": "a", "label": "Option A"}], "placeholder": "..."}
  ]
}
"""
import argparse
import html as html_lib
import json
import os
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
TEMPLATE = HERE.parent / "assets" / "template.html"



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


DEFAULT_DECISIONS = [
    {"key": "approve", "label": T("👍 Делаем", "👍 Do it")},
    {"key": "reject", "label": T("👎 Не делаем", "👎 Skip it")},
    {"key": "discuss", "label": T("💬 Обсудить", "💬 Discuss")},
    {"key": "later", "label": T("⏳ Позже", "⏳ Later")},
]
# Interface text of the page: __UI_<key>__ in the template markup, CONFIG.ui.<key> in its script.
UI = {
    "search": T("Поиск по id, названию, тексту", "Search by id, title, text"),
    "all_sections": T("Все разделы", "All sections"),
    "done_filter": T("сделанные", "done items"),
    "copy": T("Скопировать JSON", "Copy JSON"),
    "download": T("Скачать JSON", "Download JSON"),
    "import": T("Загрузить JSON", "Load JSON"),
    "reset": T("Сбросить", "Reset"),
    "reset_confirm": T("Точно сбросить?", "Really reset?"),
    "reset_done": T("Сброшено", "Reset"),
    "all": T("Все", "All"),
    "unanswered": T("Без ответа", "Unanswered"),
    "with_comment": T("С комментарием", "With a comment"),
    "count_unanswered": T("без ответа", "unanswered"),
    "count_total": T("всего", "total"),
    "count_done": T("уже сделано", "already done"),
    "done_tag": T("✅ сделано", "✅ done"),
    "more": T("показать целиком", "show all"),
    "empty": T("Ничего не найдено", "Nothing found"),
    "copied": T("JSON скопирован", "JSON copied"),
    "copy_failed": T("Не удалось скопировать, скачайте файл", "Could not copy, download the file"),
    "imported": T("Загружено", "Loaded"),
    "bad_file": T("Не тот файл", "Wrong file"),
}
RESERVED = {"comment_only", "counts", "title", "source", "exported_at", "unanswered"}
TONES = {"critical", "high", "med", "low", "muted", "ok"}


def slug(text):
    s = re.sub(r"[^\w-]+", "-", text.lower(), flags=re.UNICODE).strip("-")
    return s[:60] or "vote"


def fail(msg):
    sys.exit(f"error: {msg}")


def validate_options(opts, where):
    if not isinstance(opts, list) or not opts:
        fail(f"{where}: options must be a non-empty list")
    keys = set()
    for o in opts:
        if not isinstance(o, dict) or not o.get("key") or not o.get("label"):
            fail(f"{where}: each option needs key and label")
        if o["key"] in RESERVED:
            fail(f"{where}: option key '{o['key']}' is reserved")
        if o["key"] in keys:
            fail(f"{where}: duplicate option key '{o['key']}'")
        keys.add(o["key"])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("items")
    ap.add_argument("-o", "--out")
    ap.add_argument("--open", action="store_true", help="open the page in the default browser")
    args = ap.parse_args()

    src = Path(args.items)
    cfg = json.loads(src.read_text(encoding="utf-8"))
    if not cfg.get("title"):
        fail("title is required")
    items = cfg.get("items")
    if not isinstance(items, list) or not items:
        fail("items must be a non-empty list")

    decisions = cfg.get("decisions") or DEFAULT_DECISIONS
    validate_options(decisions, "decisions")

    seen = set()
    for i, it in enumerate(items):
        if not isinstance(it, dict) or it.get("id") in (None, "") or not it.get("title"):
            fail(f"items[{i}]: id and title are required")
        it["id"] = str(it["id"])
        if it["id"] in seen:
            fail(f"duplicate item id '{it['id']}'")
        seen.add(it["id"])
        if "options" in it:
            validate_options(it["options"], f"items[{i}] ({it['id']})")
        for t in it.get("tags", []):
            if isinstance(t, dict) and t.get("tone") and t["tone"] not in TONES:
                fail(f"items[{i}]: unknown tone '{t['tone']}', use one of {sorted(TONES)}")

    config = {
        "title": cfg["title"],
        "source": cfg.get("source", ""),
        "intro": cfg.get("intro", ""),
        "storage_key": slug(cfg.get("storage_key") or cfg["title"]),
        "decisions": decisions,
        "comment_placeholder": cfg.get("comment_placeholder", T("Комментарий (необязательно)", "Comment (optional)")),
        "ui": UI,
        "items": items,
    }
    data = json.dumps(config, ensure_ascii=False).replace("</", "<\\/")
    html = TEMPLATE.read_text(encoding="utf-8")
    title_html = cfg["title"].replace("&", "&amp;").replace("<", "&lt;")
    html = html.replace("__LANG__", LANG)
    for key, text in UI.items():
        html = html.replace(f"__UI_{key}__", html_lib.escape(text))
    html = html.replace("__TITLE__", title_html).replace("/*__CONFIG__*/{}", data)

    out = Path(args.out) if args.out else src.with_suffix(".html")
    out.write_text(html, encoding="utf-8")
    done = sum(1 for it in items if it.get("done"))
    print(f"{len(items)} items ({done} done) -> {out.resolve()}")
    if args.open:
        subprocess.run(["open", str(out)], check=False)


if __name__ == "__main__":
    main()
