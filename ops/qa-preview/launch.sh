#!/bin/bash
# Dedicated fictional QA preview only. Not a production or ordinary-staging start command.
set -euo pipefail
set +x
umask 077

die() { printf 'QA preview refused: %s\n' "$1" >&2; exit 1; }

# Refuse credentials, DB configuration, or unexpected host-injected environment
# keys before constructing any clean child environment. Do not print values.
profile=${CP_QA_PROFILE:-local}
[[ $profile == local || $profile == render ]] || die 'unknown profile'
[[ ${CP_QA_TEST_ONLY-} == YES ]] || die 'test-only acknowledgement required'
[[ ${APP_ENV-} != production && ${NODE_ENV-} != production ]] || die 'production profile'
[[ $EUID -ne 0 ]] || die 'must run as a non-root user'

unexpected=()
while IFS= read -r key; do
  [[ ! $key =~ (TWILIO|RESEND|BREVO|MSG91|SENDGRID|MAILGUN|VONAGE|SMTP|OTP_HMAC|OTP_SECRET|SMS_PROVIDER|EMAIL_PROVIDER|GOOGLE_MAPS|SUPABASE|FIREBASE|AWS_|AZURE_|_API_KEY|_TOKEN|_CREDENTIAL) ]] ||
    die 'inherited provider or application credential key'
  case $key in
    CP_QA_PROFILE|CP_QA_TEST_ONLY|APP_ENV|NODE_ENV|HOME|HOSTNAME|PATH|PWD|OLDPWD|USER|LOGNAME|SHELL|LANG|LC_ALL|LC_CTYPE|TZ|SHLVL|_) ;;
    CP_QA_PORT|NODE_PATH|LD_LIBRARY_PATH)
      [[ $profile == local ]] || die 'local launcher override in Render profile' ;;
    PORT|RENDER|RENDER_SERVICE_NAME|RENDER_EXTERNAL_HOSTNAME|RENDER_EXTERNAL_URL|RENDER_SERVICE_ID|RENDER_SERVICE_TYPE|RENDER_INSTANCE_ID|RENDER_GIT_REPO_SLUG|RENDER_GIT_BRANCH|RENDER_GIT_COMMIT|RENDER_REGION|RENDER_DISCOVERY_SERVICE|RENDER_PROJECT_ID|RENDER_CPU_COUNT|RENDER_WEB_CONCURRENCY|RENDER_ENV_IS_DOCKER|RENDER_INTERNAL_HOSTNAME|RENDER_INTERNAL_IP|WEB_CONCURRENCY|IS_PULL_REQUEST|CI)
      [[ $profile == render ]] || die 'Render metadata in local profile' ;;
    KUBERNETES_PORT|KUBERNETES_PORT_443_TCP|KUBERNETES_PORT_443_TCP_ADDR|KUBERNETES_PORT_443_TCP_PORT|KUBERNETES_PORT_443_TCP_PROTO|KUBERNETES_SERVICE_HOST|KUBERNETES_SERVICE_PORT|KUBERNETES_SERVICE_PORT_HTTPS)
      # Standard container service metadata; never used or passed to child processes.
      [[ $profile == render ]] || die 'container metadata in local profile' ;;
    PGDATA)
      # The base image declares this unused variable; never use it to start a DB.
      [[ $profile == render && $PGDATA == /var/lib/postgresql/qa-preview-unused ]] ||
        die 'inherited database data path' ;;
    PG_MAJOR|PG_VERSION|PG_SHA256|PG_DEB_VERSION|POSTGIS_MAJOR|POSTGIS_VERSION|GOSU_VERSION)
      [[ $profile == render ]] || die 'database image metadata in local profile' ;;
    *)
      # Private platform logs can show validated variable names, never values.
      if [[ $profile == render && $key =~ ^[A-Z_][A-Z0-9_]{0,63}$ ]]; then
        unexpected+=("$key")
      else
        die 'unexpected inherited environment key'
      fi ;;
  esac
done < <(compgen -e)
(( ${#unexpected[@]} == 0 )) || die "unexpected inherited environment names: ${unexpected[*]}"

# The separate QA launcher must never accept a real app environment tag.
[[ -z ${APP_ENV-} || ${APP_ENV-} == qa-disposable ]] || die 'wrong app environment'
[[ -z ${NODE_ENV-} || ${NODE_ENV-} == test ]] || die 'wrong runtime environment'

if [[ $profile == render ]]; then
  expected_service=campuspool-qa-synthetic
  expected_host=$expected_service.onrender.com
  [[ ${RENDER-} == true && ${RENDER_SERVICE_NAME-} == "$expected_service" &&
     ${RENDER_EXTERNAL_HOSTNAME-} == "$expected_host" &&
     ${RENDER_EXTERNAL_URL-} == "https://$expected_host" &&
     ${RENDER_SERVICE_ID-} =~ ^srv-[a-z0-9]{12,40}$ &&
     ${IS_PULL_REQUEST-false} == false ]] || die 'wrong Render service or origin'
  [[ -z ${RENDER_GIT_BRANCH-} || ${RENDER_GIT_BRANCH-} == s1/qa-only-runtime-dec09 ]] ||
    die 'wrong Render source branch'
  bind=0.0.0.0
  origin="https://$expected_host"
  port=${PORT-}
else
  bind=127.0.0.1
  port=${CP_QA_PORT:-4180}
  origin="http://127.0.0.1:$port"
fi
[[ $port =~ ^[1-9][0-9]{3,4}$ ]] || die 'noncanonical gateway port'
(( port >= 1024 && port <= 65535 && port != 4198 && port != 4199 )) || die 'invalid gateway port'

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
cd "$repo"
# server.js can otherwise load this file directly, despite an empty environment.
[[ ! -e .env.production && ! -L .env.production ]] || die 'application override file is present'
[[ -f ops/qa-preview/gateway.cjs && -f e2e/registration-test-server.cjs ]] || die 'missing QA source'

for bin in node initdb pg_ctl pg_config pg_controldata createdb psql curl openssl setsid; do
  command -v "$bin" >/dev/null || die 'required QA runtime executable absent'
done
node_bin=$(command -v node)
pg_bin=$(command -v pg_ctl)
local_path=$PATH
# Only the trusted developer sandbox can supply relocated tool paths/libraries.
local_deps=()
local_libs=()
if [[ $profile == local ]]; then
  [[ -z ${NODE_PATH-} ]] || local_deps=(NODE_PATH="$NODE_PATH")
  [[ -z ${LD_LIBRARY_PATH-} ]] || local_libs=(LD_LIBRARY_PATH="$LD_LIBRARY_PATH")
fi

runtime=$(mktemp -d /tmp/campuspool-qa-disposable.XXXXXXXX)
[[ $runtime == /tmp/campuspool-qa-disposable.* && -d $runtime && ! -L $runtime ]] || die 'could not establish a private runtime'
chmod 700 "$runtime"
mkdir -m 700 "$runtime/home" "$runtime/fixtures"
fixture_pid=
gateway_pid=
cleanup() {
  trap - EXIT INT TERM HUP
  for pid in "$gateway_pid" "$fixture_pid"; do
    if [[ -n $pid ]]; then
      kill -TERM -- "-$pid" 2>/dev/null || true
      kill -TERM "$pid" 2>/dev/null || true
    fi
  done
  for pid in "$gateway_pid" "$fixture_pid"; do
    if [[ -n $pid ]]; then
      for _ in {1..25}; do
        kill -0 "$pid" 2>/dev/null || break
        sleep .1
      done
      kill -KILL -- "-$pid" 2>/dev/null || true
      kill -KILL "$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
    fi
  done
  if [[ -d $runtime/pg ]]; then
    env -i PATH="$local_path" HOME="$runtime/home" LC_ALL=C "${local_libs[@]}" \
      "$pg_bin" -D "$runtime/pg" -m immediate -w stop >/dev/null 2>&1 || true
  fi
  rm -rf -- "$runtime"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

clean() {
  env -i PATH="$local_path" HOME="$runtime/home" TMPDIR="$runtime" LC_ALL=C \
    "${local_libs[@]}" "$@"
}

[[ $(clean "$node_bin" -p 'process.versions.node.split(".")[0]') == 24 ]] || die 'requires Node.js 24'
[[ $(clean pg_config --version) =~ ^PostgreSQL\ 17([.\ ]|$) ]] || die 'requires PostgreSQL 17'

# Reserve checks bind exact sockets briefly; all processes then claim their real
# sockets. They have to start successfully in this fresh deployment namespace.
db_port=$(clean "$node_bin" - 4198 4199 "$port" "$bind" <<'JS'
const net = require('node:net');
const [app,fixture,gateway,bind] = process.argv.slice(2);
const servers = [];
(async () => {
  for (const [host,port] of [['127.0.0.1',+app],['127.0.0.1',+fixture],[bind,+gateway],['127.0.0.1',0]]) {
    const server=net.createServer();
    servers.push(server);
    await new Promise((resolve,reject)=>server.once('error',reject).listen({host,port,exclusive:true},resolve));
  }
  console.log(servers.at(-1).address().port);
})().catch(()=>{process.exitCode=1;}).finally(()=>servers.forEach(s=>s.close()));
JS
) || die 'a required socket is not available'
[[ $db_port =~ ^[1-9][0-9]{3,4}$ && $db_port != 4198 && $db_port != 4199 && $db_port != "$port" ]] || die 'could not allocate database port'

# No user-supplied credentials. Credentials here are generated per disposable
# local cluster and are never written outside its owner-only runtime.
db_password=$(clean "$node_bin" -p 'require("node:crypto").randomBytes(32).toString("hex")')
printf '%s\n' "$db_password" > "$runtime/bootstrap-pw"
clean initdb -D "$runtime/pg" -L "$(clean pg_config --sharedir)" --locale=C -E UTF8 \
  --auth=scram-sha-256 --pwfile="$runtime/bootstrap-pw" -U postgres > "$runtime/init.log" 2>&1 ||
  die 'disposable database initialization failed'
rm -f -- "$runtime/bootstrap-pw"
expected_id=$(clean pg_controldata "$runtime/pg" | awk -F: '/Database system identifier/{gsub(/[[:space:]]/,"",$2);print $2}')
[[ $expected_id =~ ^[1-9][0-9]{14,24}$ ]] || die 'missing database launch identity'
clean "$pg_bin" -D "$runtime/pg" -l "$runtime/postgres.log" \
  -o "-h 127.0.0.1 -c unix_socket_directories='' -p $db_port -c log_min_messages=warning -c shared_buffers=32MB -c max_connections=30 -c max_parallel_workers=0 -c max_worker_processes=4" \
  -w start >/dev/null || die 'private database child failed'
read -r database_pid < "$runtime/pg/postmaster.pid"
[[ $database_pid =~ ^[1-9][0-9]*$ ]] && kill -0 "$database_pid" 2>/dev/null ||
  die 'private database child identity not available'

db_name=campuspool_registration_browser_test
pg_client() {
  clean env PGPASSWORD="$db_password" PGCONNECT_TIMEOUT=4 "$@"
}
pg_client createdb -h 127.0.0.1 -p "$db_port" -U postgres "$db_name"
observed=$(pg_client psql -X -qAt -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$db_port" -U postgres -d "$db_name" <<'SQL'
SELECT host(inet_server_addr()), inet_server_port(), current_database(),
       (pg_control_system()).system_identifier, pg_is_in_recovery(),
       (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname NOT IN ('pg_catalog','information_schema','pg_toast')),
       (SELECT count(*) FROM pg_namespace WHERE nspname NOT IN ('pg_catalog','information_schema','pg_toast','public')),
       (SELECT count(*) FROM pg_extension WHERE extname <> 'plpgsql'),
       (SELECT count(*) FROM pg_roles WHERE rolname <> 'postgres' AND rolname !~ '^pg_'),
       (SELECT count(*) FROM pg_database WHERE datname NOT IN
          ('postgres','template0','template1','campuspool_registration_browser_test'));
SQL
)
[[ $observed == "127.0.0.1|$db_port|$db_name|$expected_id|f|0|0|0|0|0" ]] ||
  die 'database is not newly initialized and empty'
pg_client psql -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$db_port" -U postgres -d "$db_name" \
  -c 'CREATE ROLE anon; CREATE ROLE authenticated;'

guard="$repo/ops/qa-preview/egress-guard.cjs"
db_url="postgres://postgres:$db_password@127.0.0.1:$db_port/$db_name"
setsid env -i PATH="$local_path" HOME="$runtime/home" TMPDIR="$runtime" LC_ALL=C \
  "${local_libs[@]}" "${local_deps[@]}" NODE_OPTIONS="--require=$guard" CP_QA_EGRESS_ROLE=fixture \
  QA_DISPOSABLE_REGISTRATION=YES QA_SYNTHETIC_MOBILITY_TEST=YES REGISTRATION_FIXTURE_DIR="$runtime/fixtures" OTP_DATABASE_URL="$db_url" \
  "$node_bin" e2e/registration-test-server.cjs > "$runtime/fixture.log" 2>&1 &
fixture_pid=$!
unset db_password db_url

ready=no
for _ in {1..120}; do
  kill -0 "$fixture_pid" 2>/dev/null || break
  if [[ -s "$runtime/fixtures/tls.crt" ]] && clean curl -fsS --noproxy '*' --connect-timeout 1 --max-time 2 \
       --cacert "$runtime/fixtures/tls.crt" https://127.0.0.1:4199/healthz >/dev/null 2>&1; then
    ready=yes
    break
  fi
  sleep .25
done
[[ $ready == yes ]] || die 'private fixture failed its verified TLS health check'

setsid env -i PATH="$local_path" HOME="$runtime/home" TMPDIR="$runtime" LC_ALL=C "${local_libs[@]}" \
  NODE_OPTIONS="--require=$guard" CP_QA_EGRESS_ROLE=gateway \
  CP_QA_PORT="$port" CP_QA_ORIGIN="$origin" CP_QA_BIND="$bind" CP_QA_CAPTURE_DIR="$runtime/fixtures" \
  CP_QA_TEST_ONLY=YES "$node_bin" ops/qa-preview/gateway.cjs &
gateway_pid=$!
printf 'QA-only runtime starting; wait for gateway health.\n'
# The fixture health endpoint is not a database readiness probe; withdraw the
# gateway even if the fixture stays alive after the disposable DB has exited.
while kill -0 "$fixture_pid" "$gateway_pid" "$database_pid" 2>/dev/null &&
      [[ -s $runtime/pg/postmaster.pid ]]; do
  sleep .5
done
die 'a supervised QA process exited'
