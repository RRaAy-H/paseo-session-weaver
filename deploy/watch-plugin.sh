#!/bin/sh
set -eu
failed=$(paseo plugin ls --json | node -e '
let input = "";
process.stdin.on("data", part => { input += part; });
process.stdin.on("end", () => {
  const list = JSON.parse(input);
  const plugin = list.find(p => ["task-manager", "paseo-task-manager"].includes(p.id) && p.status === "failed");
  process.stdout.write(plugin?.id ?? "");
});')
if [ -n "$failed" ]; then
  printf '%s\n' "$failed failed, reloading"
  paseo plugin reload "$failed" >/dev/null
fi
