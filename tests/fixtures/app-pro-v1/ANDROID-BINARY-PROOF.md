# APP-PRO Android SDK binary proof

## Executed 2026-12-29

Baseline: `6b24a9fb3d35b14ae9402c21b6ec836824960977` (merged #427). The follow-up adds offline AAB output to the existing APK adapter and verifies exact embedded AppSpec bytes in both formats. Reader and staff generated projects were compiled with actual Android API 36 resources, Java 17, DEX and Gradle packaging. The isolated offline adapter built all four outputs with strict dependency verification. These are debug-signed synthetic fixture binaries; no actual customer or production signing material was used.

| Fixture              | Output | Bytes | SHA-256                                                            |
| -------------------- | ------ | ----: | ------------------------------------------------------------------ |
| `com.example.reader` | APK    | 84399 | `d980d7b15cb010aebe87bb7870072fa941b66eb32c8a82449a047a12a59e8cf0` |
| `com.example.reader` | AAB    | 74385 | `e9e6dc727458f87c49e8453987d099a163ec505af4acfe14d2db0d7aa66692db` |
| `com.example.staff`  | APK    | 75426 | `6c58b012576147fc4224b29f49f81ee49bb61d404b80563bdc297e85d3951cc1` |
| `com.example.staff`  | AAB    | 65904 | `a49a909d178112e70d7c54e54218d7de4731613b6e38f40d220ed0bf4fb4d55e` |

All outputs carried the exact source AppSpec and DEX. APK signatures were independently checked by SDK apksigner; AAB entry signatures by Java 17 JarFile after consuming the complete signed entry. Real negative tests rejected a mismatched certificate fingerprint, mismatched frozen snapshot digest, and unsigned content appended to a valid signed AAB. The application package identities differed, and reader media playback permissions were absent from staff. No physical Android install or phone-side feature acceptance occurred. No KVM device was available in the build host. No claims about app-store eligibility or availability.

## Reproduce

Use the pinned Gradle 8.13 distribution and wrapper checksums from `android-template.ts`, AGP 8.13.2, SDK Platform 36 (r2 in this proof), build-tools 35.0.0, JDK 17 (Temurin 17.0.21.1+2 in this proof). Provision a cache on an approved networked setup computer, verify official archive checksums, and independently review dependency verification and lock files before using them. This proof's first bootstrap generated verification metadata and lock SHA-256s `7690c6b1e715f891dde0e50b0aaa782b38cba2b8f4bbb3585f7e0a1e77854568` and `497c120792f70aa013c0f2cbab4dce0f3664e5ec6ab09efcd393dcbf9777dda2`; those receipts are not an independent supply-chain audit. Supply a separate ephemeral fixture debug keystore; do not commit it. The proof certificate fingerprint is `62233631861a313ef11641bb3c4be465cf75e0f38559cc108a6c8427769cc8f7`. Different keys yield different artifact bytes.

Inside an actual network-isolated executor containing the reviewed cache, SDK and JDK, run:

```sh
node --import tsx tests/fixtures/app-pro-v1/native-android-binary.proof.mts \
  --isolated /absolute/toolchain.json /absolute/new-fixture-directory
```

The toolchain file matches `OfflineAndroidToolchain`; it must reference only trusted local paths. The `--isolated` flag acknowledges a boundary provisioned outside the program; it does not create isolation. The fixture directory must be new. Discard fixture signing material after inspection. The four binaries, source manifests, receipts and checksum manifest were retained separately from the repository (no binaries or private keys in git).

## Remaining gates

The native Settings build runner remains deliberately unconfigured. A production-ready implementation needs fenced artifact promotion/download, trusted isolated worker deployment, resource/cancellation handling, owner-controlled signing, independent device/install/update/login and real provider sandbox acceptance. Apple native parity and Xcode/device acceptance are separate. This is binary compilation and verification proof, not release certification.
