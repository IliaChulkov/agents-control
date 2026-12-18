#!/usr/bin/env bash
set -o pipefail

WIN=${AGTERM_WINDOW_ID:-active}
CODEX_BIN=${CODEX_BIN:-$(command -v codex 2>/dev/null)}
CLAUDE_BIN=${CLAUDE_BIN:-$(command -v claude 2>/dev/null || echo "$HOME/.local/bin/claude")}

AGC_LANG="${AGC_LANG:-$("${AGC_HOME:-$HOME/.agents-control}/bin/agc" lang 2>/dev/null || true)}"
case "$AGC_LANG" in ru|en) ;; *) AGC_LANG=en ;; esac
msg() { if [ "$AGC_LANG" = ru ]; then printf '%s' "$1"; else printf '%s' "$2"; fi; }

# House-style review rules (no new code comments, the writing style of the answer) apply only when the user
# installed the optional style rules: "rules": { "style": true } in config.json. Off without the key.
STYLE_RULES=0
[ "$(jq -r '.rules.style // false' "${AGC_HOME:-$HOME/.agents-control}/config.json" 2>/dev/null)" = true ] && STYLE_RULES=1

# The Claude reviewer is read-only: it gets the read tools and only these git subcommands. A git option before
# the subcommand (git -c, git -C, --git-dir) matches no rule here, so text inside the reviewed code cannot
# turn "git" into a way to run a command. The deny list repeats that and blocks the flags that run a program
# or write a file after an allowed subcommand. In -p mode a tool call that is not allowed is refused.
REVIEW_ALLOWED='Read,Grep,Glob,Bash(ls:*),Bash(cd:*),Bash(git diff:*),Bash(git log:*),Bash(git show:*),Bash(git status:*),Bash(git blame:*),Bash(git ls-files:*),Bash(git rev-parse:*),Bash(git merge-base:*),Bash(git branch --show-current),Bash(git submodule status:*),Bash(git --no-pager diff:*),Bash(git --no-pager log:*),Bash(git --no-pager show:*)'
REVIEW_DENIED='Edit,Write,NotebookEdit,Bash(git -c:*),Bash(git -C:*),Bash(git * --ext-diff*),Bash(git * --textconv*),Bash(git * --open-files-in-pager*),Bash(git * --output*),Bash(git difftool*),Bash(git mergetool*),Bash(*GIT_*=*)'

die() { echo "error: $*" >&2; exit 1; }

runs_root() {
  local root=${AG_RUNS_DIR:-$HOME/.agents-control/runs}
  mkdir -p "$root" || die "cannot create $root"
  find "$root" -mindepth 1 -maxdepth 1 -type d \( -name 'ag-test.*' -o -name 'ag-review.*' \) -mtime +7 -exec rm -rf {} + 2>/dev/null || true
  (cd "$root" && pwd -P)
}
nap() { perl -e "select(undef,undef,undef,$1)"; }
AGTERMCTL=${AGTERMCTL:-$(command -v agtermctl 2>/dev/null || echo /Applications/agterm.app/Contents/MacOS/agtermctl)}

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
  awk -v range="$1" -v changed="$(msg 'указатель сабмодуля изменён' 'submodule pointer changed')" -v also="$(msg 'ревьюй и этот диапазон' 'review this range too')" \
    '/^diff --git/{p=$3} /^-Subproject commit/{o=$3} /^\+Subproject commit/{sub(/^a\//,"",p); print "- " p ": " changed " " o " → " $3 " — " also " (git diff " range " --submodule=diff -- " p ")"}'
}

submodule_notes() {
  local repo=$1 mode=$2 range=$3 dirty plus
  dirty=$(msg 'незакоммиченные изменения' 'uncommitted changes')
  plus=$(msg 'плюс untracked из' 'plus untracked files from')
  if [ "$mode" = raw ]; then
    git -C "$repo" submodule foreach --quiet 'if [ -n "$(git status --porcelain)" ]; then echo "- $sm_path: '"$dirty"' (cd $sm_path && git diff HEAD, '"$plus"' cd $sm_path && git status --porcelain)"; fi' 2>/dev/null
    git -C "$repo" diff HEAD --submodule=short 2>/dev/null | pointer_changes HEAD
  else
    git -C "$repo" diff "$range" --submodule=short 2>/dev/null | pointer_changes "$range"
  fi
}

check_agent() {
  case $1 in
    codex)
      [ -x "$CODEX_BIN" ] || die "codex not found (set CODEX_BIN)"
      "$CODEX_BIN" exec --help 2>/dev/null | grep -q -- "--output-last-message" || die "codex at $CODEX_BIN is too old: no exec --output-last-message (set CODEX_BIN)"
      ;;
    claude)
      [ -x "$CLAUDE_BIN" ] || die "claude not found (set CLAUDE_BIN)"
      ;;
  esac
}

agc_env() {
  local parent=${AGC_PARENT_SESSION:-$CLAUDE_CODE_SESSION_ID}
  case $parent in *[!A-Za-z0-9_.:-]*) parent="" ;; esac
  [ -n "$parent" ] && echo "export AGC_PARENT_SESSION=\"$parent\""
  echo "export AGC_ROLE=$1"
  [ -n "$parent" ] && echo '"$HOME/.agents-control/bin/agc" child-register >/dev/null 2>&1 || true'
}

write_extractor() {
  cat > "$1/extract.pl" <<'PERL'
use strict;
use JSON::PP;
use open qw(:std :encoding(UTF-8));
my $t = do { local $/; <> } // '';
my @c = ($t);
push @c, $1 while $t =~ /```(?:json)?[ \t]*\n(.*?)```/sg;
push @c, $1 while $t =~ /^(\[.*?^\])[ \t]*$/msg;
push @c, $1 if $t =~ /(\[.*\])/s;
for my $s (@c) {
  my $v = eval { JSON::PP->new->decode($s) };
  if (ref $v eq 'ARRAY') { print JSON::PP->new->canonical->encode($v); exit 0; }
}
exit 1;
PERL
}

# run.sh starts in a new agterm tab under zsh. Every value that comes from outside (repo path, run folder,
# binaries) is written as a %q-quoted assignment, and the body below is a quoted heredoc that only reads
# these variables: a path with $(...), a backtick or a quote stays text and never runs.
write_runner() {
  local agent=$1 repo=$2 dir=$3 adir=$3/$1 json=$4 bin
  mkdir -p "$adir"
  case $agent in
    codex) bin=$CODEX_BIN ;;
    claude) bin=$CLAUDE_BIN ;;
  esac
  {
    agc_env review
    printf 'ctl_bin=%q\nkeep_open=%q\n' "$AGTERMCTL" "${AG_REVIEW_KEEP_OPEN:-0}"
    printf 'repo=%q\ndir=%q\nadir=%q\njson=%q\nbin=%q\nresult=%q\nallowed=%q\ndenied=%q\n' \
      "$repo" "$dir" "$adir" "$json" "$bin" "$(msg 'результат' 'result')" "$REVIEW_ALLOWED" "$REVIEW_DENIED"
    echo 'cd "$repo" || exit 1'
    case $agent in
      codex)
        cat <<'EOF'
"$bin" exec -s read-only -C "$repo" -o "$adir/review.md" - < "$dir/prompt.md"
code=$?
EOF
        ;;
      claude)
        cat <<'EOF'
"$bin" -p --allowedTools "$allowed" --disallowedTools "$denied" < "$dir/prompt.md" | tee "$adir/review.md"
code=${pipestatus[1]}
EOF
        ;;
    esac
    cat <<'EOF'
if [ -n "$json" ]; then perl "$dir/extract.pl" "$adir/review.md" > "$json.tmp"; mv "$json.tmp" "$json"; fi
echo $code > "$adir/exit"
echo
echo "REVIEW_EXIT=$(cat "$adir/exit") — $result: $adir/review.md"
if [[ "$code" == 0 && -s "$adir/review.md" && -z "$json" && "$keep_open" != 1 && -n "$AGTERM_SESSION_ID" ]]; then
  sleep 60
  if "$ctl_bin" session text --target "$AGTERM_SESSION_ID" --window "$AGTERM_WINDOW_ID" --all > "$adir/auto.log" 2>/dev/null; then
    mv "$adir/auto.log" "$adir/log.txt" && exit 0
  fi
fi
exec zsh -l
EOF
  } > "$adir/run.sh"
}

style_ru() { [ "$STYLE_RULES" = 1 ] && printf ' %s' "Пиши на УТР (упрощенный технический русский): короткие простые предложения, действительный залог, без канцелярита."; }
style_en() { [ "$STYLE_RULES" = 1 ] && printf ' %s' "Write in plain technical English: short simple sentences, active voice, no officialese."; }

# The prompt functions read the locals of cmd_start: repo, scope, subs, context, json.
prompt_ru() {
  echo "Проведи код-ревью в репозитории $repo."
  echo
  echo "Что ревьюить: $scope"
  if [ -n "$paths_json" ]; then
    echo "Проверяй только перечисленные файлы, включая новые. Остальные изменения не комментируй. Список путей в JSON $paths_json"
  elif [ -n "$subs" ]; then
    echo
    echo "Git-сабмодули с изменениями — ревьюй их тоже:"
    echo "$subs"
  else
    echo "Проверь и git-сабмодули (git submodule status): если в рамках этого объёма изменений их указатель или содержимое менялись — ревьюй и их."
  fi
  echo
  echo "Если в репозитории есть правила проекта (CLAUDE.md, AGENTS.md, .claude/rules/*.md, .cursor/rules) — учитывай их."
  echo "Ищи баги, регрессии, гонки, неучтённые edge cases, утечки, проблемы безопасности, нарушения правил проекта, риски для прода. Не придирайся к стилю и форматированию."
  echo
  echo "Отдельно проверь:"
  [ "$STYLE_RULES" = 1 ] && echo "- Комментарии. В ревьюемых изменениях не должно быть новых комментариев в коде: поясняющих, очевидных, заголовков секций, TODO, закомментированного кода. Исключение — директивы, без которых не работает тулчейн (pragma, eslint-disable, @ts-expect-error, shebang и т. п.). Уровень [LOW]; все такие места одного файла — одним пунктом со списком строк."
  echo "- Дублирование (рефакторинг-ревью). Только существенное и релевантное: (1) одна и та же нетривиальная логика написана в изменениях дважды; (2) добавлена новая функция, компонент, хук, утилита, тип или константа, хотя в репозитории уже есть такая же или почти такая же — найди её поиском (по имени, сигнатуре, характерным строкам) и укажи путь к существующей. Не отмечай мелкие совпадения в 2–3 строки, похожую структуру без общей логики и не предлагай рефакторинг кода за пределами изменений. Если сомневаешься, что переиспользование упростит код, — не пиши. Уровень [MEDIUM] для явного дубля существующего кода, иначе [LOW]."
  if [ -n "$context" ]; then
    echo "- Полнота требований. Ниже — описание задачи и уточнения пользователя. Сверь изменения с каждым требованием: что реализовано не полностью, не реализовано или сделано не так, как сказано. Отдельно ищи места в коде, которые попадают под требование, но в изменения не вошли (найди их поиском). Такие пункты выводи в секции \`## Полнота требований\`, уровень [HIGH] для невыполненного требования, [MEDIUM] для частично выполненного."
    echo
    echo "### Описание задачи"
    echo
    cat "$context"
    echo
  fi
  echo "Код не меняй и ничего не запускай, кроме чтения и git-команд на чтение (git diff, log, show, status, blame, ls-files; git -c и git -C запрещены), — только ревью (read-only). Изменения сабмодуля смотри через git diff --submodule=diff; если cd <путь> && git ... отклонён, читай изменённые файлы сабмодуля напрямую."
  echo
  if [ -n "$json" ]; then
    echo "Формат ответа строго такой: один JSON-массив и больше ничего, без текста до и после и без \`\`\`. Элемент массива — одно замечание:"
    echo
    echo '{"path": "путь от корня репозитория", "line": 12, "from": 10, "side": "new", "severity": "HIGH", "text": "суть проблемы; сценарий, при котором она проявляется; что предлагаешь"}'
    echo
    echo "- path — файл из ревьюемого диффа, как в \`git diff\` (без a/ и b/)."
    echo "- side — \"new\" для добавленной или неизменной строки (номер в новой версии файла), \"old\" для удаленной строки (номер в старой версии)."
    echo "- line — номер строки в ханке диффа на этой стороне. Для замечания ко всему файлу ставь \"line\": null."
    echo "- from — необязательно: первая строка диапазона, если замечание к строкам from..line."
    echo "- severity — HIGH, MEDIUM или LOW."
    echo "- text — до 2000 символов.$(style_ru) Пути, код и идентификаторы как есть."
    echo
    echo "Общие замечания без файла не пиши. Если замечаний нет — ответь: []"
  else
    echo "Формат ответа строго такой:"
    echo
    echo "## <файл или коммит>"
    echo "- [HIGH|MEDIUM|LOW] путь:строка — суть проблемы; сценарий, при котором она проявляется; что предлагаешь."
    echo
    if [ "$STYLE_RULES" = 1 ]; then
      echo "Пиши на УТР (упрощенный технический русский): короткие простые предложения, действительный залог, без канцелярита. Пути, код и идентификаторы как есть."
      echo
    fi
    echo "Выводи только секции с замечаниями. В конце — секция \`## Общее\` (или «нет»). Если замечаний нет совсем — ответь одной строкой: NO_FINDINGS."
  fi
}

prompt_en() {
  echo "Do a code review in the repository $repo."
  echo
  echo "What to review: $scope"
  if [ -n "$paths_json" ]; then
    echo "Review only the listed files, including new ones. Ignore all other changes. Paths in JSON $paths_json"
  elif [ -n "$subs" ]; then
    echo
    echo "Git submodules with changes — review them too:"
    echo "$subs"
  else
    echo "Check the git submodules too (git submodule status): if their pointer or content changed within this scope — review them as well."
  fi
  echo
  echo "If the repository has project rules (CLAUDE.md, AGENTS.md, .claude/rules/*.md, .cursor/rules) — follow them."
  echo "Look for bugs, regressions, races, missed edge cases, leaks, security problems, violations of the project rules, risks for production. Do not nitpick style and formatting."
  echo
  echo "Check separately:"
  [ "$STYLE_RULES" = 1 ] && echo "- Comments. The reviewed changes must not add new code comments: explanatory, obvious, section headers, TODO, commented-out code. The exception is directives the toolchain needs to work (pragma, eslint-disable, @ts-expect-error, shebang and the like). Level [LOW]; report all such places of one file as one item with a list of lines."
  echo "- Duplication (refactoring review). Only substantial and relevant cases: (1) the same non-trivial logic is written twice in the changes; (2) a new function, component, hook, utility, type or constant is added although the repository already has the same or almost the same one — find it by search (by name, signature, characteristic strings) and give the path to the existing one. Do not report small matches of 2–3 lines or a similar structure without shared logic, and do not propose refactoring of code outside the changes. If you doubt that reuse makes the code simpler — do not report it. Level [MEDIUM] for a clear duplicate of existing code, otherwise [LOW]."
  if [ -n "$context" ]; then
    echo "- Requirement coverage. Below are the task description and the clarifications of the user. Compare the changes with each requirement: what is implemented partly, not implemented, or done differently from what was said. Also look for places in the code that fall under a requirement but are not in the changes (find them by search). Report such items in the section \`## Requirement coverage\`, level [HIGH] for a requirement that is not met, [MEDIUM] for one that is partly met."
    echo
    echo "### Task description"
    echo
    cat "$context"
    echo
  fi
  echo "Do not change the code and do not run anything except reading and read-only git commands (git diff, log, show, status, blame, ls-files; git -c and git -C are denied) — review only (read-only). Look at submodule changes with git diff --submodule=diff; if cd <path> && git ... is refused, read the changed files of the submodule directly."
  echo
  if [ -n "$json" ]; then
    echo "The answer format is strictly this: one JSON array and nothing else, no text before or after and no \`\`\`. An array element is one comment:"
    echo
    echo '{"path": "path from the repository root", "line": 12, "from": 10, "side": "new", "severity": "HIGH", "text": "the problem; the scenario in which it shows up; what you propose"}'
    echo
    echo "- path — a file from the reviewed diff, as in \`git diff\` (without a/ and b/)."
    echo "- side — \"new\" for an added or unchanged line (the number in the new version of the file), \"old\" for a deleted line (the number in the old version)."
    echo "- line — the line number in the diff hunk on this side. For a comment about the whole file use \"line\": null."
    echo "- from — optional: the first line of the range, if the comment is about lines from..line."
    echo "- severity — HIGH, MEDIUM or LOW."
    echo "- text — up to 2000 characters.$(style_en) Keep paths, code and identifiers as they are."
    echo
    echo "Do not write general comments without a file. If there are no comments — answer: []"
  else
    echo "The answer format is strictly this:"
    echo
    echo "## <file or commit>"
    echo "- [HIGH|MEDIUM|LOW] path:line — the problem; the scenario in which it shows up; what you propose."
    echo
    if [ "$STYLE_RULES" = 1 ]; then
      echo "Write in plain technical English: short simple sentences, active voice, no officialese. Keep paths, code and identifiers as they are."
      echo
    fi
    echo "Print only sections that have comments. At the end — a section \`## General\` (or \"none\"). If there are no comments at all — answer with one line: NO_FINDINGS."
  fi
}

cmd_start() {
  local mode=raw ref="" to="" name="" repo="" agents="claude" context="" json=""
  local -a paths=()
  local paths_json="" filter="" specs
  while [ $# -gt 0 ]; do
    case $1 in
      --context) context=$2; [ -s "$context" ] || die "context file is empty or missing: $context"; shift ;;
      --auto) die "$(msg 'По задаче в диалоге и истории Git выбери --raw, --branch, --commit или --range вместо --auto и повтори запуск.' 'Use the conversation and Git history to replace --auto with --raw, --branch, --commit or --range and try again.')" ;;
      --path)
        case "/$2/" in */../*|*/./*|*//*|/--*) die "expected a repository-relative file after --path" ;; esac
        paths+=("$2")
        shift ;;
      --raw) mode=raw ;;
      --branch) mode=branch; if [ -n "$2" ] && [[ $2 != --* ]]; then ref=$2; shift; fi ;;
      --commit) mode=commit; if [ -n "$2" ] && [[ $2 != --* ]]; then ref=$2; shift; fi ;;
      --range) mode=range; ref=$2; [ -n "$ref" ] || die "usage: --range <from> [to]"; shift; if [ -n "$2" ] && [[ $2 != --* ]]; then to=$2; shift; fi ;;
      --json) json=$2; [ -n "$json" ] || die "usage: --json <file>"; shift ;;
      --codex) agents="codex" ;;
      --claude) agents="claude" ;;
      --both) agents="codex claude" ;;
      --name) name=$2; shift ;;
      --repo) repo=$2; shift ;;
      *) die "unknown argument: $1" ;;
    esac
    shift
  done

  [ -x "$AGTERMCTL" ] || die "agtermctl not found (set AGTERMCTL)"
  "$AGTERMCTL" version </dev/null >/dev/null 2>&1 || die "agterm is not running or its control socket is unreachable"
  command -v jq >/dev/null || die "jq not on PATH"
  local a
  for a in $agents; do check_agent "$a"; done
  if [ -n "$json" ]; then
    [ "$agents" = "${agents% *}" ] || die "--json takes one reviewer"
    case $json in /*) ;; *) json=$PWD/$json ;; esac
    rm -f "$json"
  fi

  repo=$(git -C "${repo:-$PWD}" rev-parse --show-toplevel 2>/dev/null) || die "not a git repository"
  local branch head scope range subs
  branch=$(git -C "$repo" branch --show-current)
  head=$(git -C "$repo" rev-parse --short HEAD)

  if [ "${#paths[@]}" -gt 0 ]; then
    paths_json=$(jq -cn '$ARGS.positional' --args -- "${paths[@]}") || die "cannot encode review paths"
    specs=$(printf '%s' "$paths_json" | jq -r 'map(":(literal)" + .) | @sh') || die "cannot quote review paths"
    filter=" -- $specs"
  fi

  case $mode in
    branch)
      ref=${ref:-$(default_base "$repo")}
      git -C "$repo" rev-parse --verify -q "$ref" >/dev/null || die "base not found: $ref"
      range="$ref...HEAD"
      scope=$(msg "изменения ветки ${branch:-HEAD} относительно $ref: \`git diff $ref...HEAD$filter\`, коммиты — \`git log --oneline $ref..HEAD$filter\`. Незакоммиченные изменения рабочего дерева не ревьюй." \
        "the changes of branch ${branch:-HEAD} against $ref: \`git diff $ref...HEAD$filter\`, commits — \`git log --oneline $ref..HEAD$filter\`. Do not review uncommitted changes of the working tree.")
      ;;
    commit)
      ref=$(git -C "$repo" rev-parse --short "${ref:-HEAD}") || die "commit not found"
      range="$ref^!"
      scope=$(msg "изменения коммита $ref: \`git show $ref$filter\`. Остальные коммиты и незакоммиченные изменения не ревьюй." \
        "the changes of commit $ref: \`git show $ref$filter\`. Do not review other commits and uncommitted changes.")
      ;;
    range)
      git -C "$repo" rev-parse --verify -q "$ref^{object}" >/dev/null || die "commit not found: $ref"
      if [ -n "$to" ]; then
        to=$(git -C "$repo" rev-parse --short "$to^{commit}") || die "commit not found: $to"
        range="$ref..$to"
        scope=$(msg "изменения от $ref до коммита $to: \`git diff $ref $to$filter\`. Остальные коммиты и незакоммиченные изменения не ревьюй." \
          "the changes from $ref to commit $to: \`git diff $ref $to$filter\`. Do not review other commits and uncommitted changes.")
      else
        range="$ref"
        scope=$(msg "изменения от $ref до рабочего дерева (ветка ${branch:-detached}): \`git diff $ref$filter\` (коммиты и незакоммиченные изменения) и новые неотслеживаемые файлы из \`git status --porcelain$filter\` — прочитай их целиком." \
          "the changes from $ref to the working tree (branch ${branch:-detached}): \`git diff $ref$filter\` (commits and uncommitted changes) and the new untracked files from \`git status --porcelain$filter\` — read them in full.")
      fi
      ;;
    raw)
      range=""
      scope=$(msg "незакоммиченные изменения рабочего дерева (ветка ${branch:-detached}, HEAD $head): \`git diff HEAD$filter\` (staged + unstaged) и новые неотслеживаемые файлы из \`git status --porcelain$filter\` — прочитай их целиком." \
        "the uncommitted changes of the working tree (branch ${branch:-detached}, HEAD $head): \`git diff HEAD$filter\` (staged + unstaged) and the new untracked files from \`git status --porcelain$filter\` — read them in full.")
      ;;
  esac
  if [ -z "$paths_json" ]; then subs=$(submodule_notes "$repo" "$mode" "$range"); fi

  local dir base root
  root=$(runs_root) || exit 1
  dir=$(mktemp -d "$root/ag-review.XXXXXX") || die "mktemp failed"
  base=${name:-review-$mode-$(date +%H%M%S)}

  if [ -n "$paths_json" ]; then
    printf '%s\n' "$paths_json" > "$dir/paths.json" || die "cannot save review paths"
  fi
  "prompt_$AGC_LANG" > "$dir/prompt.md"

  [ -n "$json" ] && write_extractor "$dir"
  printf 'dir\t%s\nmode\t%s\nscope\t%s\n' "$dir" "$mode" "${range:-working tree}"
  local id tab
  for a in $agents; do
    write_runner "$a" "$repo" "$dir" "$json"
    tab="$base-$a"
    id=$(ctl session new --cwd "$repo" --name "$tab" --no-select \
      ${AGTERM_SESSION_ID:+--after "$AGTERM_SESSION_ID"} \
      --command "zsh -l $(printf %q "$dir/$a/run.sh")" 2>&1) || die "session create failed ($a): $id"
    id=$(printf '%s' "$id" | tail -1)
    echo "$id" > "$dir/$a/session"
    printf 'agent\t%s\t%s\t%s\t%s\n' "$a" "$tab" "$id" "$dir/$a/review.md"
  done
}

agent_status() {
  local adir=$1 code
  code=$(cat "$adir/exit")
  if [ "$code" != 0 ] || [ ! -s "$adir/review.md" ]; then echo failed
  elif grep -q '^NO_FINDINGS' "$adir/review.md"; then echo no-findings
  elif tr -d ' \n\r\t' < "$adir/review.md" | grep -qx '\[\]'; then echo no-findings
  else echo findings
  fi
}

cmd_wait() {
  local dir=$1 timeout=${2:-3600} i=0 adir pending
  [ -d "$dir" ] || die "no such dir: $dir"
  while :; do
    pending=0
    for adir in "$dir"/*/; do [ -f "$adir/exit" ] || pending=1; done
    [ $pending = 0 ] && break
    [ $i -ge "$timeout" ] && break
    sleep 10; i=$((i + 10))
  done
  local a st
  for adir in "$dir"/*/; do
    a=$(basename "$adir")
    if [ -f "$adir/exit" ]; then st=$(agent_status "$adir"); else st=timeout; fi
    printf 'agent\t%s\t%s\t%s\n' "$a" "$st" "${adir%/}/review.md"
  done
}

resolve_session() {
  ctl tree --json | jq -r --arg t "$1" '
    [.result.tree.workspaces[].sessions[] | select(.id == $t or (.name // "") == $t)] +
    [.result.tree.workspaces[].sessions[] | select((.id | startswith($t)) or ((.name // "") | startswith($t)))]
    | first | .id // empty'
}

cmd_send() {
  local target=$1 dir=$2 commit_rule=$3 id adir files=""
  [ -n "$target" ] && [ -d "$dir" ] || die "usage: send <session-name|id> <dir> [commit|no-commit]"
  id=$(resolve_session "$target")
  [ -n "$id" ] || die "session not found: $target"
  for adir in "$dir"/*/; do
    [ -f "$adir/exit" ] && [ "$(agent_status "$adir")" = findings ] && files="$files ${adir%/}/review.md ($(basename "$adir"))"
  done
  [ -n "$files" ] || die "no reviews with findings in $dir"
  local rule
  if [ "$commit_rule" = commit ]; then
    rule=$(msg "Исправления закоммить отдельным коммитом только своих ханков (без stash, без push)." \
      "Commit the fixes as a separate commit with only your own hunks (no stash, no push).")
  else
    rule=$(msg "Исправления оставь незакоммиченными в рабочем дереве." "Leave the fixes uncommitted in the working tree.")
  fi
  if [ -f "$dir/paths.json" ]; then
    rule="$(msg "Сначала прочитай $dir/paths.json. Отклони замечания вне списка файлов и не меняй посторонние правки даже в этих файлах." \
      "First read $dir/paths.json. Reject findings outside the listed files and leave unrelated edits untouched even in those files.") $rule"
  fi
  local text
  text=$(msg "Внешнее код-ревью готово; замечания в файлах:$files — прочитай целиком. Если ревьюеров несколько, объедини дубли. Провалидируй каждое замечание по коду (при необходимости — прогоном/в браузере) и реши сам, исправлять или нет. Исправленное проверь (сборка/линт/тесты проекта). $rule В конце коротко по каждому замечанию: принял/отклонил и почему." \
    "The external code review is ready; the comments are in the files:$files — read them in full. If there are several reviewers, merge the duplicates. Validate each comment against the code (run it or check in the browser if needed) and decide yourself whether to fix it. Check what you fixed (build/lint/tests of the project). $rule At the end, briefly for each comment: accepted/rejected and why.")
  ctl session type --target "$id" "$text" >/dev/null || die "type failed"
  nap 0.8
  ctl session type --target "$id" $'\r' >/dev/null || die "enter failed"
  printf 'sent\t%s\n' "$id"
}

cmd_close() {
  local dir=$1 adir a id
  [ -d "$dir" ] || die "no such dir: $dir"
  for adir in "$dir"/*/; do
    a=$(basename "$adir")
    [ -f "$adir/session" ] || continue
    id=$(cat "$adir/session")
    if [ ! -f "$adir/exit" ]; then
      printf 'kept\t%s\t%s\trunning\n' "$a" "$id"
      continue
    fi
    if ctl session text --target "$id" --all > "$adir/close.log" 2>/dev/null; then
      mv "$adir/close.log" "$adir/log.txt"
    else
      rm -f "$adir/close.log"
    fi
    if ctl session close --target "$id" >/dev/null 2>&1; then
      rm -f "$adir/session"
      printf 'closed\t%s\t%s\t%s\n' "$a" "$id" "${adir%/}/log.txt"
    else
      printf 'gone\t%s\t%s\n' "$a" "$id"
      rm -f "$adir/session"
    fi
  done
}

case ${1:-} in
  start) shift; cmd_start "$@" ;;
  runner) shift; write_runner "$@" ;; # writes run.sh only, to check it without agterm
  wait) shift; cmd_wait "$@" ;;
  send) shift; cmd_send "$@" ;;
  close) shift; cmd_close "$@" ;;
  *) die "usage: ag-review.sh start [--claude|--codex|--both] [--raw|--branch [base]|--commit [sha]|--range FROM [TO]] [--path FILE]... [--name N] [--repo PATH] [--context FILE] [--json FILE] | wait <dir> [timeout_s] | send <session> <dir> [commit|no-commit] | close <dir>" ;;
esac
