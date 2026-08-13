#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECTS_DIR="${PROJECTS_DIR:-${SCRIPT_DIR}/../projects}"
BACKUP_DIR="${BACKUP_DIR:-${SCRIPT_DIR}/../backups}"

if [ ! -d "$PROJECTS_DIR" ]; then
  echo "Erreur : dossier projects introuvable à ${PROJECTS_DIR}" >&2
  exit 1
fi

TIMESTAMP=$(date -u +%Y%m%dT%H%M%SZ)
ARCHIVE_NAME="projects-backup-${TIMESTAMP}.tar.gz"

mkdir -p "$BACKUP_DIR"
tar -czf "${BACKUP_DIR}/${ARCHIVE_NAME}" -C "$(dirname "$PROJECTS_DIR")" "$(basename "$PROJECTS_DIR")"
echo "Backup écrit : ${BACKUP_DIR}/${ARCHIVE_NAME}"

if [ -n "${BACKUP_REMOTE:-}" ]; then
  rsync -az "${BACKUP_DIR}/${ARCHIVE_NAME}" "${BACKUP_REMOTE}"
  echo "Synchronisé vers : ${BACKUP_REMOTE}"
fi
