#!/usr/bin/env bash
# Our own Midnight Preview node and indexer, beside the Preprod ones on the same machine (the Optiplex),
# for the threshold network's Preview operators to read from (docs/OWN-NODE.md).
#
# It is made from the Preprod stack that already runs there (/data/midnight-preprod: compose.yml,
# compose.midnight.yml, compose.indexer.yml), changing only what differs for Preview, so every image,
# volume and setting that has been working stays as it is:
#   network preprod -> preview (Cardano node, db-sync, the Midnight node's preset, chain spec and
#   name, the indexer's network id); Cardano's security parameter 2160 -> 432; the ports the machine
#   itself sees: node 9944 -> 9945, indexer 8088 -> 8089 (still 127.0.0.1 only); its own Docker project
#   (midnight-preview), folder (/data/midnight-preview) and secrets (generated here, never printed).
#
#   bash setup.sh check     what it would make, and whether the image has Preview built in (changes nothing)
#   bash setup.sh make      write the files in /data/midnight-preview (refuses to overwrite)
#   bash setup.sh start     start it (docker compose up -d) once made
#   bash setup.sh status    how far each part has got
#   bash setup.sh stop      stop it (the data stays)
set -euo pipefail
FROM=${FROM:-/data/midnight-preprod}
TO=${TO:-/data/midnight-preview}
say() { printf '\n== %s\n' "$*"; }
die() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }

render() { # $1: a Preprod compose file; prints its Preview version
  python3 - "$1" <<'PY'
import re, sys
s = open(sys.argv[1]).read()
rules = [
  (r'NETWORK=preprod\b', 'NETWORK=preview'),
  (r'CFG_PRESET=preprod\b', 'CFG_PRESET=preview'),
  (r'/res/preprod/', '/res/preview/'),
  (r'--name=nightcast-preprod\b', '--name=nightcast-preview'),
  (r'CARDANO_SECURITY_PARAMETER=2160\b', 'CARDANO_SECURITY_PARAMETER=432'),
  (r'NETWORK_ID=preprod\b', 'NETWORK_ID=preview'),
  (r'127\.0\.0\.1:9944:9944', '127.0.0.1:9945:9944'),
  (r'127\.0\.0\.1:8088:8088', '127.0.0.1:8089:8088'),
  # A fixed container name would clash with the Preprod stack's.
  (r'(container_name:\s*["\']?)([A-Za-z0-9_.-]+)', r'\1\2-preview'),
]
for pat, rep in rules:
  s = re.sub(pat, rep, s)
left = [l for l in s.splitlines() if 'preprod' in l.lower() and not l.lstrip().startswith('#')]
if left:
  sys.stderr.write('these lines still say preprod, so the Preview version would be wrong:\n' + '\n'.join(left) + '\n')
  sys.exit(3)
for l in s.splitlines():
  m = re.search(r'["\']?(\d+\.\d+\.\d+\.\d+:)?(\d+):\d+["\']?\s*$', l)
  if l.strip().startswith('-') and m and ':' in l and not l.strip().startswith('- 127.0.0.1') and not l.strip().startswith('- "127.0.0.1') and re.search(r'^\s*-\s*["\']?\d', l):
    sys.stderr.write(f'a port published beyond the machine: {l.strip()}\n'); sys.exit(4)
sys.stdout.write(s)
PY
}

files=(compose.yml compose.midnight.yml compose.indexer.yml)

case "${1:-}" in
  check|make)
    for f in "${files[@]}"; do [ -f "$FROM/$f" ] || die "no $FROM/$f: this is made from the Preprod stack there"; done
    say "1. The Preview versions of the Preprod files"
    tmp=$(mktemp -d)
    for f in "${files[@]}"; do render "$FROM/$f" > "$tmp/$f" || die "couldn't make the Preview version of $f (above)"; echo "--- $f: what changes"; diff "$FROM/$f" "$tmp/$f" | grep -E '^[<>]' || echo "(nothing)"; done
    say "2. Does the Midnight node image have Preview built in?"
    img=$(grep -oE 'midnightntwrk/midnight-node:[^"[:space:]]+' "$tmp/compose.midnight.yml" | head -1)
    [ -n "$img" ] || die "no midnight-node image in compose.midnight.yml"
    docker image inspect "$img" >/dev/null 2>&1 || docker pull -q "$img" >/dev/null
    docker run --rm --entrypoint sh "$img" -c 'ls /res/preview/chain-spec-raw.json /res/cfg/preview.toml' || die "$img has no Preview chain spec or preset: Preview needs another image (tell Claude)"
    echo "$img has the Preview chain spec and preset"
    say "3. Room"
    df -h "$(dirname "$TO")" | tail -1
    free -h | sed -n 2,3p
    if [ "$1" = check ]; then rm -rf "$tmp"; say "Nothing changed. To write the files: bash setup.sh make"; exit 0; fi
    [ -e "$TO" ] && die "$TO exists already: nothing overwritten"
    mkdir -p "$TO"
    for f in "${files[@]}"; do cp "$tmp/$f" "$TO/$f"; done
    rm -rf "$tmp"
    # The same folders as the Preprod stack's, empty; the indexer's owned by its image's user (uid 10001).
    for d in $(cd "$FROM" && find . -mindepth 1 -maxdepth 1 -type d ! -name 'set-aside*' -printf '%f\n'); do mkdir -p "$TO/$d"; done
    [ -d "$TO/indexer" ] && docker run --rm -v "$TO/indexer:/x" busybox chown -R 10001:10001 /x
    umask 077
    {
      echo "COMPOSE_PROJECT_NAME=midnight-preview"
      echo "COMPOSE_FILE=compose.yml:compose.midnight.yml:compose.indexer.yml"
      echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
      echo "INDEXER_SECRET=$(openssl rand -hex 32)"
    } > "$TO/.env"
    # Anything else the Preprod .env holds (not its secrets), carried over by name.
    grep -vE '^(COMPOSE_FILE|COMPOSE_PROJECT_NAME|POSTGRES_PASSWORD|INDEXER_SECRET)=' "$FROM/.env" 2>/dev/null | grep -E '^[A-Z_]+=' | sed -E 's/preprod/preview/g' >> "$TO/.env" || true
    chmod 600 "$TO/.env"
    (cd "$TO" && docker compose config --quiet) || die "docker compose doesn't accept the files in $TO"
    say "Made: $TO (secrets in $TO/.env, mode 600, not shown). To start: bash setup.sh start"
    ;;
  start)
    [ -f "$TO/.env" ] || die "not made yet: bash setup.sh make"
    cd "$TO" && docker compose up -d
    say "Started. The Cardano Preview node and db-sync come first (hours); the Midnight node syncs alongside, and the indexer follows it. Progress: bash setup.sh status"
    ;;
  status)
    cd "$TO"
    docker compose ps --format 'table {{.Service}}\t{{.Status}}'
    echo
    echo -n "Midnight node: "; curl -s -m 10 -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"system_syncState","params":[]}' http://127.0.0.1:9945 || echo "not answering yet"
    echo
    echo -n "Indexer: "; curl -s -m 10 -H 'Content-Type: application/json' -d '{"query":"{ block { height timestamp } }"}' http://127.0.0.1:8089/api/v4/graphql || echo "not answering yet"
    echo
    docker stats --no-stream --format 'table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}' $(docker compose ps -q) 2>/dev/null
    df -h "$TO" | tail -1
    ;;
  stop)
    cd "$TO" && docker compose stop -t 60
    say "Stopped (the data stays). Start again: bash setup.sh start"
    ;;
  *) sed -n 2,18p "$0"; exit 2 ;;
esac
