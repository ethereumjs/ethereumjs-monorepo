#!/usr/bin/env bash

# --------------------------------------------------------------------
# preinstall: npm >= 7 is required (workspaces). npm >= 11.10 is
# recommended: older npm ignores the `min-release-age` supply-chain
# cooldown in .npmrc and prints "Unknown project config" on every command.
# --------------------------------------------------------------------

set -o errexit

NPM_V=$(npm -v)
NPM_MAJOR_V=$(echo "$NPM_V" | cut -d. -f1)
NPM_MINOR_V=$(echo "$NPM_V" | cut -d. -f2)

if [[ "$NPM_MAJOR_V" -lt 7 ]]; then
  echo 'npm version 7 or greater is required for workspaces support. Please update with "npm i -g npm@latest"'
  exit 1
fi

if [[ "$NPM_MAJOR_V" -lt 11 || ( "$NPM_MAJOR_V" -eq 11 && "$NPM_MINOR_V" -lt 10 ) ]]; then
  echo "warning: npm $NPM_V ignores the min-release-age cooldown in .npmrc. Update with \"npm i -g npm@latest\" (>= 11.10)."
fi
