// Public keys whose diagnostics codes this app accepts (base64url, raw Ed25519). The private key stays on
// the developer's PC (%APPDATA%\diag-signing, made by tools/diag-code.mjs keygen). To change keys, add the
// new one here first and remove the old one a release later, so codes already handed out keep working.
// There is deliberately no setting, flag or environment variable that adds a key.
export const TRUSTED_KEYS: readonly string[] = [
  'cmwByTxFgn2pHNrpDZfT5cBJag4FUJWqYYrwmDHPSlg' // 3055125d70b433b4, made 2026-12-14
]
