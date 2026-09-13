# Taste

## Documentation
- Prefers comprehensive markdown documentation for project planning: a detailed PRD plus architecture/system design covering file and folder structure, route mapping, API endpoints and their purpose, and how services connect to each other. Confidence: 0.95
- Organizes planning docs in a dedicated plan folder with separate .md files per concern, and expects new features to be added to all relevant docs in that folder. Confidence: 0.8
- Expects the plan docs to record the rationale behind non-obvious decisions (e.g., usage-reservation and period-rollover semantics in `plan/data-model.md`) and to carry a per-phase implementation-status table, so the docs describe what actually exists rather than only what was intended. Confidence: 0.65
- Expects documented commands (runbook / `DEPLOYING.md`) to actually work as written: when a command he pastes from the docs fails, both the script and the doc references are fixed in the same pass (after the deploy-script rename the runbook was updated so the runbook and the script list agree). Confidence: 0.5
- Expects in-repo docs to cover operations as well as design: a deployment runbook (e.g. `DEPLOYING.md`) listing the exact commands in order, the account-side steps only they can perform themselves, the settings that fail SILENTLY if missed, and the support caveats of the chosen dependencies (e.g. experimental Node-middleware support on the Workers adapter). Confidence: 0.6
- Keeps the plan folder itself out of version control: `plan/` is gitignored, so the planning docs are local working files — kept up to date as behaviour changes but deliberately left uncommitted, with their absence from a commit called out so it is not mistaken for an oversight. Confidence: 0.55
