# V1-11 source accounting: offline evidence

Baseline: `e951ec054ff0aeb019065489dc3c779abdc2b617`. Companion evidence: [WXR and theme baseline #239](https://github.com/mosesjgunner/Renegade-CMS/pull/239) and [two-source PostgreSQL staging probe #242](https://github.com/mosesjgunner/Renegade-CMS/pull/242).

The V1-11 registry requires every discovered object to have a disposition. This test evaluates one narrow layer: the existing WordPress block/freeform converter, not a new schema, importer, or staging path. It walks the WordPress parser output recursively, independently of the converter's report and counters. It also checks that every emitted native block ID is covered and that every claimed target ID resolves, while allowing multiple source rows to refer to the same output.

| Offline input               | What the probe checks                                                                                                                                                                                                                                      |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Structured blocks           | Source paths reconcile for this fixture; exact text, approximate heading/group, empty text, omitted separator, and quarantined booking placeholder remain distinct. The booking placeholder is not recreated as functionality.                             |
| Static HTML                 | Paths reconcile at the parser's freeform-region granularity. Readable text survives, markup does not, and the report labels this an approximation.                                                                                                         |
| Gutenberg two-column layout | Both paragraphs reach native columns. **Known failure:** the converter reports the parent and paragraphs but omits both `core/column` wrappers. The independent inventory discovers five nodes while the report has three and still says `unaccounted: 0`. |

`tests/unit/v111-source-accounting.test.ts` marks only the independently checked column-wrapper invariant as an expected failure. That is a failed V1-11 acceptance condition, not a pass. Existing conversion output does not need to change to represent wrappers explicitly. After shared contract acceptance, proposed fix: account for parser-discovered paths independently of report size, represent converted or flattened wrappers without inventing new native blocks, and stop claiming zero gaps if inventory and report disagree. Remove `.fails` when the invariant really passes.

Reproduce with:

```sh
npx vitest run tests/unit/v111-source-accounting.test.ts tests/unit/s2-12-wordpress-conversion.test.ts
```

Local result: eight ordinary passing tests and one expected failure across two suites. Scoped ESLint and Prettier passed.

No production changes or changes to any companion PR. **NOT VERIFIED:** whole-site accounting, CSS/layout fidelity, dynamic behavior parity, public intake, and any live migration. No R3 real-fixture credit; Joomla/Drupal are not exercised here.

## WordPress columns follow-up

The table records the original baseline. The reported column-wrapper gap is now covered by ordinary regression checks, not an expected failure. The converter records each original column wrapper at the parser's actual path, whether native slots survive or the converter flattens the layout. Target IDs refer to emitted native children; no extra native blocks are created for the report. The test covers two native columns, three flattened columns, mixed direct children, and flattening due to a nested layout.

The missing-region count now compares the parsed paths to report paths. It correctly stays nonzero when an unsupported wrapper is reported but a nested source node is not separately represented. This does not claim complete accounting for every WordPress block family or whole-site import.
