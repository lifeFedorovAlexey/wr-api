#!/usr/bin/env bash
# Run on kolvrt from a verified checkout. Only timer triggers are restarted.
set -euo pipefail
report_error() {
  local status=$1 line=$2
  echo "Schedule installation failed at line $line (exit $status)" >&2
}
trap 'report_error $? $LINENO' ERR
[[ "$EUID" == 0 && "$(hostname -s)" == kolvrt ]]
cd "$(dirname "$0")"
units=/etc/systemd/system
root=/srv/services/wildrift-worker
test -f "$root/public_data_reconcile.py"
# The updater holds this lock while pausing import, monitor and export timers.
exec 9>>"$root/.dependency-update.lock"
if ! flock -n 9; then
  echo "Waiting for the worker update to restore timers (up to 50 minutes)..."
  flock -w 3000 9 || { echo "Worker still busy; timers unchanged" >&2; exit 75; }
fi
require_timer() {
  systemctl is-active --quiet "$1" || { echo "Inactive timer: $1; installation cancelled" >&2; exit 1; }
}
require_timer wildrift-monitor.timer
systemctl cat wildrift-monitor.service | grep -F 'public_data_reconcile.py request' >/dev/null
for timer in wildrift-scraper.timer public-data-export.timer; do
  require_timer "$timer"
  if cmp -s "$timer" "$units/$timer"; then continue; fi
  case "$timer" in
    wildrift-scraper.timer) hash=0b9dda5c6e30c8bbf6dacbde4e2efc81099dd39765cdee16a1af23b3c77c9c58 ;;
    public-data-export.timer) hash=fec823656a8ff2c9887c2623b2ac1c4434c8a8d41bd3aad49f9ff39956bb7165 ;;
  esac
  echo "$hash  $units/$timer" | sha256sum --check -
done
for target in "$root/export_guard.py" "$units/public-data-export-check.service"; do
  [[ ! -e "$target" ]] || cmp "$(basename "$target")" "$target"
done
python3 -B -m unittest test_export_guard
systemd-analyze verify ./public-data-export-check.service ./public-data-export.timer ./wildrift-scraper.timer
backup=$(mktemp -d /var/backups/wr-timers.XXXXXXXX)
echo "Timer backup: $backup"
cp -p "$units/wildrift-scraper.timer" "$units/public-data-export.timer" "$backup/"
rollback() {
  cp -p "$backup/"*.timer "$units/"
  systemctl daemon-reload
  systemctl restart wildrift-scraper.timer public-data-export.timer
}
trap 'report_error $? $LINENO; rollback' ERR
install -m 0644 export_guard.py "$root/"
install -m 0644 public-data-export-check.service wildrift-scraper.timer public-data-export.timer "$units/"
systemctl daemon-reload
systemctl restart wildrift-scraper.timer public-data-export.timer
systemctl is-active --quiet wildrift-scraper.timer
systemctl is-active --quiet public-data-export.timer
trap - ERR
exec 9>&-
echo "WR schedules installed successfully"
systemctl --no-pager list-timers wildrift-scraper.timer public-data-export.timer
