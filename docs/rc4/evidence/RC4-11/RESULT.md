# RC4-11: Wallet link, signed text manifests, and public-only IPFS

Base: `66b901ada7546ddec5f813dfa60f951b815cf53e` (RC4-09 merge, #187).
Scope: #54, #55, #56 only. **IN PROGRESS** on all three; no E3 award.
No payment implementation, custody, or mandatory provider was added.

| Area                   | What is implemented and verified locally                                                                                                                                                                                                                                                                                                                                                                                                                                 | Remaining proof                                                                                                                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| #54 Wallet link        | One configured EVM network, injected wallet message-sign UI, a server-verified session-bound challenge, transactional single use, signed credential and status, and revocation. PostgreSQL journey covers concurrent attempts, wrong domain/network label, changed text, real-key signatures, old credential after relink, recovery-method isolation, and the authenticated credential/status route handlers.                                                            | **NOT VERIFIED:** a real external wallet's signing UI on an approved origin. A locally generated EOA is development evidence, not browser wallet interoperability.                                                       |
| #55 Content provenance | Current published text projection signed independently of wallet/IPFS. Separate Node CLI reads an out-of-band trusted publisher fingerprint and verifies artifact and text without app/DB. Tampered text, foreign-site lookup and member visibility fail. Historical public key survives rotation and new issuance verifies only with the new trusted key.                                                                                                               | A production-origin key-trust and rotation witness was not run. The CLI does not assert current publication or compromise status.                                                                                        |
| #56 Public asset pin   | Explicit consent, live row-locked eligibility, bounded metadata-scrubbed public image snapshot, and durable consent/receipt phases. Timeout-after-accept reconciles by CID before another upload. Private media/post and foreign site controls made zero provider calls in the fixture. Unpublish triggers owned withdrawal at the sweep. **Real loopback:** Kubo 0.34.1 started offline; node pin, separate CLI block readback, CID match and node unpin were verified. | **NOT VERIFIED:** a public gateway or independent remote peer retrieved the CID. An offline daemon is real local provider evidence only. Requires authorized public fixture and reachable owner node/independent reader. |

## Checks executed

- Fresh PostgreSQL 17.6 migration and repeated migrate acceptance: PASS. New migration is additive;
  normal core startup needs no optional provider settings. Existing fixture seed also passed.
- `tests/integration/rc411-provenance.integration.test.ts`: five passed with a disposable offline Kubo node.
  The first test boots without Web3/IPFS settings, rejects optional use, and publishes through core.
- Regression runs on this branch: five existing RC4-04 publishing tests and eight existing RC4-09
  commerce tests passed. The initial combined run found and corrected an import error in the new
  wallet test; the corrected RC4-11 suite was rerun with both a fixture and real offline Kubo.
- `tests/unit/member-identity.test.ts`: 14 passed.
- Full browser release CI / independent RC4-16 exit review: not run locally. Ledger and provider
  notes intentionally distinguish local proofs from unverified external journeys.

Operator settings, public-origin details, receipt handling and rollback:
[RC4-11 operator guide](../../RC4-11-OPERATOR-GUIDE.md).
