#!/usr/bin/env bash
# LinguistPro host: Docker cleanup after releases (owner 2026-12-15). Every Coolify build leaves ~5 GB of build cache and
# one more ~2 GB app image; on 2026-12-13/14 that left the nightly backup without room. Installed as an hourly root cron
# (/etc/cron.d/linguistpro-docker-cleanup). Default is read-only; --apply removes.
#
# Removes: the whole build cache, and app images (one repository) that no container uses, except the newest unused one,
# which stays as the rollback. Never: a running or stopped container's image, other images, volumes, data, backups.
# Skips everything while a build may be running (a coolify-helper container exists or a docker build process runs).
set -euo pipefail
repo="${1:?app image repository required}"
mode="${2:---dry-run}"
[[ "$repo" =~ ^[a-z0-9][a-z0-9._/-]*$ ]] || exit 2
[[ "$mode" == "--apply" || "$mode" == "--dry-run" ]] || exit 2
log() { echo "$(date -Is) docker-release-cleanup $mode: $*"; }
free_gb() { df -BG --output=avail / | tail -1 | tr -dc '0-9'; }

if docker ps -a --format '{{.Image}}' | grep -q '^coollabsio/coolify-helper' || pgrep -f 'docker(-buildx)? (build|buildx)|buildkitd' >/dev/null; then
  log "a build may be running, nothing done"; exit 0
fi
before="$(free_gb)"

# Images any container (running or stopped) refers to, by image ID.
declare -A used=()
while read -r cid; do [[ -n "$cid" ]] && used["$(docker inspect --format '{{.Image}}' "$cid")"]=1; done < <(docker ps -aq)

# App images newest first: keep every used one and the newest unused one (rollback); the rest are removed.
rollback=""
while IFS='|' read -r id ref created; do
  full="$(docker inspect --format '{{.Id}}' "$id")"
  if [[ -n "${used[$full]:-}" ]]; then continue; fi
  if [[ -z "$rollback" ]]; then rollback="$ref"; log "keep rollback $ref ($created)"; continue; fi
  log "remove image $ref ($created)"
  [[ "$mode" == "--apply" ]] && docker rmi "$ref" >/dev/null
done < <(docker images "$repo" --format '{{.ID}}|{{.Repository}}:{{.Tag}}|{{.CreatedAt}}' | sort -t'|' -k3 -r)

cache="$(docker system df --format '{{.Type}}|{{.Size}}' | awk -F'|' '$1=="Build Cache"{print $2}')"
log "build cache ${cache:-0B}"
[[ "$mode" == "--apply" ]] && docker builder prune -af >/dev/null
log "free ${before}G -> $(free_gb)G"
