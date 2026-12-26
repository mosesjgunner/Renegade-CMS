# Renegade CMoS documentation

**Start here.** The current package is 0.5.1 on the pre-1.0 development line. This is the working manual, not a statement that every provider or deployment has been proven live.

| I want to…                                               | Read                                          |
| -------------------------------------------------------- | --------------------------------------------- |
| Understand Renegade and its main workspaces              | [Product guide](current/PRODUCT.md)           |
| Install, operate, update or recover my instance          | [Operator guide](current/OPERATIONS.md)       |
| Build, test or contribute safely                         | [Developer guide](current/DEVELOPMENT.md)     |
| Understand release evidence and what's still unverified  | [Release status and proof](current/STATUS.md) |
| Locate historical decisions, prompts, tests and evidence | [Archive index](current/ARCHIVE.md)           |

Detailed existing references remain available: [production deployment](PRODUCTION_DEPLOYMENT.md), [operational backup and restore](OPERATIONAL_BACKUP.md), [import and export](IMPORT_EXPORT.md), and [public API and webhooks](PUBLIC_API_WEBHOOKS.md). Check the current source and commands when a dated reference disagrees.

## Documentation policy

Current guides describe the product as it exists, including prerequisites and limitations. Historical plans and test receipts are evidence at the revision and environment recorded there, not current feature guarantees. Keep them at their original paths until any archive migration is independently checksummed, reproducible, and approved. New raw logs, browser traces, databases, credentials and build output do not belong in Git; preserve concise redacted evidence and a verified artifact reference when necessary.
