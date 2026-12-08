#!/usr/bin/env bash
# One command: start services, import the workflow fresh, send the sample leads, print timings.
set -e
cd "$(dirname "$0")"
./start.sh
node setup.js
node run-demo.js
