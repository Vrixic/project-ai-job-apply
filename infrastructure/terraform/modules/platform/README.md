# Platform Module

Creates the lean AWS platform: VPC/subnets, encrypted RDS, S3 artifacts, SQS/DLQs, KMS, API
Gateway, Lambda request handling, Lambda durable workflows, alarms, budgets integration points,
and a one-off ECS/Fargate database-migration capability.

The request and workflow runtime is serverless. `deploy_gateway_lambda`,
`deploy_serverless_outbox`, and `deploy_profile_readiness_durable` allow immutable artifacts to be
deployed dark. `serverless_runtime_enabled` is the steady-state route/trigger kill switch: when
false, the Lambda integration remains deployable but no public route or workflow trigger is active;
when true, the JWT-protected default route, two public health routes, SQS starter, reconciler
schedule, and terminal-recovery rule activate together. There is no ECS or Temporal fallback.

Phase 2 community composition uses one independent `d2_community_runtime` deploy/activation
boundary. Its all-empty default creates no D2 function, queue, schedule, mapping, route, or NAT.
`deploy = true` requires exact immutable artifact identities, bounded Lambda concurrency/timeout,
queue retention/redrive values, alarm thresholds, the persistent data plane, and the reviewed
Secrets extension. It can create two versioned aliases, the dedicated encrypted Trust-signal
queue/DLQ, split least-privilege roles, and Lambda/queue alarms while all schedules, mappings, and
routes remain structurally absent.

`enabled = true` is a separate activation and additionally requires an explicit schedule; the
processing, contribution-delivery, and Trust-delivery worker, batch, lease, and retry policies; a
complete signed contribution policy/key pair; complete Trust reviewer/evidence/policy inputs;
route rate/burst budgets; runtime activation authority; and an accountable release-authority
token. Activation creates only exact routes: anonymous policy GET uses `NONE`, private capture
uses existing read/write scopes, candidate contribution/consent/owner Trust uses
`jobs:contribute`, and reviewer Trust uses its exact role scopes. D2 scopes are never added to the
generic `$default` route. No provider host, credential, NAT, egress rule, policy content, reviewer,
appeal timing, or activation value is supplied by module defaults.

`d2_community_runtime.maintenance_mode` defaults false. Setting it true pauses an already
activated D2 contribution/review boundary without changing activation inputs or destroying
resources. The existing scheduled rule and Trust-signal mapping are disabled in place, both D2
worker reservations become zero, and their existing `D2_COMMUNITY_RUNTIME_ENABLED` setting is
false. Gateway contribution and reviewer route flags become false, while the exact API routes,
queues, aliases, permissions, alarms, provider-only network, provider registrations, reviewer
assignments, policy inputs, and immutable artifact coordinates remain configured. The reviewed
nonzero concurrency inputs and mapping maximum remain validated and retained for resumption.
Maintenance neither grants authority nor bypasses any existing activation validation.

Unrelated D1 functionality and the independently owner-scoped private-capture routes remain
available. Private captures use Matching persistence and Profile account status; Jobs `0023`
and Trust `0004` change neither path. The optional read-only signed-policy endpoint also remains
unchanged. Existing handlers deny disabled contribution/reviewer routes before application
dispatch, and disabled worker configuration performs no database, queue, or provider setup.

Terraform changes are not atomic and zero concurrency does not terminate work already running.
Before a migration, independently verify the deployed Gateway/worker flags, zero D2 reservations,
disabled schedule/mapping, completed prior invocations and the bounded queue/in-flight drain
conditions in the release runbook. A timeout alone is not proof that retained asynchronous work
has retired. Keep pending jobs and signals intact; do not purge or reassign them. Resume only after
the coordinated schema and compatible immutable Gateway/worker artifacts are verified, by
reviewing a new plan with `maintenance_mode = false`. This restores the configured execution
limits and triggers, not a second set of resources or a historical binary rollback.

Development can explicitly set `d2_community_runtime.development_contributions_enabled = true`
to remove the signed contribution-policy renewal dependency. This optional flag defaults false
and is rejected unless `environment = "development"`. It does not activate the runtime on its
own. When the existing deployment and activation gates are enabled, only Gateway and the
scheduled contribution processor receive `D2_DEPLOYMENT_ENVIRONMENT=development` and
`D2_DEVELOPMENT_CONTRIBUTIONS_ENABLED=true`; signed policy and public-key environment values
are omitted even if legacy input values remain. Signature inputs may be omitted or empty, and
the legacy anonymous policy route is optional in this mode. A retained route does not reinstate
the signature requirement. Dark policy-only deployments still require signed configuration.

The development mode does not change managed OIDC/scopes, selected provider registries,
independent verification, Trust assignments/evidence, worker limits, alarms, role separation,
or production/store release boundaries. The selected JSON configuration is bounded to 3,000
base64-encoded bytes only in explicit development contribution mode; signed configurations retain
the 2,400-byte limit. Independently, the complete scheduled Lambda environment (every configured
key and value, including runtime policy and resource identifiers) must fit the
[4,096-byte Lambda limit](https://docs.aws.amazon.com/lambda/latest/dg/configuration-envvars.html),
measured as UTF-8 serialized JSON including delimiters and escaping, rather than raw
key/value or character counts. The scheduled runtime receives an empty Trust decision-evidence
allowlist: it can open/read cases using independent verification, but decision evidence is
configured only on the Gateway. Staging, production, and default development
behavior retain signed-policy verification.

`development_contribution_providers` is an optional list of unique exact `greenhouse`, `lever`,
`ashby`, `workday` and `other` (every other public website, ADR-069) names, defaulting to `["greenhouse"]` for backward compatibility. An explicit `[]`
denies all development providers. Every non-default selection requires the development
environment and the explicit development-contribution flag; it does not enable the deployment,
runtime, provider fetches, or registrations by itself. Only an already enabled development
Gateway and scheduled processor receive `D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON`, identically
encoded. The default Greenhouse-only selection omits this new environment key, preserving the
existing runtime environment shape. The Trust-signal runtime never receives it. Additional
provider activation still requires the corresponding reviewed source and independent-verification
registrations; contribution selection alone does not establish provider or publication readiness.

`development_contribution_domains` is an optional additional host restriction. Omission or `null`
preserves the existing environment shape and applies no extra restriction; `[]` denies every host.
A non-null list must contain only unique exact supported provider hosts, the one Workday host
rule `*.myworkdayjobs.com` (ADR-064), or `any-website` (ADR-069), and requires explicit development contribution mode.

`development_contributor_self_check_enabled` (default `false`) lets a contributor accept their own
contributed Workday page, recorded as a self-check, so the owner can test without a second person
(ADR-064). It requires the development environment and explicit development contribution mode, and
only the Gateway receives `D2_TRUST_CONTRIBUTOR_SELF_CHECK_ENABLED`. Only Gateway and the scheduled processor receive
`D2_DEVELOPMENT_CONTRIBUTION_DOMAINS_JSON`; the Trust-signal runtime is unchanged. The restriction
is intersected with the selected provider and its immutable descriptor, not a replacement for
either. In particular, global Lever can be selected while `jobs.eu.lever.co` remains denied.
This neither activates providers nor establishes representative-fixture or publication acceptance.
Matching exact source/verification registrations and the extension's separate detector-domain
policy remain required. The added JSON counts toward the development-only 3,000-byte encoded
configuration budget and the complete scheduled environment's 4,096-byte limit. Maintenance
retains the restriction while pausing execution.

`ai_review_enabled` and `any_employer_enabled` (both default `false`) are the two ADR-066 switches.
Neither reaches a runtime that is not activated, and each needs a reviewed platform apply of its own;
the D2 runtime release operator refuses a plan that changes them.

- `ai_review_enabled` runs the AI review in the scheduled function: it sets `SOURCE_VETTING_ENABLED`,
  lets only that function's role read the OpenAI key, through IAM and the private Secrets Manager
  endpoint, and adds alarms for a review that cannot run, because a share still undecided after 24
  hours is rejected. It uses the narrative-answers key and creates that secret when it is absent; put
  the key there before activation. The switch keeps the secret, so leave it on during a shutdown if
  narrative answers are off. `lambda_timeout_seconds` must be at least 120, and a schedule shorter
  than a long run is throttled. Its Jobs and Trust migrations must be applied first.
- `any_employer_enabled` reads one posting from an employer nobody registered. The processing retry
  delays must add up to at least one hour, because the last attempt rejects the share for good. It
  needs the owner's explicit yes (ADR-066 decision 13).
- `department_choice_enabled` (default `false`, ADR-072) lets the same scheduled function choose a
  department for published jobs whose employer named none. It sets `JOB_DEPARTMENT_CHOICE_ENABLED` and
  requires `ai_review_enabled`, whose key, network path and time limit it uses. Apply Jobs migration
  0034 first.
- `job_skills_enabled` (default `false`, ADR-075) lets the same scheduled function read the skills that
  published jobs name. It sets `JOB_SKILLS_ENABLED` and also requires `ai_review_enabled`. Apply Jobs
  migration 0035 first.

The gateway and reconciler are the only producers for the platform-CMK-encrypted outbox queue.
The durable orchestrator is outside the VPC and invokes an exact activity version; database
activity and terminal handlers remain private and retrieve only the database secret. A narrow
Terraform-owned CloudFormation stack is retained because the AWS provider does not expose the
durable function's checkpoint KMS input.

`aws_ecr_repository.migration` is the only application container repository. It is immutable,
scan-on-push, and KMS encrypted. A nonempty `migration_image` creates a one-off Fargate task
definition and must reference an exact digest in that repository. The task has no listener, uses
the existing application security group, retrieves only `DATABASE_URL`, and exits after applying
and verifying versioned PostgreSQL migrations. With public IP assignment disabled, exact-role
private endpoints provide ECR API/registry access, the regional ECR layer-bucket S3 path, Secrets
Manager, and CloudWatch Logs without adding NAT or general internet egress. The ECS cluster itself
has no continuously running service.

The lean defaults keep PostgreSQL Single-AZ, Redis absent, and NAT absent until measured or launch
evidence justifies expansion. Lambda concurrency and database-handler concurrency remain bounded
to protect the small database. Logs, native traces, queue age, DLQs, Lambda errors/throttles, RDS
capacity, and notification delivery remain visible through encrypted CloudWatch/SNS resources.

The retired gateway/worker ECS services, task definitions, Cloud Map, VPC Link, container
heartbeat alarms, gateway/worker ECR repositories, Temporal secret, and application task role are
not part of this module. Historical cutover evidence remains in delivery records and ADRs; it is
not an executable recovery path.
`persistent_data_plane_enabled` separates the hourly private database/endpoint data plane from the
retained serverless control plane. It defaults on for normal environments. A caller may disable it
only after traffic is quiesced and database deletion protection has been removed by a separate
reviewed apply. This generic switch is currently owned by synthetic staging under ADR-018; it is not
a production retention policy.

The optional D1 source-neutral ingestion composition is separately deployable and remains dark by
default: `deploy_ingestion_runtime`, `ingestion_runtime_enabled`, and the selected source enable
flags must be advanced deliberately, and the shared `runtime_activation_allowed` lifecycle
authority must permit trigger activation. Greenhouse, Lever, and Ashby use a bounded structured
`ingestion_provider_sources` list. Enabling any provider also requires
`ingestion_provider_activation_allowed=true` and `ingestion_provider_private_egress=true`. The
latter temporarily creates NAT routes in the already deployed provider-only private subnets and
moves only the ingestion runtime provider-fetch activity onto them. The free subnets and their
route tables remain after restoration with no default route so retained immutable Lambda versions
do not block cleanup or lose their exact network boundary. The coordinator, starter, terminal
handler, and shared private application subnets retain no default internet route.
Configuration supplies no arbitrary endpoint or credential. Each source is independently
default-off and remains subject to its exact persisted pause tuple. Its work queue
retains identifier-only nudges for four days. Its shared DLQ retains only value-free schedule,
terminal-metadata, durable-identifier, and nudge-failure envelopes for fourteen days and has no
automatic consumer or redrive. No
real-provider configuration, event-source mapping, schedule, or source is enabled by repository
defaults.

`deploy_public_job_reader` can dark-provision an immutable anonymous edge and a separate private
projection Lambda, each with reserved concurrency one. The edge has no VPC attachment, database
identity, RDS-IAM grant, database secret, or KMS-decrypt code path. It may invoke only the exact
qualified projection alias with an identifier-only request. Only the projection enters the VPC and
may connect as `ai_job_apply_public_job_reader`; its sole application read is the fixed
security-definer detail function from Jobs migration `0006_public_job_reader` or the bounded
sitemap function from migration `0013_public_job_sitemap`. This contains the
cluster-global PostgreSQL residuals behind a non-public fixed-query service boundary instead of
placing them in the anonymous runtime's compromise boundary.

The edge and projection require separate immutable S3 object versions and checksums. The edge
builder fails if its bundle contains the RDS signer, PostgreSQL client, database environment keys,
or public-reader database role marker; those dependencies exist only in the projection artifact.

The route additionally requires the explicit `public_job_route_activation_allowed` release flag,
the global serverless runtime and lifecycle gates, and the persistent data plane. Its rate and burst
remain frozen at one. Edge, projection, and route alarms are mandatory. The deprecated
`public_job_cluster_residual_accepted` input is retained only for state compatibility and has no
activation effect. Artifact publication, reviewed apply, abuse testing, truthful source fields,
indexing approval, and public-surface acceptance remain separate gates; defaults expose no route.

The exact sitemap route is created by the same activation expression as public job detail and is
absent under repository defaults. Its separate route metrics and alarms retain the same frozen
rate/burst and generic availability boundary; adding the source does not enable indexing or
crawling.

## Native resume control API network

`native_resume_control_network` supplies original revision, cluster and Lambda security groups.
The persistent data plane adds one private-DNS ECS interface endpoint and, for original address
lookup, one EC2 endpoint. Empty inputs and dormant mode add neither. TCP 443 ingress admits only
the supplied groups. Endpoint policies restrict launch/observation/address reads to original
roles and resources; they never grant task stop or interface mutation. Role IAM remains required.
Development/staging derive these inputs from their preparation releases, with address lookup
selected by the optional route configuration.

Retain original entries until drain. Check caller-owned outbound TLS rules, VPC membership and
other ECS/EC2 callers affected by private DNS before activation. Existing platform application
security groups permit outbound TLS. This is source configuration; managed DNS/reachability and
effective permission verification remain required. See
[local evidence](../../../../docs/product/delivery/evidence/d3-native-resume-private-network-2026-10-07.md).


Native material private access uses `native_material_control_network` and
`native_material_task_access`, both empty by default. Environment composition derives them from
retained control/task releases. The existing ECS, Secrets Manager and Lambda endpoints are shared
with the resume/preparation flows; no duplicate private DNS endpoint is added. Control roles read
only their database secret. Task roles read their exact provider/TLS versions and invoke only the
original numeric owner. SQL ingress includes declared preparation/control groups, with a
precondition rejecting material task groups that overlap these or the shared application group.
Task registration may precede control composition with no admitted task group; it is not evidence
that a task is ready to launch. Retain original bindings until drain is verified.


## Native task HTTPS reads and image pulls

Development and staging expose optional `native_material_read_networks` entries for
`cover_letter` and `resume`. Each creates a separate task security group in the existing VPC.
An empty `client_ipv4_cidrs` set explicitly closes ingress; reviewed canonical IPv4 ranges
admit only TCP 8443. Public client access requires explicitly selecting `0.0.0.0/0`.
Outbound access permits TCP 443; this is a port restriction, not a hostname firewall.
Runtime destination validation and exact role permissions remain separate controls.

Provision the groups first, review `native_material_read_network_bindings`, and copy the
returned existing public subnet IDs and dedicated group IDs into the original control or
resume preparation release. Task launch must use the returned `assign_public_ip = ENABLED`.
These outputs do not launch tasks, create DNS records or grant SQL access. Keep original groups
and release entries until their tasks drain. TLS identity, managed reachability and candidate
read authorization still require acceptance before activation.

Environment composition also derives `native_material_image_access` from retained task releases
and matching launch groups. When migration ECR endpoints exist, their private DNS intercepts
native image requests too. Exact original execution roles now receive registry authorization
and pull access only to their declared repositories through those endpoints. A separate endpoint
security group admits TCP 443 from original native task groups; it is attached only to ECR API
and registry endpoints. Migration logging access remains unchanged. No additional ECR endpoints
are created when migration endpoints are absent. Task registration can precede launch composition
with no admitted task group; that is not evidence of runnable tasks. The existing regional ECR
layer S3 path remains unchanged.


## Gateway native material release

`gateway_native_materials` is null by default in development/staging. Supplying `{}` wires the
existing Gateway to the separately provisioned packet encryption/HMAC keys and private KMS path,
with every native API switch false. It requires `restricted_packet_keys_provisioned` and the
Gateway deployment. Gateway publication waits for its packet policy and KMS endpoint resources.
No generated document body passes through the location/authorization routes.

Before activation, copy the exact `restricted_packet_key_bindings.fingerprint_key_arn` into
bootstrap's `gateway_packet_fingerprint_key_arn`; its workload-boundary addition allows only
`kms:GenerateMac` by the existing Gateway role, against that key, using HMAC-SHA-256. Encryption
and data-key operations continue under the existing tagged-key boundary and the new exact-key,
purpose-bound Gateway role policy. The private KMS endpoint preserves existing caller grants and
adds only the Gateway's exact packet-key operations. Provision keys first; no secret values belong
in these inputs.

Set `packet_protection_enabled` only after compatible Gateway/preparation/export/rights releases
and migrations are accepted. `read_authorizations_enabled` requires protection. Candidate reads
add `cover_letter_base_host`/`resume_base_host` matching the respective original image and route
configuration, plus the corresponding `*_locations_enabled` switch. Resume intake additionally
requires `resume_preparation_enabled` and enabled resume locations. This composition does not
activate vault reuse, publish images, provide DNS/TLS identities, authorize a provider or prove
managed end-to-end behavior. Initial keys remain retained; changing key identity requires a
separately reviewed historical-key transition, not replacing these retained resources.


Protected packet export uses the separate `restricted_packet_export_enabled` switch, false by
default. It requires retained packet keys and an enabled candidate-rights activity whose accepted
owner inventory includes Applications. The existing rights activity receives export configuration,
the exact encryption key and fingerprint identity. IAM and the private KMS endpoint grant only
purpose-bound `kms:Decrypt` on the encryption key; fingerprint identity does not grant MAC access.
The existing tagged-key workload ceiling already admits decryption, so no new bootstrap grant is
needed for this reader. Its publication waits for the reader policy and KMS endpoint.

This read path works independently of native generation/preparation releases so candidate export
can remain available during a generation pause. Keep the original keys and reader capability for
retained protected packets. Enable and verify the compatible export release before starting
protected packet writes. Historical key replacement and deployed export/deletion acceptance are
separate release work; no flag supplies those proofs.

## Read-only Applications restore reconciliation

`application_restore_reconciliation` defaults to null. An explicit development-only configuration
registers a separate Fargate task, task role and inline policy while the primary is dormant and
paid interface endpoints, serverless runtime and transition authority are disabled. Its `image` is independent
of `migration_image`; ordinary migration and Gateway permissions are unchanged. Retained Gateway
replay permission does not activate routes or triggers; fresh writer-drain evidence remains mandatory.
Required fields
are `run_id`, `source_sha`, immutable dedicated-repository `image`, `issued_at` and `expires_at`.
Use canonical whole-second UTC `.000Z` timestamps with a positive window of at most thirty minutes.

The task hardcodes the reconciliation CLI, read-only filesystem and disabled admission. Its role
permits only `kms:Decrypt` on the retained legacy-receipt key, its purpose and allowed context keys,
within inclusive issue/exclusive expiry IAM time bounds. The owning cipher supplies the complete
context. Registration creates no database, service, trigger or endpoint. This isolated diagnostic
uses the separately verified public Fargate AWS-egress/private-database network path.

Terraform validation does not establish image/source provenance, a fresh window, active quiescence
or snapshot lineage. Before one RunTask, independently bind the scanned receipt, exact task/image,
current state/full inputs, both isolated resource IDs/source snapshots, private network, zero backup
retention, absent primary, drained writers, unique execution intent and exact bounded overrides.
Historical transition timestamps are separate from this fresh permission window. IAM expiry limits
KMS authority, not SQL/process lifetime; observe the original task to terminal status and explicitly
stop it if its bounded execution cannot settle. Remove this registration through a reviewed null
configuration after terminal evidence and cleanup; preserve the retained key and all source backups.