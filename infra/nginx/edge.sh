#!/usr/bin/env bash
# Moves the server's nginx into a container with OpenSSL 3.5, and back.
#
#   edge.sh check     test the config in the container. Changes nothing
#   edge.sh switch    switch over, or update the container to the newest image
#   edge.sh rollback  go back to the nginx installed on the server
#
# switch asks every site for its front page before and after. If a site that
# worked now answers differently, it rolls back. See docs/post-quantum-tls.md.
set -Eeuo pipefail

cd "$(dirname "$0")"
MOUNTED='^(/etc/nginx|/etc/letsencrypt|/var/log/nginx|/var/www|/opt/bitatlas/static|/usr/share/nginx/html)(/|$)'
CERTBOT_INI=/etc/letsencrypt/cli.ini
LOGROTATE=/etc/logrotate.d/nginx

compose() { docker compose -f edge.yml "$@"; }
running() { [ "$(docker inspect -f '{{.State.Running}}' edge-nginx 2>/dev/null)" = true ]; }
config() { ./nginx-ctl -T 2>/dev/null | sed 's/^[[:space:]]*#.*//'; }

hosts() {
  config | grep -oE '\bserver_name[[:space:]][^;]+' | tr -s ' \t' '\n' |
    grep -E '^[a-z0-9-]+(\.[a-z0-9-]+)+$' | sort -u
}

# One line per site and scheme: status code and redirect target.
snapshot() {
  local host scheme port
  for host in $1; do
    for scheme in http https; do
      [ $scheme = http ] && port=80 || port=443
      echo "$scheme://$host $(curl -sk --noproxy '*' -m 15 -o /dev/null -w '%{http_code} %{redirect_url}' \
        --resolve "$host:$port:127.0.0.1" "$scheme://$host/" || true)"
    done
  done
}

# Sites that worked before ($1) and answer differently now ($2).
broken() {
  comm -23 <(echo "$1" | grep -vE ' (000|5..) ' | sort) <(echo "$2" | sort)
}

check() {
  local path problems=0
  while read -r path; do
    if [ -e "$path" ] && ! [[ $path =~ $MOUNTED ]]; then
      echo "The sites use $path, which the container can't see. Add it to edge.yml and to MOUNTED in edge.sh."
      problems=1
    fi
  done < <(config | grep -oE '\b(root|alias|auth_basic_user_file)[[:space:]]+"?/[^";[:space:]]*' | grep -oE '/.*' | sort -u)
  if config | grep -q 'unix:'; then
    echo "The sites use a unix socket, which the container can't see. Add its directory to edge.yml first."
    problems=1
  fi
  [ $problems = 0 ] || return 1
  compose run --rm --no-deps -T nginx -t
}

rollback() {
  compose down
  systemctl enable nginx >/dev/null 2>&1 || true
  service nginx start
  echo "The server's own nginx is serving the sites again."
}

switch() {
  local names before after
  compose pull -q
  check
  names=$(hosts)
  before=$(snapshot "$names")
  echo "$before"

  trap 'echo "Something went wrong. Rolling back."; rollback; exit 1' ERR INT TERM
  running || service nginx stop
  compose up -d
  for _ in 1 2 3 4 5 6; do
    sleep 2
    after=$(snapshot "$names")
    [ -n "$(broken "$before" "$after")" ] || break
  done
  if [ -n "$(broken "$before" "$after")" ]; then
    echo "These answers changed:"
    broken "$before" "$after"
    false
  fi

  # Without these, certificates would renew but not load, and logs would not rotate.
  if [ -d /etc/letsencrypt ] && ! grep -qs '^nginx-ctl' "$CERTBOT_INI"; then
    echo "nginx-ctl = $PWD/nginx-ctl" >> "$CERTBOT_INI"
  fi
  if [ -f "$LOGROTATE" ] && ! grep -q edge-nginx "$LOGROTATE"; then
    sed -i '/invoke-rc.d nginx rotate/a\		docker kill -s USR1 edge-nginx >/dev/null 2>\&1 || true' "$LOGROTATE"
    grep -q edge-nginx "$LOGROTATE" || echo "Could not update $LOGROTATE. See docs/post-quantum-tls.md."
  fi
  systemctl disable nginx >/dev/null 2>&1 || true
  trap - ERR INT TERM
  echo "Done. Every site that worked before still does."
}

case "${1:-}" in
  check | switch | rollback) "$1" ;;
  *) sed -n '2,10p' "$0"; exit 2 ;;
esac
