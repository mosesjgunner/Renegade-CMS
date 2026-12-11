# V1-21 contact CSV preview slice

The Audience CRM now has a browser-local review step. It reads a bounded UTF-8 CSV, lets the operator select the address column, and reconciles unique addresses, duplicate addresses, and invalid addresses from logical records, including quoted multiline cells. The existing server preview uses the same parser and classification. Neither preview writes contacts or authorizes sending. The operator surface only displays counts, and does not transmit the file.

The local proof is limited to parser, classification, repeat/site/mapping keys, consent quarantine and server-rendered control markup. The unit regression is `tests/unit/v121-audience-csv-preview.test.tsx`. Durable import, reviewed merge with suppression/order linkage, browser acceptance, audit and live provider checks are separate and not proven here.
