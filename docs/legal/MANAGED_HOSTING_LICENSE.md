# License and managed hosting

## Current license

Renegade-developed code is licensed under the **GNU Affero General Public License v3.0 or later** (AGPL-3.0-or-later), an OSI-approved open-source license. The definitive text is the repository root `LICENSE`.

## Commercial policy

Renegade's business model is a free, open core with money made on managed hosting and services:

- A person, creator, nonprofit, company, or merchant may self-host Renegade — including for commercial sites, shops, podcasts, communities, and memberships — without paying Renegade a fee. No royalty is imposed on site, shop, podcast, donation, or membership revenue.
- Anyone may offer services built on Renegade under the AGPL's terms. The AGPL's network clause applies: if you modify Renegade and offer it to users over a network, you must offer those users the corresponding source under the AGPL.
- Renegade's own managed offering is a commercial service, not a license gate on the code: the operated layer (provisioning, updates, backups and restore, email and AI plumbing, support escalation, fleet tools, verified listing) is provided by Renegade under its plan terms. That machinery is Renegade's own and is not part of the public repository.
- The Renegade name is protected as a trademark of the rights holder. The AGPL grants rights in the code, not in the Renegade name or branding.
- Third-party components (including Payload, Next.js, React, and Puck) retain their own licenses and notices; this document does not relicense dependencies or vendor software.

## Decision history

- Renegade was originally distributed under AGPL-3.0-or-later.
- On **November 22, 2026**, a transition to the Elastic License 2.0 (ELv2) was proposed "for rights review" and landed on `main` as a proposal: the `LICENSE` file and package metadata were swapped to ELv2 while the README framed the change as proposed and pending legal review. The proposal was never adopted as a final decision, and the repository presented both licenses inconsistently during this period.
- On **December 2, 2026**, the owner decided: **restore AGPL**. The ELv2 proposal is rejected and closed. The `LICENSE` file, package metadata, README, and contributor docs were aligned to AGPL-3.0-or-later in one restoration change.

Copies of Renegade previously published under AGPL terms remain licensed under those terms, as AGPL grants are irrevocable for copies already distributed.
