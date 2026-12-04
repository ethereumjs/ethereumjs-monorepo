process.stdout.write(`Live Sepolia ETHY/0 dev ring (WP-20):

  npm run ethy:dev-swarm -- anchor --custody 4
  npm run ethy:dev-swarm -- joiner --connect <anchor-enode> --verify

Flags: --ethy-only (joiner), --snap-bootstrap (anchor), --custody N, --full
Legacy alias: --sync-mode ethy → --ethy-only · --sync-mode snap → --snap-bootstrap
`)