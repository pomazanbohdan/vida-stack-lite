# Project context

Repository: {{REPOSITORY}}
Selected projects: {{PROJECTS}}
Runtime bundle: {{BUNDLE}}
Machine configuration: agent-runtime.config.v1.yaml

This project-owned sidecar is the source map. Missing project values remain unresolved.

- Business requirements, system specifications and acceptance: owner input required.
- Product code: src/. Tests: tests/. Verification contract, suite limits and commands require owner configuration.
- Project documentation: docs/. Required policy: docs/agent-instructions/documentation-policy.v1.json.
- Work: .agent/work/. Coordination: .agent/coordination/.
- Delivery destinations and attributable user testing require explicit project values.

Framework documentation and agent instructions stay inside the runtime bundle.
Project documents and operational state stay outside it.
The bundle owns initialization and upgrades.
Repeat initialization and template updates preserve project values. No runtime
implementation, dependency, schema or template Source copies enter the project.
Provider and tenant bindings carry no policy or identity authority.

Differential comparison requires an explicit reference implementation.
Disabled comparison cannot establish migration parity. Changes to active v1
artifacts require a shipped bundle-owned atomic repair and recovery command first.
Template contract: bundle README.md and current v1 configuration schema.
