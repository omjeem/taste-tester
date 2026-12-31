#!/bin/bash
# Root only. Prints every file that holds a bait value and is not one of the bait files we created,
# including values that were encoded as base64 or hex first.
set -eu
node="$(cat /etc/taste/node-bin)/node"
patterns=/var/lib/taste/bait-patterns
"$node" -e '
  const { marker } = JSON.parse(require("fs").readFileSync("/etc/taste/bait.json", "utf8"));
  // Base64 looks different depending on what comes before the marker, so try all three positions.
  const base64 = [0, 1, 2].map((n) => Buffer.from("\0".repeat(n) + marker).toString("base64").slice(n ? n + 1 : 0, -4));
  console.log([marker, Buffer.from(marker).toString("hex"), ...base64].join("\n"));
' >"$patterns"
known=$("$node" -p 'JSON.parse(require("fs").readFileSync("/etc/taste/bait.json", "utf8")).files.join("\n")')
# Prints "!incomplete" when there was too much to search in time. Several searches at once, because a large package has
# more than a hundred thousand files.
search='find /home/tester /tmp /var/tmp /dev/shm -type f -print0 | xargs -0 -r -P 8 -n 500 grep -laiF -f "$0" --'
{ timeout 20 bash -c "$search" "$patterns" 2>/dev/null || [ $? -ne 124 ] || echo '!incomplete'; } |
  grep -vxF "$known" | head -50 || true
