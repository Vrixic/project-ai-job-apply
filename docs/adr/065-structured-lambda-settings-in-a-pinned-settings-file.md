# ADR-065: Structured Lambda settings in a pinned settings file

Status: Accepted 2026-12-07 (engineering decision under the owner's 2026-12-01 direction to resolve
blockers); built, not released
Date: 2026-12-07

## Context

A Lambda function's environment holds about 4 KB. Measured as compact JSON, AWS refuses a function
configuration above 4,096 bytes. The Gateway has been close to that since November: ADR-061 recorded
4,091 of 4,096 bytes and shortened one setting to fit.

On 2026-12-03 the limit blocked a feature. Switching the job-sharing route on (ADR-064) adds the
Trust reviewer assignments and policy values to the Gateway. With everything released since
November, the Gateway's settings came to about 5,290 bytes and AWS refused the update part-way
through an apply. The scheduled D2 function has the same limit and was 27 bytes over once Workday
and one more reviewer role were added. The route has in fact been off in every deployment since
2026-11-18.

Shortening settings no longer works. The settings that grow are lists and documents: one entry per
reviewer, per retained task revision, per signed policy. Every new reviewer or revision would hit
the limit again.

Options considered:

1. **Read the settings from S3, Secrets Manager or Parameter Store at start.** No size limit, but a
   new network dependency, new permissions and a new failure at every cold start. Parameter Store
   has its own 4 KB limit per value.
2. **Split the Gateway into several functions.** Does not stop the growth of any one function's
   lists, and changes the public boundary for a configuration problem.
3. **Ship the settings as a file beside the code, in a Lambda layer.** No network call, no new
   permission, no size limit that matters (a layer may be 250 MB), and a published function version
   names its layer version, so code and settings stay one immutable unit.

## Decision

1. **Structured settings are delivered in a settings file.** Terraform writes them to one JSON
   object of strings, packs it as `settings/settings.json`, and publishes it as a Lambda layer for
   that function. The runtime finds it at `/opt/settings/settings.json`. Each function has its own
   layer; today the Gateway and the scheduled D2 function.
2. **The environment pins the file.** `SETTINGS_FILE_SHA256` in the function's environment is the
   SHA-256 of the file. Before reading any configuration, the function reads the file, checks the
   digest, and adds the settings to its environment. It refuses to start if the file is missing,
   differs from the pin, is not a flat object of strings, or contradicts an inline setting. Without
   the pin it reads nothing. Error messages never contain setting values.
3. **One list decides what moves.** `lambda_settings_file_keys` in the platform module names the
   settings that go to the file: lists, documents, and the Trust and contribution policy values that
   belong with them. Switches, resource identifiers and anything an operator script reads from the
   function stay inline, so operator checks and kill switches stay visible where they are.
4. **One switch turns it on.** `lambda_settings_file_enabled` is off by default; off, nothing
   changes. It is switched on per environment only after the functions run a build that reads the
   file, and off again before rolling back to a build that does not.
5. **The limit is checked at plan time.** Both functions refuse a plan whose inline environment is
   above 4,096 bytes as compact JSON, with a message that names this switch and list. An oversized
   configuration no longer fails half-way through an apply.

## Consequences

- With today's development settings and job sharing on, the Gateway's inline settings are about
  3,720 bytes and the scheduled D2 function's about 3,350 with every employer source configured. New reviewers, retained revisions and
  signed policies no longer count against the limit.
- A new switch or identifier still adds to the inline environment. When the plan-time check fails,
  the fix is to add a structured or policy setting to the list, not to shorten values.
- A settings change publishes a new layer version and a new function version. Rolling an alias back
  restores that version's settings as well as its code.
- Settings in the file are protected by Lambda's own encryption and by `lambda:GetLayerVersion`,
  not by the platform KMS key that encrypts the environment. They are not secrets: secret values
  stay in Secrets Manager and only their identifiers are settings. Reviewer assignments contain
  sign-in subjects, as they already do in Terraform state.
- Terraform gains the `hashicorp/archive` provider to build the layer archive. The archive is
  written under `.terraform/` at plan time and must be present when that plan is applied, so a plan
  is applied from the working directory that made it. That is already how reviewed plans are
  applied here.
- Operator scripts that read a moved setting from a function's environment would no longer find it.
  None does today; a future one reads the layer or keeps its setting inline.

## Rollout

1. Release Gateway and D2 community builds that contain the reader. With the switch off they behave
   as before.
2. Set `lambda_settings_file_enabled = true`, review the plan (two new layers, two function
   configuration changes, new function versions), and apply.
3. Only then switch on settings that need the room, such as the job-sharing route.

To roll back past step 1, first set the switch to false.
