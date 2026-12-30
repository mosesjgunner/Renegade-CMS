# EXTENSION-PRO v1 — release assets (in-repo copy)

The durable copy of the A12 release assets, committed into the repo
so nothing depends on expiring download links. The record of record
is `../release.json` (A12, PASS with the owner's performance
exception); every hash below is copied from it and was re-verified
against these files on 2026-12-30.

Each asset is stored base64-encoded as `<name>.b64` (the connector
that landed them carries text only). Restore any asset byte-for-byte
with: `base64 -d <name>.b64 > <name>` — the sha256 of the decoded
file must match the table below.

| File                                                    | sha256                                                             |
| ------------------------------------------------------- | ------------------------------------------------------------------ |
| `agent-a-extension-pro-9e99db69.bundle`                 | `cd582b4a9c2bb90262e4451f6e1dd64c53bb8819e82d298a9122f992819579a9` |
| `renegade-extension-sdk-0.1.0.tgz`                      | `55fd6bc908a1b10bb64ce36ab50da19e7f059ef270143276da8e3c187df64bd8` |
| `B09-handoff.tar.gz`                                    | `5e5e6ce870e1176fbf885e24d8a5cee6f7aac1378fce4d75e5dba9f1039373f9` |
| `example.workshops-0.1.3.repkg`                         | `50ff0ed4798a6cfeaa904e72a5b9c26883d11b51f124b0dc9ce7af4489a97adf` |
| `example.workshops-0.2.3.repkg`                         | `981a8412cadd77ffa41437bb15c715302381fc74ecd8ddfe16661d415563aa54` |
| `example.reading-guide-0.1.4.repkg`                     | `7d46c4b2212a23a55f2c08ad4ea51894d2361cdc2980207c7e0af63826583231` |
| `example.reading-guide-0.2.4.repkg`                     | `6ec0115d4c9ecf85550f22e0fae7a033a16893afa07a1905f1a8e0951102eeb1` |
| `example.workshops-0.1.2.repkg` (negative control)      | `aee7702efa587e35077f75386c7b1dfa6d8c05a99eac9066758e9127566739ed` |
| `example.word-counter-0.1.0.repkg` (reference consumer) | `2056586392e6f38a4a616c767a6a20e1cbdcb28b4865e962f5c6cf5886ac2242` |

## The two candidate tarballs are NOT here — by design

`renegade-cms-extpro-rc6.tar.gz` (sha256 `ca2141f09aa4996289b02f5cfb65c25d91d02c9b5d1a404ca6e5c5109a157a63`)
and `renegade-cms-extpro-rc5.tar.gz` (sha256 `d24f4067093d9dd65193cdc49ad97c1331733f2c3093fe0df6119c68ed6eaf9d`)
are 682 MB each — too large for git and for the connector. They are
also fully reproducible: the git bundle above contains the exact
release commit `9e99db69`, and the candidate archive recipe is
deterministic (regeneration during A11 verification reproduced the
rc6 digest byte-for-byte). Restore the commit from the bundle,
re-run the archive recipe from `handoff/A/A11-rc6/install/`, and the
result is the recorded tarball, bit for bit. The platform source
itself is on `main` (PR #441).
