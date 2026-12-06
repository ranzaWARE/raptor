#!/usr/bin/env bash
# Aggiornamenti automatici di Raptor.
#
#   ./aggiorna.sh               se è uscita una release nuova (tag v*), la scarica e riavvia Raptor
#   ./aggiorna.sh --attiva      controlla ogni ora (timer systemd da root, se no cron)
#   ./aggiorna.sh --disattiva   toglie il controllo automatico
#
# Si passa solo da una release all'altra: escono dopo che i test sono passati.
# ./installa.sh lo attiva da solo, salvo AGGIORNAMENTI_AUTOMATICI=false in .env.
set -euo pipefail

main() {
  cd "$(dirname "$(readlink -f "$0")")"
  DIR=$PWD
  NOME=raptor-aggiorna
  UNIT=/etc/systemd/system/$NOME
  # Da root, git gira come il proprietario della cartella: i file restano suoi.
  PROPRIETARIO=$(stat -c %U "$DIR")
  case "${1:-}" in
    --attiva) attiva ;;
    --disattiva) disattiva ;;
    "") aggiorna ;;
    *) echo "Uso: $0 [--attiva|--disattiva]" >&2; return 2 ;;
  esac
}

git() {
  if [ "$(id -u)" = 0 ] && [ "$PROPRIETARIO" != root ] && command -v runuser >/dev/null; then
    runuser -u "$PROPRIETARIO" -- git -c safe.directory="$DIR" "$@"
  else
    command git -c safe.directory="$DIR" "$@"
  fi
}

aggiorna() {
  exec 9>"/tmp/$NOME.lock"
  flock -n 9 || { echo "Aggiornamento già in corso"; return 0; }
  git fetch -q --tags --force origin
  local ultima
  ultima=$(git tag -l 'v[0-9]*' --sort=-v:refname | head -1)
  [ -n "$ultima" ] || return 0
  git merge-base --is-ancestor "$ultima" HEAD && return 0
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    echo "Ci sono modifiche locali ai file di Raptor: aggiornamento a $ultima saltato." >&2
    return 1
  fi
  echo "$(date '+%F %T') Aggiorno Raptor a $ultima"
  if ! git merge -q --ff-only "$ultima"; then
    echo "La cartella non segue main di GitHub: aggiorna a mano (git pull e ./installa.sh)." >&2
    return 1
  fi
  RAPTOR_DA_AGGIORNA=1 ./installa.sh
}

attiva() {
  if [ "$(id -u)" = 0 ] && [ -d /run/systemd/system ]; then
    cat >"$UNIT.service" <<EOF
[Unit]
Description=Raptor: aggiornamento all'ultima release
Wants=network-online.target
After=network-online.target docker.service

[Service]
Type=oneshot
ExecStart=$DIR/aggiorna.sh
EOF
    cat >"$UNIT.timer" <<EOF
[Unit]
Description=Raptor: controllo delle release ogni ora

[Timer]
OnCalendar=hourly
RandomizedDelaySec=10min
Persistent=true

[Install]
WantedBy=timers.target
EOF
    systemctl daemon-reload
    systemctl enable --now "$NOME.timer" >/dev/null 2>&1
    echo "Aggiornamenti automatici attivi: ogni ora (journalctl -u $NOME)."
  elif command -v crontab >/dev/null; then
    if ! crontab -l 2>/dev/null | grep -q "# $NOME\$"; then
      { crontab -l 2>/dev/null || true; echo "$((RANDOM % 60)) * * * * $DIR/aggiorna.sh >>$DIR/aggiorna.log 2>&1 # $NOME"; } | crontab -
    fi
    echo "Aggiornamenti automatici attivi: ogni ora (log in aggiorna.log)."
  else
    echo "Aggiornamenti automatici non attivati: serve cron, oppure: sudo ./aggiorna.sh --attiva" >&2
    return 1
  fi
}

disattiva() {
  if [ -f "$UNIT.timer" ]; then
    systemctl disable --now "$NOME.timer" >/dev/null 2>&1 || true
    rm -f "$UNIT.timer" "$UNIT.service"
    systemctl daemon-reload
  fi
  if command -v crontab >/dev/null && crontab -l 2>/dev/null | grep -q "# $NOME\$"; then
    { crontab -l | grep -v "# $NOME\$" || true; } | crontab -
  fi
  echo "Aggiornamenti automatici disattivati."
}

main "$@"
exit
