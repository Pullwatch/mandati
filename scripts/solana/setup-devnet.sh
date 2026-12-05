#!/usr/bin/env bash
# One-time (re-runnable) devnet setup for Mandati's Solana rail.
#   scripts/solana/setup-devnet.sh --dry-run   # print what would be sent, send nothing
#   scripts/solana/setup-devnet.sh             # do it
# Devnet (Agave 4.5) only accepts SBPFv3 programs. Anchor 1.1.2 / platform-tools v1.52 cannot build v3,
# so this script builds it with platform-tools v1.54 (downloaded once into ~/.cache/solana; the
# installed Anchor and Solana CLI are not changed). Tests keep using the default v0 build.
# Creates (only what is missing): DEVGEL mint (2 decimals, 1 unit = 1 tetri), owner + merchant token
# accounts, test DEVGEL for the owner, and deploys programs/mandate_vault. Writes the PUBLIC addresses
# to scripts/solana/devnet.json. Private keys stay in $MANDATI_KEYS (default ~/mandati-keys), never in git.
# DEMO NOTE: the deployer key also plays Nino's wallet (vault owner). That part is simulated.
set -euo pipefail

KEYS="${MANDATI_KEYS:-$HOME/mandati-keys}"
RPC="${SOLANA_RPC_URL:-https://api.devnet.solana.com}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROGRAM_DIR="$HERE/../../programs/mandate_vault"
# Solana CLI used ONLY for buffer cleanup + program deploy (the 3.x CLI's deploy fails against devnet).
# Every other step uses whatever `solana` is on PATH. PATH itself is not changed.
SOLANA_BIN="${SOLANA_BIN:-$HOME/.local/share/solana/cli-4.3.0/solana-release/bin/solana}"
OWNER_DEVGEL=10000000   # 100,000.00 test GEL in tetri
DRY=0
[[ "${1:-}" == "--dry-run" ]] && DRY=1

case "$RPC" in *mainnet*) echo "refusing to run against mainnet: $RPC" >&2; exit 1 ;; esac

say() { printf '%s\n' "$*"; }
run() { say "  + $*"; if [[ $DRY == 0 ]]; then "$@"; fi; }
# Public devnet RPC sometimes errors on a read; retry so a hiccup is not taken for "missing".
exists() { local i; for i in 1 2 3; do solana account "$1" -u "$RPC" >/dev/null 2>&1 && return 0; sleep 1; done; return 1; }
addr() { solana address -k "$1"; }

# Local key files only (no network). Created even in dry-run so addresses can be shown.
ensure_key() {
  if [[ ! -f "$KEYS/$1" ]]; then
    solana-keygen new --no-bip39-passphrase --silent -o "$KEYS/$1" >/dev/null
    say "  new local key: $KEYS/$1"
  fi
}

say "== keys ($KEYS)"
for k in deployer.json agent.json merchant-grocery.json merchant-pharmacy.json mandate_vault-program.json; do
  [[ -f "$KEYS/$k" ]] || { echo "missing $KEYS/$k" >&2; exit 1; }
done
ensure_key approver.json          # Gateway's approval key: co-signs payments above the threshold
ensure_key merchant-market.json   # kutaisi-market (adversarial shop): NOT in any vault's merchant list
ensure_key devgel-mint.json       # fixed address for the DEVGEL mint

DEPLOYER="$KEYS/deployer.json"
OWNER="$(addr "$DEPLOYER")"
MINT="$(addr "$KEYS/devgel-mint.json")"
PROGRAM_ID="$(addr "$KEYS/mandate_vault-program.json")"
say "  deployer/owner $OWNER  ($(solana balance -k "$DEPLOYER" -u "$RPC"))"
say "  agent          $(addr "$KEYS/agent.json")  ($(solana balance -k "$KEYS/agent.json" -u "$RPC"))"
say "  approver       $(addr "$KEYS/approver.json")"
say "  program id     $PROGRAM_ID"
say "  DEVGEL mint    $MINT"
[[ $DRY == 1 ]] && say "  (dry run: nothing below is sent)"

ata_of() { { spl-token address --token "$MINT" --owner "$1" --verbose -u "$RPC" 2>/dev/null || true; } | awk '/Associated token address/ {print $NF}'; }

say "== 1. DEVGEL mint (2 decimals, mint authority = deployer)"
if exists "$MINT"; then say "  exists"; else
  run spl-token create-token --decimals 2 "$KEYS/devgel-mint.json" --mint-authority "$OWNER" --fee-payer "$DEPLOYER" -u "$RPC"
fi

say "== 2. token accounts (owner + 3 shops)"
declare -A WALLET=(
  [owner]="$OWNER"
  [kutaisi-pharmacy]="$(addr "$KEYS/merchant-pharmacy.json")"
  [kutaisi-grocery]="$(addr "$KEYS/merchant-grocery.json")"
  [kutaisi-market]="$(addr "$KEYS/merchant-market.json")"
)
declare -A ATA
for name in owner kutaisi-pharmacy kutaisi-grocery kutaisi-market; do
  ATA[$name]="$(ata_of "${WALLET[$name]}")"
  if [[ -z "${ATA[$name]}" ]]; then
    # Mint not created yet (dry run): the ATA address is still deterministic, but spl-token needs the mint.
    say "  $name: will be created after the mint"
    run spl-token create-account "$MINT" --owner "${WALLET[$name]}" --fee-payer "$DEPLOYER" -u "$RPC"
  elif exists "${ATA[$name]}"; then say "  $name: ${ATA[$name]} exists"; else
    run spl-token create-account "$MINT" --owner "${WALLET[$name]}" --fee-payer "$DEPLOYER" -u "$RPC"
  fi
done

say "== 3. test DEVGEL for the owner (Nino, simulated)"
BAL="$( [[ -n "${ATA[owner]}" ]] && exists "${ATA[owner]}" && spl-token balance --address "${ATA[owner]}" -u "$RPC" || echo 0)"
if [[ "$BAL" != "0" ]]; then say "  owner already has $BAL DEVGEL"; else
  run spl-token mint "$MINT" "$(awk "BEGIN{printf \"%.2f\", $OWNER_DEVGEL/100}")" --mint-authority "$DEPLOYER" --fee-payer "$DEPLOYER" -u "$RPC" -- "${ATA[owner]:-<owner ATA>}"
fi

say "== 4. deploy programs/mandate_vault"
SO="$PROGRAM_DIR/target/sbpfv3-solana-solana/release/mandate_vault.so"
if [[ $DRY == 0 ]]; then
  say "  building SBPFv3 (platform-tools v1.54)"
  cargo-build-sbf --arch v3 --tools-version v1.54 --manifest-path "$PROGRAM_DIR/programs/mandate_vault/Cargo.toml" >/dev/null
fi
[[ -f "$SO" ]] || { echo "no SBPFv3 build yet; run without --dry-run" >&2; exit 1; }
# ELF e_flags holds the SBPF version; devnet rejects anything below v3.
[[ "$(readelf -h "$SO" | awk '/Flags:/ {print $2}')" == 0x3* ]] || { echo "$SO is not SBPFv3" >&2; exit 1; }
if exists "$PROGRAM_ID"; then
  say "  already deployed. To upgrade: solana program deploy $SO --program-id $KEYS/mandate_vault-program.json --keypair $DEPLOYER -u $RPC"
else
  say "  $(stat -c %s "$SO") bytes; rent ~$(solana rent "$(( $(stat -c %s "$SO") + 45 ))" -u "$RPC" | awk '/Rent-exempt/ {print $3}') SOL (+ a temporary buffer that is refunded)"
  [[ -x "$SOLANA_BIN" ]] || { echo "SOLANA_BIN not executable: $SOLANA_BIN" >&2; exit 1; }
  say "  deploy CLI: $("$SOLANA_BIN" --version)"
  # A failed earlier deploy leaves a buffer holding the rent; close it first to get the SOL back.
  if "$SOLANA_BIN" program show --buffers --buffer-authority "$OWNER" -u "$RPC" 2>/dev/null | grep -q '^[1-9A-HJ-NP-Za-km-z]\{32,44\} '; then
    run "$SOLANA_BIN" program close --buffers --keypair "$DEPLOYER" -u "$RPC"
  else say "  no leftover buffers"; fi
  run "$SOLANA_BIN" program deploy "$SO" --program-id "$KEYS/mandate_vault-program.json" --keypair "$DEPLOYER" -u "$RPC"
fi

if [[ $DRY == 1 ]]; then say "== dry run done: nothing sent"; exit 0; fi

say "== 5. write scripts/solana/devnet.json (public addresses only)"
for name in "${!WALLET[@]}"; do ATA[$name]="$(ata_of "${WALLET[$name]}")"; done
cat > "$HERE/devnet.json" <<EOF
{
  "cluster": "devnet",
  "programId": "$PROGRAM_ID",
  "devgelMint": "$MINT",
  "devgelDecimals": 2,
  "owner": { "wallet": "$OWNER", "tokenAccount": "${ATA[owner]}", "note": "deployer key simulates Nino's wallet" },
  "agent": "$(addr "$KEYS/agent.json")",
  "approver": "$(addr "$KEYS/approver.json")",
  "merchants": {
    "kutaisi-pharmacy": { "wallet": "${WALLET[kutaisi-pharmacy]}", "tokenAccount": "${ATA[kutaisi-pharmacy]}" },
    "kutaisi-grocery": { "wallet": "${WALLET[kutaisi-grocery]}", "tokenAccount": "${ATA[kutaisi-grocery]}" },
    "kutaisi-market": { "wallet": "${WALLET[kutaisi-market]}", "tokenAccount": "${ATA[kutaisi-market]}", "note": "adversarial shop, never in a vault's list" }
  }
}
EOF
say "  wrote $HERE/devnet.json"
say "== done. Put in .env: MANDATE_VAULT_PROGRAM_ID=$PROGRAM_ID  DEVGEL_MINT=$MINT"
