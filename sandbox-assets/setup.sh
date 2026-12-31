#!/bin/bash
# Prepares a test Sprite. Runs as root, from the folder that holds these files. Safe to run again.
# Usage: setup.sh <version>. The version is stored, so the app can tell when a Sprite needs preparing again.
set -euo pipefail
cd "$(dirname "$0")"
version=$1
say() { printf '== %s\n' "$*"; }

say 'Installing strace'
if ! command -v strace >/dev/null; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq strace >/dev/null
fi
strace -V | head -1

say 'Finding Node.js'
node=$(ls -d /usr/local/share/mise/installs/node/*/bin/node 2>/dev/null | sort -V | tail -1 || true)
node=${node:-$(command -v node)}
"$node" --version
npm_cli=$(dirname "$node")/../lib/node_modules/npm/bin/npm-cli.js
"$node" "$npm_cli" --version

say 'Creating the tester user'
if ! id tester >/dev/null 2>&1; then
  # An empty skeleton: the image's own one is full of tool settings, and only our bait should be there.
  install -d -m 755 /var/lib/taste-empty-skeleton
  useradd --create-home --skel /var/lib/taste-empty-skeleton --shell /bin/bash tester
fi
passwd -l tester >/dev/null
usermod -G '' tester
sed -i '/^tester:/d' /etc/subuid /etc/subgid
pkill -KILL -u tester || true
chmod 700 /home/sprite /home/tester /root

say 'Creating folders'
install -d -o root -g root -m 700 /etc/taste /var/lib/taste /var/log/taste-trace
install -d -o root -g root -m 755 /opt/taste
install -d -o tester -g tester -m 700 /var/log/taste-hook
install -d -o tester -g tester -m 755 /home/tester/project
dirname "$node" >/etc/taste/node-bin

say 'Installing the scripts'
ln -sfn "$(realpath "$npm_cli")" /opt/taste/npm-cli.js
install -o root -g root -m 700 taste-run /usr/local/sbin/taste-run
install -o root -g root -m 700 find-bait.sh /usr/local/sbin/taste-find-bait
install -o root -g root -m 644 env-hook.cjs package-tools.mjs run-import.mjs run-usage.mjs self-check.sh /opt/taste/
install -o root -g root -m 600 collect.mjs shorten.mjs /var/lib/taste/

# The file that loads a package, and later the test scripts, must be out of the package's reach. An install
# script could swap them, or plant a link so that a write by root lands somewhere else. This folder belongs to
# root and only borrows the project's node_modules.
install -d -o root -g root -m 755 /opt/taste-loader
printf 'export const load = (name) => import(name);\n' >/opt/taste-loader/index.mjs
ln -sfn /home/tester/project/node_modules /opt/taste-loader/node_modules

say 'Creating the bait'
"$node" bait.mjs
printf '{\n  "name": "project",\n  "version": "1.0.0",\n  "private": true\n}\n' >/home/tester/project/package.json
chown tester:tester /home/tester/project/package.json

apt-get clean
echo "$version" >/var/lib/taste/ready
echo "Ready: $version"
