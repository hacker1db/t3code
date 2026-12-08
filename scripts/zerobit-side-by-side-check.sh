#!/usr/bin/env bash
# Proves Zerobit Code runs beside stock T3 Code without sharing anything. Everything runs from
# source in temporary HOMEs; nothing is installed and the real ~/.t3 is never read or written.
#
#   scripts/zerobit-side-by-side-check.sh
#
# 1. A stock-compatible server (stock T3 Code's layout: --base-dir <HOME>/.t3, port 3773) and a
#    Zerobit server (defaults) run at once and both answer /.well-known/t3/environment.
# 2. Their ports and data homes differ, and a seeded fake ~/.t3 in Zerobit's HOME has the same
#    checksum after Zerobit ran.
# 3. The service units Zerobit renders are named apart from stock T3 Code's (rendered only).
# 4. Zerobit inherits T3CODE_PORT and T3CODE_HOME pointing at stock T3 Code, and ignores both.
#
# When a real T3 Code already listens on 3773 (as on a machine running it), the stock-compatible
# server takes the next free port instead and the real one is only probed read-only.
set -euo pipefail

repo_root="$(CDPATH='' cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
server_dir="$repo_root/apps/server"
STOCK_PORT=3773
ZEROBIT_PORT=4873
WAIT_SECONDS="${ZEROBIT_SIDE_BY_SIDE_WAIT:-90}"

root="$(mktemp -d "${TMPDIR:-/tmp}/zerobit-side-by-side.XXXXXX")"
root="$(CDPATH='' cd -P -- "$root" && pwd)"
stock_home="$root/stock-home"
zerobit_home="$root/zerobit-home"
mkdir -p "$stock_home" "$zerobit_home"
pids=()
cleanup() {
  local pid
  for pid in ${pids[@]+"${pids[@]}"}; do kill "$pid" 2>/dev/null || true; done
  for pid in ${pids[@]+"${pids[@]}"}; do wait "$pid" 2>/dev/null || true; done
  rm -rf "$root"
}
trap cleanup EXIT

FAILED=0
check() {
  if [[ "$2" == 0 ]]; then printf '  PASS  %s: %s\n' "$1" "$3"
  else printf '  FAIL  %s: %s\n' "$1" "$3"; FAILED=1; fi
}

port_free() { ! (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
http_code() { curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$1" 2>/dev/null || true; }
tree_sum() {
  (cd "$1" && find . -type f -print0 | sort -z | xargs -0 shasum -a 256 | shasum -a 256 | cut -d' ' -f1)
}

# Waits for a server's runtime record and prints its port.
wait_for_port() {
  local runtime="$1" waited=0 port
  while ((waited < WAIT_SECONDS)); do
    port="$(sed -n 's/.*"port":\([0-9]*\).*/\1/p' "$runtime" 2>/dev/null | head -n 1)"
    if [[ -n "$port" ]] && [[ "$(http_code "http://127.0.0.1:$port/.well-known/t3/environment")" == 200 ]]; then
      printf '%s' "$port"
      return 0
    fi
    sleep 1
    waited=$((waited + 1))
  done
  return 1
}

# A clean environment: only what a login shell would have, plus the variables under test.
base_env=(PATH="$PATH" LANG="${LANG:-en_US.UTF-8}" TMPDIR="${TMPDIR:-/tmp}")

echo "zerobit-side-by-side-check: temporary root $root"

# Stock T3 Code's layout in its own HOME: data in ~/.t3, port 3773.
stock_port="$STOCK_PORT"
real_stock=""
if ! port_free "$STOCK_PORT"; then
  real_stock="$(http_code "http://127.0.0.1:$STOCK_PORT/.well-known/t3/environment")"
  stock_port=13773
  while ! port_free "$stock_port"; do stock_port=$((stock_port + 1)); done
  echo "  note: port $STOCK_PORT is in use (a running T3 Code answers HTTP ${real_stock:-none}); the stock-compatible server uses $stock_port"
fi
mkdir -p "$stock_home/.t3"
(cd "$server_dir" && exec env -i "${base_env[@]}" HOME="$stock_home" \
  node src/bin.ts serve --host 127.0.0.1 --port "$stock_port" --base-dir "$stock_home/.t3" \
  >"$root/stock.log" 2>&1) &
pids+=($!)

# A fake stock T3 Code home inside Zerobit's HOME, which Zerobit must never touch.
mkdir -p "$zerobit_home/.t3/userdata"
printf '{"stock":true}\n' >"$zerobit_home/.t3/userdata/settings.json"
printf 'stock database placeholder\n' >"$zerobit_home/.t3/userdata/statev2.sqlite"
fake_before="$(tree_sum "$zerobit_home/.t3")"

# Zerobit with defaults, inheriting stock T3 Code's settings from the environment.
(cd "$server_dir" && exec env -i "${base_env[@]}" HOME="$zerobit_home" \
  T3CODE_PORT="$STOCK_PORT" T3CODE_HOME="$zerobit_home/.t3" T3CODE_MODE=web \
  node src/bin.ts serve --host 127.0.0.1 >"$root/zerobit.log" 2>&1) &
pids+=($!)

case "$(uname -s)" in
  Darwin) zerobit_data="$zerobit_home/Library/Application Support/Zerobit Code" ;;
  *) zerobit_data="$zerobit_home/.local/share/zerobit-code" ;;
esac

echo ""
echo "Servers:"
stock_seen="$(wait_for_port "$stock_home/.t3/userdata/server-runtime.json" || true)"
zerobit_seen="$(wait_for_port "$zerobit_data/userdata/server-runtime.json" || true)"
rc=0; [[ -n "$stock_seen" ]] || rc=1
check "stock-compatible answers" "$rc" "http://127.0.0.1:${stock_seen:-?}/.well-known/t3/environment (data $stock_home/.t3)"
rc=0; [[ -n "$zerobit_seen" ]] || rc=1
check "zerobit answers" "$rc" "http://127.0.0.1:${zerobit_seen:-?}/.well-known/t3/environment (data $zerobit_data)"
if [[ -n "$real_stock" ]]; then
  rc=0; [[ "$(http_code "http://127.0.0.1:$STOCK_PORT/.well-known/t3/environment")" == "$real_stock" ]] || rc=1
  check "running T3 Code still answers" "$rc" "port $STOCK_PORT, HTTP $real_stock (probed read-only)"
fi

echo ""
echo "Isolation:"
rc=0; [[ "$zerobit_seen" == "$ZEROBIT_PORT" && "$zerobit_seen" != "$STOCK_PORT" && "$zerobit_seen" != "$stock_seen" ]] || rc=1
check "ports" "$rc" "stock-compatible ${stock_seen:-?} (stock default $STOCK_PORT), zerobit ${zerobit_seen:-?} (default $ZEROBIT_PORT)"
rc=0
case "$zerobit_data" in "$stock_home"/* | "$zerobit_home/.t3"*) rc=1 ;; esac
[[ -d "$zerobit_data/userdata" && ! -e "$stock_home/Library/Application Support/Zerobit Code" && ! -e "$stock_home/.local/share/zerobit-code" ]] || rc=1
check "data homes" "$rc" "zerobit $zerobit_data; stock-compatible $stock_home/.t3"
fake_after="$(tree_sum "$zerobit_home/.t3")"
rc=0; [[ "$fake_before" == "$fake_after" && "$(find "$zerobit_home/.t3" -type f | wc -l | tr -d ' ')" == 2 ]] || rc=1
check "fake ~/.t3 unchanged" "$rc" "sha256 ${fake_before:0:16}… before, ${fake_after:0:16}… after Zerobit ran"
rc=0; grep -q '"port":'"$ZEROBIT_PORT" "$zerobit_data/userdata/server-runtime.json" 2>/dev/null || rc=1
check "inherited T3CODE_PORT=$STOCK_PORT ignored" "$rc" "zerobit listens on ${zerobit_seen:-?}"
rc=0; [[ ! -e "$zerobit_home/.t3/userdata/server-runtime.json" && ! -e "$zerobit_home/.t3/userdata/logs" ]] || rc=1
check "inherited T3CODE_HOME ignored" "$rc" "nothing written under $zerobit_home/.t3"

echo ""
echo "Service units (rendered, not installed):"
units="$(cd "$server_dir" && node --input-type=module -e '
  const boot = await import("./src/cloud/bootService.ts");
  console.log(boot.BOOT_SERVICE_LAUNCHD_LABEL);
  console.log(boot.BOOT_SERVICE_UNIT_FILE);
')"
label="$(printf '%s\n' "$units" | sed -n 1p)"
unit="$(printf '%s\n' "$units" | sed -n 2p)"
rc=0; [[ "$label" == dev.hacker1db.zerobitd && "$label" != com.t3tools.t3code.service ]] || rc=1
check "launchd label" "$rc" "zerobit $label, stock com.t3tools.t3code.service"
rc=0; [[ "$unit" == zerobitd.service && "$unit" != t3code.service ]] || rc=1
check "systemd unit" "$rc" "zerobit $unit, stock t3code.service"

echo ""
if ((FAILED)); then
  echo "zerobit-side-by-side-check: FAIL (logs: $root/stock.log, $root/zerobit.log)" >&2
  trap - EXIT
  for pid in ${pids[@]+"${pids[@]}"}; do kill "$pid" 2>/dev/null || true; done
  exit 1
fi
echo "zerobit-side-by-side-check: PASS"
