#!/bin/sh
set -eu

# Share the password-only sshd fixture with the Agent deployment tests.
image=shelf-ssh-agent-deploy-test
docker build -t "$image" e2e/connector/ssh-deploy
container=$(docker run --rm -d -p 127.0.0.1:2222:22 "$image")
trap 'docker stop "$container" >/dev/null' EXIT

env -u ELECTRON_RUN_AS_NODE NODE_ENV=test npm run build
env -u ELECTRON_RUN_AS_NODE NODE_ENV=test npx playwright test --project=ssh "$@"
