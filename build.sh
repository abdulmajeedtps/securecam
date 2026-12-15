#!/bin/sh
# One command for everything: checks, tests, web app, server package and (when this computer can) the APK.
#   ./build.sh                 everything this computer can build → ./release
#   ./build.sh android --cloud any single target from build.mjs, e.g. web, server, android, doctor
set -e
cd "$(dirname "$0")"
command -v node >/dev/null 2>&1 || { echo "Node.js 20+ is required: https://nodejs.org"; exit 1; }
if [ $# -eq 0 ]; then set -- all; fi
exec node build.mjs "$@"
