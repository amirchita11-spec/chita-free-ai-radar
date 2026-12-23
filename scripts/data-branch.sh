#!/usr/bin/env bash
# Usage: scripts/data-branch.sh checkout|commit "<message>"
# Keeps the "data" branch in ./data-branch as a git worktree. Creates it as an orphan branch on first use.
set -euo pipefail
DIR=data-branch
case "${1:-}" in
  checkout)
    git config user.name "chita-radar-bot"
    git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
    if git ls-remote --exit-code --heads origin data >/dev/null 2>&1; then
      git fetch --depth=1 origin data:refs/remotes/origin/data
      git worktree add -B data "$DIR" origin/data
    else
      git worktree add --detach "$DIR"
      (cd "$DIR" && git checkout --orphan data && git rm -rfq . && git clean -fdxq)
    fi
    ;;
  commit)
    # س-۱۲۰ (Q79): no stored text with a sensitive name is ever committed to the data branch
    if [ -f dist/src/leakcheck.js ]; then node dist/src/leakcheck.js "$DIR" || { echo "data leak check failed: nothing committed" >&2; exit 1; }; fi
    cd "$DIR"
    git add -A
    if git diff --cached --quiet; then echo "nothing to commit"; exit 0; fi
    git commit -qm "${2:-data update}"
    for i in 1 2 3; do
      git push origin HEAD:data && exit 0
      sleep $((i * 5)); git pull --rebase origin data || true
    done
    echo "push failed" >&2; exit 1
    ;;
  *) echo "usage: $0 checkout|commit <msg>" >&2; exit 2 ;;
esac
