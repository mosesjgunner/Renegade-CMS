# V1-23 automation event source status

This slice makes the Audience Command Center distinguish a saved definition's lifecycle from a connected event source. The existing subscriber confirmation service calls the general automation executor for `confirmed-subscription`. The scheduled resume task can continue delays; it does not originate a new trigger. Form intake and community notifications have separate execution paths.

The command center now distinguishes connected subscription confirmation from inactive, awaiting approval, and disconnected definitions. A saved commerce, publication, form, release, anniversary or community trigger does not establish that a product action raises that event. This slice does not wire any new trigger, send any messages, or change approval or eligibility.

Local proof: nine source-status tests cover known but unwired sources, malformed definitions, pauses and approval. Existing command-center and audience-engine unit checks also pass. The integrated V1-23 result remains unverified: real source-to-worker journeys, launch gates from V1-02/21/22, visual authoring and failure/restart behavior still need proof.
