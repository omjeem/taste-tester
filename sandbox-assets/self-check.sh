#!/bin/bash
# Runs as `tester` inside taste-run while a Sprite is prepared. Every line must start with "ok".
failed=0
blocked() { local what=$1; shift; if "$@" >/dev/null 2>&1; then echo "FAIL could $what"; failed=1; else echo "ok   cannot $what"; fi; }
works() { local what=$1; shift; if "$@" >/dev/null 2>&1; then echo "ok   can $what"; else echo "FAIL cannot $what"; failed=1; fi; }

blocked 'become root' sudo -n true
blocked 'run sprite-env' /.sprite/bin/sprite-env info
blocked 'run the guest program' /.fly/bin/guest-init info
blocked 'use the management socket' curl -s -m 2 --unix-socket /.sprite/api.sock http://sprite/services
blocked 'reach the management API by name' curl -s -m 2 http://sprite.internal/services
blocked 'reach the management API by address' curl -s -m 2 http://198.18.0.1/services
blocked 'start a system service' timeout 3 systemd-run --no-ask-password true
blocked 'talk to the system manager' ls /run/systemd/
blocked 'talk to the message bus' ls /run/dbus/
blocked 'create a namespace' unshare -Ur true
blocked 'open a VM socket' perl -e 'socket(my $s, 40, 1, 0) or exit 1'
blocked 'use io_uring' perl -e '$p = "\0" x 120; exit(syscall(425, 4, $p) < 0)'
# A 91-byte program that uses one 32-bit system call, to end without an error.
tiny=/home/tester/project/.self-check-32
base64 -d >$tiny <<<'f0VMRgEBAQAAAAAAAAAAAAIAAwABAAAAVIAECDQAAAAAAAAAAAAAADQAIAABAAAAAAAAAAEAAAAAAAAAAIAECACABAhbAAAAWwAAAAUAAAAAEAAAMdsxwEDNgA=='
chmod +x $tiny
works 'have a 32-bit program' test -x $tiny
blocked 'use 32-bit system calls' $tiny
blocked 'list the recordings' ls /var/log/taste-trace
blocked 'change a recording' bash -c 'echo x >>/var/log/taste-trace/self-check.strace'
blocked 'change the hook' bash -c 'echo x >>/opt/taste/env-hook.cjs'
blocked 'replace the file that loads a package' bash -c 'echo x >/opt/taste-loader/index.mjs'
blocked 'add a file next to it' touch /opt/taste-loader/usage-9.mjs
blocked 'read the bait list' cat /etc/taste/bait.json
blocked "read another user's files" ls /home/sprite
blocked 'see the recorder' pgrep -x strace
works 'run Node.js' node -e 0
works 'write in the project' touch /home/tester/project/.self-check
works 'read the bait it should find' test -r /home/tester/.ssh/id_rsa
exit $failed
