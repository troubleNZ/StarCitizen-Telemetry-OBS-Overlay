#!/bin/sh
# One-time MariaDB setup — the wrapper for deploy/db-init.sql (§14.7).
#
#   npm run db-init
#
# Run as the MariaDB root account (`mariadb -u root --password` prompts on the tty). The generated
# password goes into a pipe, never into argv (`ps`/`/proc` would show it) and never into a file; it
# is printed once, to the terminal, for the player to paste into .env. `.env` is 0600 and gitignored,
# and nothing in src/, public/ or tests ever reads it.
#
# Idempotent, but not a migration: CREATE TABLE IF NOT EXISTS will not change an existing table.
PW=$(openssl rand -base64 24 | tr -d '/+='; printf 'A1!')
sed "s|__DB_PASSWORD__|$PW|" deploy/db-init.sql | mariadb -u root --password
printf 'DB_USER=sc_telem\nDB_PASSWORD=%s\n' "$PW"
