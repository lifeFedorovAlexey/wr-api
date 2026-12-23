#!/usr/bin/env bash
# Run on kolvrt from a verified checkout. Only timer triggers are restarted.
set -euo pipefail
[[ "$EUID" == 0 && "$(hostname -s)" == kolvrt ]]
cd "$(dirname "$0")"
units=/etc/systemd/system
root=/srv/services/wildrift-worker
test -f "$root/public_data_reconcile.py"
systemctl is-active --quiet wildrift-monitor.timer
systemctl cat wildrift-monitor.service | grep -F 'public_data_reconcile.py request' >/dev/null
for timer in wildrift-scraper.timer public-data-export.timer; do
  systemctl is-active --quiet "$timer"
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
trap rollback ERR
install -m 0644 export_guard.py "$root/"
install -m 0644 public-data-export-check.service wildrift-scraper.timer public-data-export.timer "$units/"
systemctl daemon-reload
systemctl restart wildrift-scraper.timer public-data-export.timer
systemctl is-active --quiet wildrift-scraper.timer
systemctl is-active --quiet public-data-export.timer
trap - ERR
systemctl list-timers wildrift-scraper.timer public-data-export.timer
