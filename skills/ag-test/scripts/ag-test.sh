#!/usr/bin/env bash
set -o pipefail

WIN=${AGTERM_WINDOW_ID:-active}
CODEX_BIN=${CODEX_BIN:-}
CLAUDE_BIN=${CLAUDE_BIN:-$(command -v claude 2>/dev/null || echo "$HOME/.local/bin/claude")}
WORKER_MODEL=${AG_TEST_WORKER_MODEL:-sonnet}
WORKER_EFFORT=${AG_TEST_WORKER_EFFORT:-low}
SCRIPT="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
AGTERMCTL=${AGTERMCTL:-$(command -v agtermctl 2>/dev/null || echo /Applications/agterm.app/Contents/MacOS/agtermctl)}

AGC_LANG="${AGC_LANG:-$("${AGC_HOME:-$HOME/.agents-control}/bin/agc" lang 2>/dev/null || true)}"
case "$AGC_LANG" in ru|en) ;; *) AGC_LANG=en ;; esac
msg() { if [ "$AGC_LANG" = ru ]; then printf '%s' "$1"; else printf '%s' "$2"; fi; }

# The writing-style line of the prompts applies only when the user installed the optional style rules:
# "rules": { "style": true } in config.json. Off without the key.
STYLE_RULES=0
[ "$(jq -r '.rules.style // false' "${AGC_HOME:-$HOME/.agents-control}/config.json" 2>/dev/null)" = true ] && STYLE_RULES=1

# codex as the login shell sees it (the tab runs a login zsh), then the PATH of this script, then an nvm install.
find_codex() {
  local p
  p=$(/bin/zsh -lic 'command -v codex' 2>/dev/null </dev/null | grep '^/' | tail -1)
  [ -x "$p" ] || p=$(command -v codex 2>/dev/null)
  [ -x "$p" ] || p=$(ls -t "$HOME"/.nvm/versions/node/*/bin/codex 2>/dev/null | head -1)
  printf '%s' "$p"
}

die() { echo "error: $*" >&2; exit 1; }

runs_root() {
  local root=${AG_RUNS_DIR:-$HOME/.agents-control/runs}
  mkdir -p "$root" || die "cannot create $root"
  find "$root" -mindepth 1 -maxdepth 1 -type d \( -name 'ag-test.*' -o -name 'ag-review.*' \) -mtime +7 -exec rm -rf {} + 2>/dev/null || true
  (cd "$root" && pwd -P)
}
ctl() { "$AGTERMCTL" "$@" --window "$WIN" </dev/null; }

default_base() {
  local b
  b=$(git -C "$1" rev-parse --abbrev-ref origin/HEAD 2>/dev/null)
  if [ -n "$b" ] && [ "$b" != "origin/HEAD" ]; then echo "$b"; return; fi
  for b in origin/main origin/master origin/dev; do
    git -C "$1" rev-parse --verify -q "$b" >/dev/null && { echo "$b"; return; }
  done
  echo main
}

pointer_changes() {
  awk -v changed="$(msg 'указатель сабмодуля изменён' 'submodule pointer changed')" \
    '/^diff --git/{p=$3} /^-Subproject commit/{o=$3} /^\+Subproject commit/{sub(/^a\//,"",p); print "- " p ": " changed " " o " → " $3 " (git -C " p " log --oneline " o ".." $3 "; git -C " p " diff " o ".." $3 ")"}'
}

submodule_notes() {
  local repo=$1 mode=$2 range=$3 dirty plus
  dirty=$(msg 'незакоммиченные изменения' 'uncommitted changes')
  plus=$(msg 'плюс untracked из' 'plus untracked files from')
  if [ "$mode" = raw ]; then
    git -C "$repo" submodule foreach --quiet 'if [ -n "$(git status --porcelain)" ]; then echo "- $sm_path: '"$dirty"' (git -C $sm_path diff HEAD, '"$plus"' git -C $sm_path status --porcelain)"; fi' 2>/dev/null
    git -C "$repo" diff HEAD --submodule=short 2>/dev/null | pointer_changes
  else
    git -C "$repo" diff "$range" --submodule=short 2>/dev/null | pointer_changes
  fi
}

check_agent() {
  case $1 in
    codex)
      [ -n "$CODEX_BIN" ] || CODEX_BIN=$(find_codex)
      [ -x "$CODEX_BIN" ] || die "codex not found (set CODEX_BIN)"
      PATH="$(dirname "$CODEX_BIN"):$PATH" "$CODEX_BIN" --help 2>/dev/null | grep -q -- "--add-dir" || die "codex at $CODEX_BIN is too old: no --add-dir (set CODEX_BIN)"
      ;;
    claude)
      [ -x "$CLAUDE_BIN" ] || die "claude not found (set CLAUDE_BIN)"
      ;;
  esac
}

# The tester is not sandboxed by design: it drives the browser and the simulator, so it gets curl, python3,
# osascript and agtermctl without a prompt. AG_TEST_EXTRA_TOOLS (comma-separated) adds more allowed tools,
# for example mcp__plugin_figma_figma__* to compare with mockups.
claude_tools() {
  local dir=$1
  echo "Read,Glob,Grep,ToolSearch,Skill,Write(/$dir/**),mcp__claude-in-chrome__*,mcp__computer-use__*,Bash(git:*),Bash(ls:*),Bash(cat:*),Bash(rg:*),Bash(mkdir:*),Bash(cp:*),Bash(touch:*),Bash(curl:*),Bash(xcrun:*),Bash(sips:*),Bash(screencapture:*),Bash(lsof:*),Bash(pbcopy:*),Bash(osascript:*),Bash(python3:*),Bash(agtermctl:*),Bash(bash $SCRIPT:*)${AG_TEST_EXTRA_TOOLS:+,$AG_TEST_EXTRA_TOOLS}"
}

agc_env() {
  local parent=${AGC_PARENT_SESSION:-$CLAUDE_CODE_SESSION_ID}
  case $parent in *[!A-Za-z0-9_.:-]*) parent="" ;; esac
  [ -n "$parent" ] && echo "export AGC_PARENT_SESSION=\"$parent\""
  echo "export AGC_ROLE=$1"
  [ -n "$parent" ] && echo '"$HOME/.agents-control/bin/agc" child-register >/dev/null 2>&1 || true'
}

# run.sh starts in a new agterm tab under zsh. Every value that comes from outside (repo path, run folder,
# tab name, binaries, models) is written as a %q-quoted assignment, and the body below is a quoted heredoc
# that only reads these variables: a path with $(...), a backtick or a quote stays text and never runs.
write_runner() {
  local adir=$1 agent=$2 repo=$3 dir=$4 name=$5 role=$6
  local task bin model="" effort=""
  task=$(msg "Прочитай задание в файле $adir/prompt.md и выполни его целиком." "Read the assignment in the file $adir/prompt.md and do all of it.")
  case $agent in
    claude) bin=$CLAUDE_BIN ;;
    codex) bin=$CODEX_BIN ;;
  esac
  if [ "$agent" = claude ] && [ "$role" = worker ]; then model=$WORKER_MODEL; effort=$WORKER_EFFORT; fi
  {
    agc_env testing
    printf 'export AG_TEST_EXTRA_TOOLS=%q\n' "${AG_TEST_EXTRA_TOOLS:-}"
    printf 'repo=%q\ndir=%q\nadir=%q\nname=%q\nbin=%q\ntask=%q\nmodel=%q\neffort=%q\ntools=%q\n' \
      "$repo" "$dir" "$adir" "$name" "$bin" "$task" "$model" "$effort" "$(claude_tools "$dir")"
    case $agent in
      claude)
        cat <<'EOF'
cd "$repo" || exit 1
extra=()
[ -n "$model" ] && extra+=(--model "$model" --effort "$effort")
"$bin" "$task" --chrome "${extra[@]}" --name "$name" --add-dir "$dir" --allowedTools "$tools" --disallowedTools "Edit,NotebookEdit"
EOF
        ;;
      codex)
        cat <<'EOF'
export PATH="$(dirname "$bin"):$PATH"
cd "$repo" || exit 1
"$bin" -C "$repo" --add-dir "$dir" -s workspace-write -a on-request -c sandbox_workspace_write.network_access=true "$task"
EOF
        ;;
    esac
    cat <<'EOF'
echo $? > "$adir/exit"
exec zsh -l
EOF
  } > "$adir/run.sh"
}

open_tab() {
  local adir=$1 repo=$2 tab=$3 after=$4 id
  id=$(ctl session new --cwd "$repo" --name "$tab" --no-select \
    ${after:+--after "$after"} \
    --command "zsh -l $(printf %q "$adir/run.sh")" 2>&1) || die "session create failed ($tab): $id"
  id=$(printf '%s' "$id" | tail -1)
  echo "$id" > "$adir/session"
  echo "$tab" > "$adir/tab"
  echo "$id"
}

memory_dir() {
  local repo=$1 main
  main=$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)
  [ -n "$main" ] && repo=$(dirname "$main")
  echo "$HOME/.claude/projects/$(printf '%s' "$repo" | sed 's#[^A-Za-z0-9]#-#g')/memory"
}

common_rules() {
  "common_rules_$AGC_LANG" "$@"
}

common_rules_en() {
  local adir=$1 memdir=$2
  cat <<EOF
## Common rules

- Do not change the code, do not commit and do not push anything. Do not start, restart or stop the dev server.
- Write all your files (cases, report, screenshots in the shots/ subfolder) only to $adir.
- If there are project rules (CLAUDE.md, AGENTS.md, .claude/rules/*.md) — follow them. If there are notes in $memdir/*.md — first look at MEMORY.md there and read the notes about test accounts, the browser, the simulator and known pitfalls.
- Browser. Claude: Claude in Chrome — first the claude-in-chrome skill, load all the tools you need with one ToolSearch call, then tabs_context_mcp and your own new tab (tabs_create_mcp). Codex: your browser (the browser plugin / playwright MCP). Chrome can be shared with other sessions: do not touch or close tabs of others; the window can be resized by someone else — take a fresh screenshot before each click.
- Claude in Chrome tab group. If you opened a tab group and at the end closed all your tabs in it, delete the group too: do not leave an empty group. After you close the last tab, check with tabs_context_mcp that the group is gone. Do not touch groups and tabs of others.
- If the page runs old code after a server rebuild, remove the service worker and the caches on this origin (navigator.serviceWorker.getRegistrations() → unregister, caches.keys() → delete) and reload.
- Mobile width in Chrome: if resize_window does not change innerWidth, use a same-origin iframe 360–390px wide on top of the page. The iframe adds entries to the shared history of the tab: check "back" and closing of modals through history.back() without the iframe.
- Check API errors by replacing window.fetch in the page; keep the original and put it back after the case.
- Work autonomously: the user is not around, do not ask them questions and do not wait for an answer. What you cannot check yourself (no access, a login or sign-up is needed, an external service) — mark BLOCKED with the reason and go on with the other cases.
- Data: before you change anything, record the initial state (through the API), create only your own entities with the prefix "QA <time>", do not change or delete data of others or existing data of the user. At the end delete everything you created, restore what you changed and compare with the initial state through the API.
- Do not buy or pay for anything, do not send messages to real people, do not enter passwords at external login providers (Google, Firebase and the like). A login is needed and there is no session — the case is BLOCKED with the reason.
- iOS Simulator (Claude only, only cases marked I): create your own device (xcrun simctl create … with the latest iOS runtime), the window is Device Hub (bundle id com.apple.dt.Devices) through computer use, enter text through the clipboard or JS. Only one worker tests iOS at a time. At the end shut down and delete your device. Do not touch the computer use lock of other sessions: busy — BLOCKED.
- Case statuses: PASS / FAIL / BLOCKED / N/A. Each FAIL has steps, expected, actual and evidence (a screenshot in $adir/shots/ or an API response).
EOF
}

common_rules_ru() {
  local adir=$1 memdir=$2
  cat <<EOF
## Общие правила

- Код не меняй, ничего не коммить и не пушь. Дев-сервер не запускай, не перезапускай и не останавливай.
- Все свои файлы (кейсы, отчёт, скриншоты в подпапке shots/) пиши только в $adir.
- Если есть правила проекта (CLAUDE.md, AGENTS.md, .claude/rules/*.md) — соблюдай их. Если есть заметки $memdir/*.md — сначала посмотри MEMORY.md там и прочитай заметки про тестовые аккаунты, браузер, симулятор и известные ловушки.
- Браузер. Claude: Claude in Chrome — сначала скилл claude-in-chrome, все нужные инструменты загрузи одним вызовом ToolSearch, затем tabs_context_mcp и своя новая вкладка (tabs_create_mcp). Codex: твой браузер (плагин browser / playwright MCP). Chrome может быть общим с другими сессиями: чужие вкладки не трогай и не закрывай, окно могут ресайзнуть — перед каждым кликом делай свежий скриншот.
- Группа вкладок Claude in Chrome. Если ты открыл группу вкладок и в конце закрыл в ней все свои вкладки, удали и саму группу: пустую группу не оставляй. После закрытия последней вкладки проверь через tabs_context_mcp, что группы больше нет. Чужие группы и вкладки не трогай.
- Если страница исполняет старый код после пересборки сервера, сними service worker и кэши на этом origin (navigator.serviceWorker.getRegistrations() → unregister, caches.keys() → delete) и перезагрузи.
- Мобильная ширина в Chrome: если resize_window не меняет innerWidth, используй same-origin iframe шириной 360–390px поверх страницы. iframe добавляет записи в общую историю вкладки: «назад» и закрытие модалок через history.back() проверяй без iframe.
- Ошибки API проверяй подменой window.fetch в странице, сохранив оригинал и вернув его после кейса.
- Работай автономно: пользователя рядом нет, вопросов ему не задавай и ответа не жди. Что не можешь проверить сам (нет доступа, нужен вход или регистрация, внешний сервис) — помечай BLOCKED с причиной и продолжай остальные кейсы.
- Данные: перед изменениями запиши исходное состояние (через API), создавай только свои сущности с префиксом «QA <время>», чужие и существующие данные пользователя не меняй и не удаляй. В конце всё созданное удали, изменённое верни и сверь с исходным состоянием через API.
- Ничего не покупай и не оплачивай, не отправляй сообщения реальным людям, не вводи пароли во внешних провайдерах входа (Google, Firebase и т.п.). Нужен логин, а сессии нет — кейс BLOCKED с причиной.
- iOS Simulator (только Claude, только кейсы с пометкой I): создай своё устройство (xcrun simctl create … с последним рантаймом iOS), окно — Device Hub (bundle id com.apple.dt.Devices) через computer use, текст вводи через буфер или JS. Одновременно iOS тестирует только один исполнитель. В конце выключи и удали своё устройство. Lock computer use других сессий не трогай: занято — BLOCKED.
- Статусы кейсов: PASS / FAIL / BLOCKED / N/A. У каждого FAIL — шаги, ожидание, факт и доказательство (скриншот в $adir/shots/ или ответ API).
EOF
}

# The Figma step is in the prompt only when the Figma tools are allowed through AG_TEST_EXTRA_TOOLS.
figma_ru() { case ${AG_TEST_EXTRA_TOOLS:-} in *figma*) printf ' %s' "Если в описании есть макеты — визуальную сверку через Figma MCP (только чтение)." ;; esac; }
figma_en() { case ${AG_TEST_EXTRA_TOOLS:-} in *figma*) printf ' %s' "If the description has mockups — a visual comparison through Figma MCP (read only)." ;; esac; }

# The prompt functions read the locals of their caller: repo, scope, subs, url, dir, adir, agent_ios, memdir (lead), wdir, ios, prompt (worker).
lead_prompt_ru() {
  echo "# Задание: ведущий QA-тестировщик"
  echo
  echo "Протестируй в браузере изменения в репозитории $repo и выдай отчёт. Ты — ведущий: составляешь тест-кейсы, раздаёшь их исполнителям, перепроверяешь провалы и пишешь итог."
  echo
  echo "Что тестируем: $scope"
  if [ -n "$subs" ]; then
    echo
    echo "Изменения в git-сабмодулях — тоже в объёме:"
    echo "$subs"
  fi
  echo
  echo "Приложение уже запущено: $url"
  if [ $agent_ios = 1 ]; then
    echo "Нужна ещё проверка в iOS Simulator (Safari, тот же адрес; если localhost не открывается — 127.0.0.1)."
  fi
  if [ -s "$dir/context.md" ]; then
    echo
    echo "Описание задачи и вводные от пользователя — $dir/context.md. Прочитай целиком: требования, макеты, тестовые аккаунты и ограничения оттуда обязательны."
  else
    echo
    echo "Описания задачи нет: восстанови назначение изменений по диффу, сообщениям коммитов и названию ветки."
  fi
  echo
  echo "## Шаги"
  echo
  echo "1. Разберись в изменениях: прочитай дифф целиком, найди затронутые экраны, флоу, роуты и API."
  echo "2. Составь тест-кейсы в $adir/test-cases.md: таблица ID | Где (C — браузер$( [ $agent_ios = 1 ] && echo ', I — iOS Simulator')) | Шаги | Ожидаемый результат. Покрой каждое требование из описания задачи, основные сценарии, граничные случаи и валидацию, ошибки API (подменой fetch), мобильную и десктопную ширину, навигацию «назад», регрессии в местах, которые задевает дифф.$(figma_ru) Если тест-кейсы уже даны в описании — возьми их за основу и дополни."
  echo "3. Раздай кейсы исполнителям — новые вкладки agterm. Группируй по экранам, 6–12 кейсов на исполнителя, одновременно не больше 3 браузерных исполнителей$( [ $agent_ios = 1 ] && echo ' и 1 iOS-исполнителя (iOS-кейсы отдавай одному исполнителю с флагом --ios)'). Для каждого напиши файл-задание: какие кейсы (полностью: шаги и ожидание), адрес приложения, нужные аккаунты и данные, что именно проверить визуально. Общие правила и формат отчёта скрипт допишет сам. Запуск:"
  echo
  echo "   bash $SCRIPT worker $adir --name <коротко-латиницей> --prompt <файл-задание>$( [ $agent_ios = 1 ] && echo ' [--ios]')"
  echo
  echo "   Вывод — строка \`worker <name> <session-id> <папка исполнителя>\`."
  echo "4. Жди исполнителей в фоне (Bash с run_in_background, не опрашивай вручную): \`bash $SCRIPT wait $adir/workers 5400\`. Итог — строка на исполнителя: \`agent <name> done|failed|timeout <report.md>\`. При failed посмотри вкладку (\`agtermctl session text --target <id>\`) и при необходимости перезапусти кейсы новым исполнителем или прогони сам."
  echo "5. Прочитай отчёты исполнителей, затем закрой их вкладки: \`bash $SCRIPT close $adir/workers\`. Каждый FAIL и спорный BLOCKED перепроверь сам: исключи артефакты теста (старый код из service worker, чужой ресайз окна, история iframe, параллельные тесты на тех же данных) и ложные срабатывания."
  echo "6. Убедись, что данные восстановлены и тестовые сущности удалены$( [ $agent_ios = 1 ] && echo ', симуляторы исполнителей удалены') — если нет, доделай уборку сам."
  [ "$STYLE_RULES" = 1 ] && echo "Отчеты и итог пиши на УТР (упрощенный технический русский): короткие простые предложения, без канцелярита."
  echo "7. Напиши итог в $adir/report.md: сводка (сколько PASS / FAIL / BLOCKED / N/A), таблица всех кейсов (ID | статус | факт | доказательство), список подтверждённых багов (шаги, ожидание, факт, доказательство, где вероятная причина — фронт или бэкенд), отклонённые после перепроверки провалы с причиной, состояние уборки."
  echo "8. Последний шаг — \`touch $adir/done\`. После него ничего не делай."
  echo
  common_rules "$adir" "$memdir"
}

lead_prompt_en() {
  echo "# Assignment: lead QA tester"
  echo
  echo "Test the changes in the repository $repo in the browser and produce a report. You are the lead: you write the test cases, hand them out to workers, recheck the failures and write the result."
  echo
  echo "What we test: $scope"
  if [ -n "$subs" ]; then
    echo
    echo "Changes in git submodules are in scope too:"
    echo "$subs"
  fi
  echo
  echo "The app is already running: $url"
  if [ $agent_ios = 1 ]; then
    echo "A check in iOS Simulator is also needed (Safari, the same address; if localhost does not open — 127.0.0.1)."
  fi
  if [ -s "$dir/context.md" ]; then
    echo
    echo "The task description and the input from the user — $dir/context.md. Read it in full: the requirements, mockups, test accounts and limits from it are mandatory."
  else
    echo
    echo "There is no task description: work out the purpose of the changes from the diff, the commit messages and the branch name."
  fi
  echo
  echo "## Steps"
  echo
  echo "1. Understand the changes: read the whole diff, find the affected screens, flows, routes and API."
  echo "2. Write the test cases to $adir/test-cases.md: a table ID | Where (C — browser$( [ $agent_ios = 1 ] && echo ', I — iOS Simulator')) | Steps | Expected result. Cover each requirement of the task description, the main scenarios, edge cases and validation, API errors (by replacing fetch), mobile and desktop width, \"back\" navigation, regressions in the places the diff touches.$(figma_en) If the description already gives test cases — take them as the base and extend them."
  echo "3. Hand the cases out to workers — new agterm tabs. Group by screen, 6–12 cases per worker, at most 3 browser workers at a time$( [ $agent_ios = 1 ] && echo ' and 1 iOS worker (give the iOS cases to one worker with the --ios flag)'). For each worker write an assignment file: which cases (in full: steps and expected result), the app address, the accounts and data needed, what exactly to check visually. The script adds the common rules and the report format itself. Launch:"
  echo
  echo "   bash $SCRIPT worker $adir --name <short-latin-name> --prompt <assignment-file>$( [ $agent_ios = 1 ] && echo ' [--ios]')"
  echo
  echo "   The output is a line \`worker <name> <session-id> <worker folder>\`."
  echo "4. Wait for the workers in the background (Bash with run_in_background, do not poll by hand): \`bash $SCRIPT wait $adir/workers 5400\`. The result is a line per worker: \`agent <name> done|failed|timeout <report.md>\`. On failed look at the tab (\`agtermctl session text --target <id>\`) and, if needed, rerun the cases with a new worker or run them yourself."
  echo "5. Read the reports of the workers, then close their tabs: \`bash $SCRIPT close $adir/workers\`. Recheck each FAIL and each doubtful BLOCKED yourself: rule out test artifacts (old code from the service worker, a window resize by someone else, iframe history, parallel tests on the same data) and false positives."
  echo "6. Make sure the data is restored and the test entities are deleted$( [ $agent_ios = 1 ] && echo ', and the simulators of the workers are deleted') — if not, finish the cleanup yourself."
  [ "$STYLE_RULES" = 1 ] && echo "Write the reports and the result in plain technical English: short simple sentences, no officialese."
  echo "7. Write the result to $adir/report.md: a summary (how many PASS / FAIL / BLOCKED / N/A), a table of all cases (ID | status | actual | evidence), a list of confirmed bugs (steps, expected, actual, evidence, where the likely cause is — frontend or backend), failures rejected after the recheck with the reason, the state of the cleanup."
  echo "8. The last step — \`touch $adir/done\`. Do nothing after it."
  echo
  common_rules "$adir" "$memdir"
}

worker_prompt_ru() {
  echo "# Задание: QA-исполнитель"
  echo
  echo "Прогони тест-кейсы ниже и запиши отчёт. Новые кейсы не придумывай, кроме очевидных проверок рядом с упавшим кейсом."
  [ $ios = 1 ] && echo "Кейсы с пометкой I проверяй в iOS Simulator."
  echo
  cat "$prompt"
  echo
  common_rules "$wdir" "$memdir"
  echo
  echo "## Отчёт"
  echo
  echo "Запиши $wdir/report.md: таблица ID | статус | факт | доказательство; отдельно список найденных багов (шаги, ожидание, факт, доказательство); что создал и как убрал, итог сверки данных. Последний шаг — \`touch $wdir/done\`. После него ничего не делай."
}

worker_prompt_en() {
  echo "# Assignment: QA worker"
  echo
  echo "Run the test cases below and write a report. Do not invent new cases, except obvious checks next to a failed case."
  [ $ios = 1 ] && echo "Check the cases marked I in iOS Simulator."
  echo
  cat "$prompt"
  echo
  common_rules "$wdir" "$memdir"
  echo
  echo "## Report"
  echo
  echo "Write $wdir/report.md: a table ID | status | actual | evidence; separately a list of the bugs found (steps, expected, actual, evidence); what you created and how you removed it, the result of the data comparison. The last step — \`touch $wdir/done\`. Do nothing after it."
}

cmd_start() {
  local mode=raw ref="" name="" repo="" agents="claude" context="" url="" ios=0
  while [ $# -gt 0 ]; do
    case $1 in
      --context) context=$2; [ -s "$context" ] || die "context file is empty or missing: $context"; shift ;;
      --url) url=$2; shift ;;
      --ios) ios=1 ;;
      --raw) mode=raw ;;
      --branch) mode=branch; if [ -n "$2" ] && [[ $2 != --* ]]; then ref=$2; shift; fi ;;
      --commit) mode=commit; if [ -n "$2" ] && [[ $2 != --* ]]; then ref=$2; shift; fi ;;
      --codex) agents="codex" ;;
      --claude) agents="claude" ;;
      --both) agents="claude codex" ;;
      --name) name=$2; shift ;;
      --repo) repo=$2; shift ;;
      *) die "unknown argument: $1" ;;
    esac
    shift
  done

  [ -n "$url" ] || die "--url is required: the base URL of the running app"
  [ $ios = 1 ] && [ "$agents" = codex ] && die "--ios needs Claude: use --claude or --both"
  [ -x "$AGTERMCTL" ] || die "agtermctl not found (set AGTERMCTL)"
  "$AGTERMCTL" version </dev/null >/dev/null 2>&1 || die "agterm is not running or its control socket is unreachable"
  command -v jq >/dev/null || die "jq not on PATH"
  local a
  for a in $agents; do check_agent "$a"; done

  repo=$(git -C "${repo:-$PWD}" rev-parse --show-toplevel 2>/dev/null) || die "not a git repository"
  local branch head scope range subs memdir
  branch=$(git -C "$repo" branch --show-current)
  head=$(git -C "$repo" rev-parse --short HEAD)
  memdir=$(memory_dir "$repo")

  case $mode in
    branch)
      ref=${ref:-$(default_base "$repo")}
      git -C "$repo" rev-parse --verify -q "$ref" >/dev/null || die "base not found: $ref"
      range="$ref...HEAD"
      scope=$(msg "изменения ветки ${branch:-HEAD} относительно $ref: \`git diff $ref...HEAD\`, коммиты — \`git log $ref..HEAD\`." \
        "the changes of branch ${branch:-HEAD} against $ref: \`git diff $ref...HEAD\`, commits — \`git log $ref..HEAD\`.")
      ;;
    commit)
      ref=$(git -C "$repo" rev-parse --short "${ref:-HEAD}") || die "commit not found"
      range="$ref^!"
      scope=$(msg "изменения коммита $ref: \`git show $ref\`." "the changes of commit $ref: \`git show $ref\`.")
      ;;
    raw)
      range=""
      scope=$(msg "незакоммиченные изменения рабочего дерева (ветка ${branch:-detached}, HEAD $head): \`git diff HEAD\` и новые неотслеживаемые файлы из \`git status --porcelain\` — прочитай их целиком." \
        "the uncommitted changes of the working tree (branch ${branch:-detached}, HEAD $head): \`git diff HEAD\` and the new untracked files from \`git status --porcelain\` — read them in full.")
      ;;
  esac
  subs=$(submodule_notes "$repo" "$mode" "$range")

  local dir base root
  root=$(runs_root) || exit 1
  dir=$(mktemp -d "$root/ag-test.XXXXXX") || die "mktemp failed"
  dir=$(cd "$dir" && pwd -P)
  base=${name:-test-$mode-$(date +%H%M%S)}
  [ -n "$context" ] && cp "$context" "$dir/context.md"

  printf 'dir\t%s\nmode\t%s\nscope\t%s\nurl\t%s\n' "$dir" "$mode" "${range:-working tree}" "$url"
  local adir tab id agent_ios
  for a in $agents; do
    adir="$dir/$a"
    mkdir -p "$adir/workers" "$adir/shots"
    echo "$a" > "$adir/agent"
    agent_ios=0
    [ $ios = 1 ] && [ "$a" = claude ] && agent_ios=1
    "lead_prompt_$AGC_LANG" > "$adir/prompt.md"
    tab="$base-$a"
    write_runner "$adir" "$a" "$repo" "$dir" "$tab" lead
    id=$(open_tab "$adir" "$repo" "$tab" "${AGTERM_SESSION_ID:-}") || exit 1
    printf 'agent\t%s\t%s\t%s\t%s\n' "$a" "$tab" "$id" "$adir/report.md"
  done
}

cmd_worker() {
  local lead=$1; shift
  local name="" prompt="" ios=0
  [ -d "$lead/workers" ] || die "not a lead dir: $lead"
  while [ $# -gt 0 ]; do
    case $1 in
      --name) name=$2; shift ;;
      --prompt) prompt=$2; [ -s "$prompt" ] || die "prompt file is empty or missing: $prompt"; shift ;;
      --ios) ios=1 ;;
      *) die "unknown argument: $1" ;;
    esac
    shift
  done
  [ -n "$name" ] && [ -n "$prompt" ] || die "usage: worker <lead-dir> --name N --prompt FILE [--ios]"
  local agent dir repo wdir tab after memdir id
  agent=$(cat "$lead/agent")
  [ $ios = 1 ] && [ "$agent" != claude ] && die "--ios needs a Claude worker"
  check_agent "$agent"
  dir=$(dirname "$lead")
  repo=$(git -C "$PWD" rev-parse --show-toplevel 2>/dev/null) || repo=$PWD
  memdir=$(memory_dir "$repo")
  wdir="$lead/workers/$name"
  [ -e "$wdir" ] && die "worker exists: $name"
  mkdir -p "$wdir/shots"
  echo "$agent" > "$wdir/agent"
  "worker_prompt_$AGC_LANG" > "$wdir/prompt.md"
  tab="$(cat "$lead/tab" 2>/dev/null || basename "$lead")-$name"
  after=$(cat "$lead/session" 2>/dev/null)
  write_runner "$wdir" "$agent" "$repo" "$dir" "$tab" worker
  id=$(open_tab "$wdir" "$repo" "$tab" "$after") || exit 1
  printf 'worker\t%s\t%s\t%s\n' "$name" "$id" "$wdir"
}

session_alive() {
  ctl tree --json 2>/dev/null | jq -e --arg t "$1" '[.result.tree.workspaces[].sessions[] | select(.id == $t)] | length > 0' >/dev/null
}

agent_status() {
  local adir=$1
  if [ -f "$adir/done" ]; then
    [ -s "$adir/report.md" ] && echo done || echo failed
  elif [ -f "$adir/exit" ]; then
    echo failed
  elif [ -f "$adir/session" ] && ! session_alive "$(cat "$adir/session")"; then
    echo failed
  else
    echo running
  fi
}

cmd_wait() {
  local dir=$1 timeout=${2:-5400} i=0 adir pending
  [ -d "$dir" ] || die "no such dir: $dir"
  while :; do
    pending=0
    for adir in "$dir"/*/; do
      [ -f "$adir/agent" ] || continue
      [ "$(agent_status "$adir")" = running ] && pending=1
    done
    [ $pending = 0 ] && break
    [ $i -ge "$timeout" ] && break
    sleep 15; i=$((i + 15))
  done
  local st
  for adir in "$dir"/*/; do
    [ -f "$adir/agent" ] || continue
    st=$(agent_status "$adir")
    [ "$st" = running ] && st=timeout
    printf 'agent\t%s\t%s\t%s\n' "$(basename "$adir")" "$st" "${adir%/}/report.md"
  done
}

close_one() {
  local adir=$1 a id
  a=$(basename "$adir")
  [ -f "$adir/session" ] || return 0
  id=$(cat "$adir/session")
  if [ "$(agent_status "$adir")" = running ]; then
    printf 'kept\t%s\t%s\trunning\n' "$a" "$id"
    return 0
  fi
  ctl session text --target "$id" --all > "$adir/log.txt" 2>/dev/null
  if ctl session close --target "$id" >/dev/null 2>&1; then
    printf 'closed\t%s\t%s\t%s\n' "$a" "$id" "${adir%/}/log.txt"
  else
    printf 'gone\t%s\t%s\n' "$a" "$id"
  fi
  rm -f "$adir/session"
}

cmd_close() {
  local dir=$1 adir wdir
  [ -d "$dir" ] || die "no such dir: $dir"
  for adir in "$dir"/*/; do
    [ -f "$adir/agent" ] || continue
    if [ -d "$adir/workers" ]; then
      for wdir in "$adir"/workers/*/; do
        [ -f "$wdir/agent" ] && close_one "$wdir"
      done
    fi
    close_one "$adir"
  done
}

case ${1:-} in
  start) shift; cmd_start "$@" ;;
  runner) shift; write_runner "$@" ;; # writes run.sh only, to check it without agterm
  worker) shift; cmd_worker "$@" ;;
  wait) shift; cmd_wait "$@" ;;
  close) shift; cmd_close "$@" ;;
  *) die "usage: ag-test.sh start --url URL [--claude|--codex|--both] [--ios] [--raw|--branch [base]|--commit [sha]] [--context FILE] [--name N] [--repo PATH] | worker <lead-dir> --name N --prompt FILE [--ios] | wait <dir> [timeout_s] | close <dir>" ;;
esac
