# RC4-11 operator guide

All three optional surfaces are off until configured. Existing sign-in, publishing, media and
commerce do not read any wallet or IPFS provider to complete their regular work.

## Wallet ownership proof

- Use one configured HTTPS `APP_URL` and set `RENEGADE_WALLET_LINK_CHAIN` to one EVM chain ID.
  HTTP loopback is allowed for development only. This rollout supports externally owned accounts
  in an injected browser wallet; no contract-wallet verification, wallet sign-in or RPC.
- Provision `RENEGADE_WALLET_SIGNING_KEY` as base64-encoded Ed25519 PKCS#8 DER from your installation
  secret manager. Do not use the content key, a wallet key, or an evidence-fixture key.
- In Member Settings, sign the link message only. A wallet link cannot authorize transactions, grant
  roles, replace passkeys/email, or merge accounts. The signed network label is validated against the
  configured chain; a message signature does not attest that the wallet queried a live chain.
- Share a downloaded credential only with the verifier you choose. Verify using the independently
  trusted issuer key and send the artifact as `{"credential": …}` to
  `POST /api/member-auth/wallet?action=status` for current status. The endpoint returns no member
  directory. Unlink invalidates credentials immediately. Credentials expire in 24 hours. Rotation of
  the wallet-credential key stops online verification of credentials signed by the previous key;
  ask the member to issue a new credential. Offline signature validity is not current status.
- Configure the site's client-keyed abuse controls for the status endpoint at the edge.

## Signed public article text

- Provision `RENEGADE_PROVENANCE_SIGNING_KEY` as a separate operator-managed Ed25519 PKCS#8 DER
  key, base64 encoded. Never commit private keys, send them through chat, or place them in backups
  exported to readers. Key fingerprints are SHA-256 of SPKI DER.
- An authorized administrator can issue a signed text manifest from a published article's history
  view. It attests the defined plain-text projection, **not** rendered HTML, media, authorship,
  factual accuracy or blockchain timestamp. IPFS does not have to be enabled.
- Download the manifest-and-text JSON. Acquire the public SPKI and fingerprint from a trusted
  source separate from the artifact. An issuer key record is available at
  `/api/provenance/keys/<kid>`; pin its identity out of band. A self-supplied key or a fingerprint
  copied only from the artifact is not trusted publisher proof.
- Verify on a separate host with just Node:
  `node scripts/verify-content-manifest.mjs artifact.json trusted-key.json https://example.test PINNED_SHA256`.
  Rotate with a new key and publish its fingerprint through the same trusted channel; retain the
  prior public key/fingerprint for historical downloaded artifacts. The CLI cannot assert current
  publication or key compromise status. When a key is compromised, remove its fingerprint from
  trusted verifier configurations; never continue trusting it just because signatures validate.
  Origin downloads stop when a revision ceases to be current/public.

## Optional public-only IPFS

- Use a dedicated, operator-owned Kubo instance in the same loopback network namespace. Set
  `RENEGADE_IPFS_LOOPBACK_PORT` and pin its `RENEGADE_IPFS_NODE_ID`; do not expose the RPC port.
  No remote RPC or hosted pinning service is accepted here. The job worker that uses these
  settings must share the same backing CMS database, local media storage and node.
- In a published article's history view, deliberately authorize export of its current hero image.
  Only eligible owned/public-domain approved local still raster media is supported in this slice.
  Export is a metadata-scrubbed, bounded WebP derivative, not the original file. The app rechecks
  the same snapshot before writing any bytes to Kubo.
- A local pin receipt is not public retrieval proof. For live acceptance, use only an authorized
  disposable public fixture. Independently retrieve its raw CID from a remote peer/gateway and
  verify CIDv1 raw/SHA-256 from the returned bytes. Record the exact candidate SHA, CID, byte digest,
  gateway/peer, date and observed owned-node unpin. Do not claim public interop from simulator or
  local readback.
- Withdraw in history or unpublish. A worker with the `operations` queue reconciles every two
  minutes in bounded batches. Keep the original node available until withdrawals are confirmed.
  External copies may remain indefinitely. Back up manifest records, release consent and receipts
  under your installation's PostgreSQL backup policy. Rolling back the migration deletes local
  records; drain/withdraw active pins on the owned node before rollback. Uninstall cannot recall
  outside copies.
