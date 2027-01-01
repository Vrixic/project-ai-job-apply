mock_provider "aws" {
  mock_data "aws_availability_zones" {
    defaults = { names = ["us-east-2a", "us-east-2b"] }
  }
  mock_data "aws_region" {
    defaults = { region = "us-east-2", name = "us-east-2" }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "111122223333" }
  }
  mock_data "aws_iam_policy" {
    defaults = { arn = "arn:aws:iam::111122223333:policy/ai-job-apply-staging-workload-boundary" }
  }
  mock_data "aws_prefix_list" {
    defaults = { id = "pl-s3gateway" }
  }
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
  mock_resource "aws_lambda_function" {
    defaults = {
      version       = "1"
      qualified_arn = "arn:aws:lambda:us-east-2:111122223333:function:mock:1"
    }
  }
  mock_resource "aws_cloudformation_stack" {
    defaults = {
      outputs = {
        DurableAliasArn   = "arn:aws:lambda:us-east-2:111122223333:function:ai-job-apply-staging-profile-readiness-durable:staging"
        DurableVersionArn = "arn:aws:lambda:us-east-2:111122223333:function:ai-job-apply-staging-profile-readiness-durable:1"
      }
    }
  }
  mock_resource "aws_lambda_alias" {
    defaults = {
      arn        = "arn:aws:lambda:us-east-2:111122223333:function:mock:staging"
      invoke_arn = "arn:aws:apigateway:us-east-2:lambda:path/2015-03-31/functions/arn:aws:lambda:us-east-2:111122223333:function:mock:staging/invocations"
    }
  }
  mock_resource "aws_db_instance" {
    defaults = {
      resource_id = "db-ABCDEFGHIJKLMNOPQRSTUVWX"
      address     = "database.cluster.us-east-2.rds.amazonaws.com"
      port        = 5432
      db_name     = "ai_job_apply"
    }
  }
}

mock_provider "random" {}
mock_provider "time" {}

variables {
  name        = "ai-job-apply"
  environment = "staging"
  vpc_cidr    = "10.30.0.0/16"

  oidc_issuer                               = "https://identity.example.test/"
  oidc_audience                             = "https://api.example.test"
  deploy_applications                       = true
  deploy_gateway_lambda                     = true
  gateway_lambda_artifact_s3_key            = "lambda/gateway.zip"
  gateway_lambda_artifact_s3_object_version = "gateway-version"
  gateway_lambda_artifact_sha256            = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  gateway_lambda_artifact_base64sha256      = "YWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWE="
  gateway_lambda_extension_layer_arn        = "arn:aws:lambda:us-east-2:590474943231:layer:AWS-Parameters-and-Secrets-Lambda-Extension:114"

  # Test-only reusable active input; it is not a platform-module variable or deployment default.
  d2_active_runtime_fixture = {
    deploy                                         = true
    enabled                                        = true
    policy_endpoint_enabled                        = true
    artifact_s3_key                                = "lambda/d2/community.zip"
    artifact_s3_object_version                     = "d2-community-version"
    artifact_sha256                                = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    artifact_base64sha256                          = "YmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmI="
    lambda_extension_layer_arn                     = "arn:aws:lambda:us-east-2:590474943231:layer:AWS-Parameters-and-Secrets-Lambda-Extension:114"
    scheduled_reserved_concurrency                 = 1
    signal_reserved_concurrency                    = 2
    lambda_timeout_seconds                         = 60
    queue_visibility_timeout_seconds               = 120
    queue_message_retention_seconds                = 86400
    dead_letter_retention_seconds                  = 1209600
    queue_max_receive_count                        = 3
    schedule_expression                            = "rate(5 minutes)"
    processing_policy_version                      = "d2-synthetic-processing.v1"
    processing_worker_id                           = "d2:processing"
    processing_batch_limit                         = 5
    processing_max_attempts                        = 3
    processing_claim_lease_milliseconds            = 60000
    processing_retry_delay_milliseconds            = [1000, 5000]
    contribution_delivery_worker_id                = "d2:contribution-delivery"
    contribution_delivery_batch_limit              = 5
    contribution_delivery_max_attempts             = 3
    contribution_delivery_claim_lease_milliseconds = 60000
    contribution_delivery_retry_delay_milliseconds = [1000, 5000]
    trust_delivery_worker_id                       = "d2:trust-delivery"
    trust_delivery_batch_limit                     = 5
    trust_delivery_max_attempts                    = 3
    trust_delivery_claim_lease_milliseconds        = 60000
    trust_delivery_retry_delay_milliseconds        = [1000, 5000]
    trust_signal_batch_size                        = 5
    provider_activation_allowed                    = true
    provider_private_egress                        = true
    provider_sources_json                          = "[{\"schemaVersion\":1,\"provider\":\"lever\",\"sourceId\":\"synthetic-lever\",\"enabled\":true,\"site\":\"synthetic\",\"region\":\"global\",\"companyName\":\"Synthetic Company\",\"verifiedCompanyDomain\":\"example.test\"}]"
    provider_verification_registrations_json       = "[{\"sourceId\":\"synthetic-lever\",\"provider\":\"lever\",\"pageVariant\":\"lever-posting-v1\",\"atsTenant\":\"synthetic\",\"sourcePolicyVersion\":\"d2-synthetic-source.v1\"}]"
    ugc_contribution_policy_version                = "d2-synthetic-consent.v1"
    signed_policy_json                             = "{\"synthetic\":true}"
    signed_public_keys_json                        = "{\"synthetic-key\":\"public\"}"
    trust_reviewer_assignments_json                = "[{\"issuer\":\"https://identity.example.test/\",\"subject\":\"auth0|synthetic\",\"roles\":[\"case_reader\"],\"verifiedRequesterTakedown\":false}]"
    trust_evidence_allowlist_json                  = "[]"
    trust_policy_version                           = "d2-synthetic-trust.v1"
    trust_appeal_window_milliseconds               = 86400000
    trust_system_actor_id                          = "019d04cf-1f80-7000-8000-000000000099"
    route_throttling_rate_limit                    = 5
    route_throttling_burst_limit                   = 5
    lambda_error_alarm_threshold                   = 0
    lambda_throttle_alarm_threshold                = 0
    lambda_duration_alarm_threshold_milliseconds   = 45000
    application_failure_alarm_threshold            = 0
    queue_age_alarm_threshold_seconds              = 300
    dead_letter_alarm_threshold                    = 0
    release_authority                              = "synthetic-release-authority"
  }
}

run "d2_defaults_create_nothing" {
  command = plan

  assert {
    condition = (
      !var.d2_community_runtime.deploy &&
      !var.d2_community_runtime.enabled &&
      !var.d2_community_runtime.maintenance_mode &&
      !var.d2_community_runtime.development_contributions_enabled &&
      var.d2_community_runtime.development_contribution_providers == tolist(["greenhouse"]) &&
      var.d2_community_runtime.development_contribution_domains == null &&
      var.d2_community_runtime.signal_reserved_concurrency == 0 &&
      !var.d2_community_runtime.policy_endpoint_enabled &&
      length(aws_lambda_function.d2_community_scheduled) == 0 &&
      length(aws_lambda_function.d2_trust_signal) == 0 &&
      length(aws_sqs_queue.d2_trust_signal) == 0 &&
      length(aws_sqs_queue.d2_trust_signal_dead_letter) == 0 &&
      length(aws_cloudwatch_event_rule.d2_community_schedule) == 0 &&
      length(aws_lambda_event_source_mapping.d2_trust_signal) == 0 &&
      length(aws_apigatewayv2_route.d2_community_protected) == 0 &&
      length(aws_apigatewayv2_route.d2_contribution_policy) == 0 &&
      length(aws_nat_gateway.ingestion_provider) == 0 &&
      length(aws_nat_gateway.this) == 0
    )
    error_message = "Default Phase 2 composition must create no D2 compute, queues, schedules, mappings, routes, or NAT."
  }
}

run "d2_dark_deploy_has_immutable_compute_queues_and_alarms_without_triggers" {
  command = plan

  variables {
    d2_community_runtime = {
      deploy                                         = true
      enabled                                        = false
      policy_endpoint_enabled                        = true
      artifact_s3_key                                = "lambda/d2/community.zip"
      artifact_s3_object_version                     = "d2-community-version"
      artifact_sha256                                = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
      artifact_base64sha256                          = "YmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmI="
      lambda_extension_layer_arn                     = "arn:aws:lambda:us-east-2:590474943231:layer:AWS-Parameters-and-Secrets-Lambda-Extension:114"
      scheduled_reserved_concurrency                 = 1
      signal_reserved_concurrency                    = 1
      lambda_timeout_seconds                         = 60
      queue_visibility_timeout_seconds               = 120
      queue_message_retention_seconds                = 86400
      dead_letter_retention_seconds                  = 1209600
      queue_max_receive_count                        = 3
      schedule_expression                            = ""
      processing_policy_version                      = ""
      processing_worker_id                           = ""
      processing_batch_limit                         = 0
      processing_max_attempts                        = 0
      processing_claim_lease_milliseconds            = 0
      processing_retry_delay_milliseconds            = []
      contribution_delivery_worker_id                = ""
      contribution_delivery_batch_limit              = 0
      contribution_delivery_max_attempts             = 0
      contribution_delivery_claim_lease_milliseconds = 0
      contribution_delivery_retry_delay_milliseconds = []
      trust_delivery_worker_id                       = ""
      trust_delivery_batch_limit                     = 0
      trust_delivery_max_attempts                    = 0
      trust_delivery_claim_lease_milliseconds        = 0
      trust_delivery_retry_delay_milliseconds        = []
      trust_signal_batch_size                        = 0
      provider_activation_allowed                    = false
      provider_private_egress                        = false
      provider_sources_json                          = ""
      provider_verification_registrations_json       = ""
      ugc_contribution_policy_version                = ""
      signed_policy_json                             = "{\"synthetic\":true}"
      signed_public_keys_json                        = "{\"synthetic-key\":\"public\"}"
      trust_reviewer_assignments_json                = ""
      trust_evidence_allowlist_json                  = ""
      trust_policy_version                           = ""
      trust_appeal_window_milliseconds               = 0
      trust_system_actor_id                          = ""
      route_throttling_rate_limit                    = 0
      route_throttling_burst_limit                   = 0
      lambda_error_alarm_threshold                   = 0
      lambda_throttle_alarm_threshold                = 0
      lambda_duration_alarm_threshold_milliseconds   = 45000
      application_failure_alarm_threshold            = 0
      queue_age_alarm_threshold_seconds              = 300
      dead_letter_alarm_threshold                    = 0
      release_authority                              = ""
    }
  }

  assert {
    condition = (
      length(aws_lambda_function.d2_community_scheduled) == 1 &&
      length(aws_lambda_function.d2_trust_signal) == 1 &&
      aws_lambda_function.d2_community_scheduled[0].publish &&
      aws_lambda_function.d2_trust_signal[0].publish &&
      length(aws_lambda_alias.d2_community_scheduled) == 1 &&
      length(aws_lambda_alias.d2_trust_signal) == 1 &&
      length(aws_sqs_queue.d2_trust_signal) == 1 &&
      length(aws_sqs_queue.d2_trust_signal_dead_letter) == 1 &&
      length(aws_cloudwatch_metric_alarm.d2_community_lambda_errors) == 2 &&
      length(aws_cloudwatch_metric_alarm.d2_community_lambda_throttles) == 2 &&
      length(aws_cloudwatch_metric_alarm.d2_community_lambda_duration) == 2 &&
      length(aws_cloudwatch_metric_alarm.d2_community_application_failures) == 5 &&
      alltrue([for alarm in aws_cloudwatch_metric_alarm.d2_community_application_failures : alarm.namespace == "AIJobApply/D2Community" && alarm.dimensions == null && alarm.treat_missing_data == "notBreaching" && length(alarm.alarm_actions) == 1 && length(alarm.ok_actions) == 1]) &&
      length(aws_cloudwatch_metric_alarm.d2_trust_signal_queue_age) == 1 &&
      length(aws_cloudwatch_metric_alarm.d2_trust_signal_dead_letter) == 1 &&
      length(aws_cloudwatch_event_rule.d2_community_schedule) == 0 &&
      length(aws_lambda_event_source_mapping.d2_trust_signal) == 0 &&
      length(aws_apigatewayv2_route.d2_community_protected) == 0 &&
      length(aws_apigatewayv2_route.d2_contribution_policy) == 1 &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_RUNTIME_ENABLED == "false" &&
      !contains(keys(aws_lambda_function.gateway[0].environment[0].variables), "D2_CONTRIBUTION_ROUTES_ENABLED") &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_CONTRIBUTION_POLICY_ROUTE_ENABLED == "true" &&
      aws_lambda_function.gateway[0].environment[0].variables.JOB_CONTRIBUTION_CAPABILITY_POLICY_JSON == "{\"synthetic\":true}" &&
      !contains(keys(aws_lambda_function.gateway[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTIONS_ENABLED") &&
      !contains(keys(aws_lambda_function.d2_community_scheduled[0].environment[0].variables), "D2_DEPLOYMENT_ENVIRONMENT") &&
      length(aws_nat_gateway.this) == 0
    )
    error_message = "Dark deployment must create immutable compute, exact queues, IAM, alarms, and only the public signed-policy route; triggers and mutating routes must remain structurally absent."
  }
}

run "d2_activation_requires_and_wires_every_explicit_boundary" {
  command = plan

  variables {
    d2_community_runtime = var.d2_active_runtime_fixture
  }

  assert {
    condition = (
      !var.d2_community_runtime.maintenance_mode &&
      local.d2_community_operational &&
      length(aws_cloudwatch_event_rule.d2_community_schedule) == 1 &&
      aws_cloudwatch_event_rule.d2_community_schedule[0].schedule_expression == "rate(5 minutes)" &&
      length(aws_lambda_event_source_mapping.d2_trust_signal) == 1 &&
      aws_lambda_event_source_mapping.d2_trust_signal[0].batch_size == 5 &&
      aws_lambda_event_source_mapping.d2_trust_signal[0].scaling_config[0].maximum_concurrency == 2 &&
      aws_lambda_event_source_mapping.d2_trust_signal[0].scaling_config[0].maximum_concurrency == aws_lambda_function.d2_trust_signal[0].reserved_concurrent_executions &&
      aws_lambda_function.d2_community_scheduled[0].reserved_concurrent_executions == 1 &&
      length(aws_apigatewayv2_route.d2_community_protected) == 20 &&
      length(aws_apigatewayv2_route.d2_contribution_policy) == 1 &&
      aws_apigatewayv2_route.d2_contribution_policy[0].authorization_type == "NONE" &&
      toset(aws_apigatewayv2_route.d2_community_protected["POST /v1/jobs/contributions"].authorization_scopes) == toset(["jobs:contribute"]) &&
      aws_apigatewayv2_route.d2_community_protected["GET /v1/jobs/contributions"].authorization_type == "JWT" &&
      toset(aws_apigatewayv2_route.d2_community_protected["GET /v1/jobs/contributions"].authorization_scopes) == toset(["jobs:contribute"]) &&
      toset(aws_apigatewayv2_route.d2_community_protected["POST /v1/admin/trust/cases"].authorization_scopes) == toset(["trust:review", "trust:case:open"]) &&
      toset(aws_apigatewayv2_route.d2_community_protected["GET /v1/saved-job-captures/{captureId}"].authorization_scopes) == toset(["jobs:read"]) &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_PRIVATE_CAPTURE_ROUTES_ENABLED == "true" &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_CONTRIBUTION_ROUTES_ENABLED == "true" &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_REVIEWER_ROUTES_ENABLED == "true" &&
      aws_lambda_function.gateway[0].environment[0].variables.JOB_CONTRIBUTION_CAPABILITY_POLICY_JSON == "{\"synthetic\":true}" &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_ACTIVATION_ALLOWED == "true" &&
      length(aws_nat_gateway.ingestion_provider) == 1 &&
      local.provider_private_egress &&
      length(jsondecode(aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_SOURCES_JSON)) == 1 &&
      length(jsondecode(aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_VERIFICATION_REGISTRATIONS_JSON)) == 1 &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.JOB_CONTRIBUTION_CAPABILITY_POLICY_JSON == "{\"synthetic\":true}" &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.JOB_CONTRIBUTION_CAPABILITY_PUBLIC_KEYS_JSON == "{\"synthetic-key\":\"public\"}" &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_TRUST_POLICY_VERSION == "d2-synthetic-trust.v1" &&
      aws_lambda_function.d2_trust_signal[0].environment[0].variables.D2_COMMUNITY_PROCESSING_POLICY_VERSION == "d2-synthetic-processing.v1"
    )
    error_message = "Activation must bind the exact schedule, batch, policy, Trust, and separately scoped API routes."
  }
}


run "d2_active_signal_concurrency_rejects_one" {
  command = plan

  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      signal_reserved_concurrency = 1
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_active_signal_concurrency_rejects_zero" {
  command = plan

  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      signal_reserved_concurrency = 0
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_active_signal_concurrency_rejects_fractional" {
  command = plan

  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      signal_reserved_concurrency = 2.5
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_active_signal_concurrency_rejects_over_limit" {
  command = plan

  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      signal_reserved_concurrency = 6
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_active_signal_concurrency_upper_bound_is_shared" {
  command = plan

  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      signal_reserved_concurrency = 5
    })
  }

  assert {
    condition = (
      aws_lambda_event_source_mapping.d2_trust_signal[0].scaling_config[0].maximum_concurrency == 5 &&
      aws_lambda_function.d2_trust_signal[0].reserved_concurrent_executions == 5 &&
      aws_lambda_function.d2_community_scheduled[0].reserved_concurrent_executions == 1
    )
    error_message = "The SQS mapping and Trust reservation must share the reviewed upper bound without changing scheduled concurrency."
  }
}

run "d2_development_contributions_work_without_signatures_or_policy_endpoint" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge({
      for key, value in var.d2_active_runtime_fixture : key => value
      if !contains(["signed_policy_json", "signed_public_keys_json"], key)
      }, {
      development_contributions_enabled = true
      policy_endpoint_enabled           = false
    })
  }

  assert {
    condition = (
      local.d2_development_contributions_enabled &&
      length(aws_apigatewayv2_route.d2_contribution_policy) == 0 &&
      length(aws_apigatewayv2_route.d2_community_protected) == 20 &&
      length(aws_cloudwatch_event_rule.d2_community_schedule) == 1 &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_DEPLOYMENT_ENVIRONMENT == "development" &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTIONS_ENABLED == "true" &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_DEPLOYMENT_ENVIRONMENT == "development" &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTIONS_ENABLED == "true" &&
      !contains(keys(aws_lambda_function.gateway[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON") &&
      !contains(keys(aws_lambda_function.d2_community_scheduled[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON") &&
      !contains(keys(aws_lambda_function.gateway[0].environment[0].variables), "JOB_CONTRIBUTION_CAPABILITY_POLICY_JSON") &&
      !contains(keys(aws_lambda_function.gateway[0].environment[0].variables), "JOB_CONTRIBUTION_CAPABILITY_PUBLIC_KEYS_JSON") &&
      !contains(keys(aws_lambda_function.d2_community_scheduled[0].environment[0].variables), "JOB_CONTRIBUTION_CAPABILITY_POLICY_JSON") &&
      !contains(keys(aws_lambda_function.d2_community_scheduled[0].environment[0].variables), "JOB_CONTRIBUTION_CAPABILITY_PUBLIC_KEYS_JSON")
    )
    error_message = "Explicit development mode must wire both environment markers to intake and processing without a signed-policy dependency or an obligatory policy route."
  }

  assert {
    condition = (
      aws_lambda_function.gateway[0].environment[0].variables.NODE_ENV == "production" &&
      aws_lambda_function.gateway[0].environment[0].variables.OIDC_ISSUER == var.oidc_issuer &&
      aws_lambda_function.gateway[0].environment[0].variables.OIDC_AUDIENCE == var.oidc_audience &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_REVIEWER_ASSIGNMENTS_JSON == var.d2_community_runtime.trust_reviewer_assignments_json &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_EVIDENCE_ALLOWLIST_JSON == var.d2_community_runtime.trust_evidence_allowlist_json &&
      aws_lambda_function.gateway[0].environment[0].variables.UGC_CONTRIBUTION_POLICY_VERSION == var.d2_community_runtime.ugc_contribution_policy_version &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_ACTIVATION_ALLOWED == "true" &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_SOURCES_JSON == var.d2_community_runtime.provider_sources_json &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_VERIFICATION_REGISTRATIONS_JSON == var.d2_community_runtime.provider_verification_registrations_json &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_TRUST_REVIEWER_ASSIGNMENTS_JSON == var.d2_community_runtime.trust_reviewer_assignments_json &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_TRUST_EVIDENCE_ALLOWLIST_JSON == "[]" &&
      !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTIONS_ENABLED") &&
      !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "D2_DEPLOYMENT_ENVIRONMENT") &&
      aws_lambda_function.d2_trust_signal[0].environment[0].variables.D2_COMMUNITY_PROCESSING_POLICY_VERSION == var.d2_community_runtime.processing_policy_version &&
      aws_lambda_function.d2_community_scheduled[0].reserved_concurrent_executions == 1 &&
      aws_lambda_function.d2_trust_signal[0].reserved_concurrent_executions == 2 &&
      aws_lambda_event_source_mapping.d2_trust_signal[0].scaling_config[0].maximum_concurrency == 2 &&
      alltrue([for route in aws_apigatewayv2_route.d2_community_protected : route.authorization_type == "JWT"]) &&
      toset(aws_apigatewayv2_route.d2_community_protected["POST /v1/jobs/contributions"].authorization_scopes) == toset(["jobs:contribute"]) &&
      toset(aws_apigatewayv2_route.d2_community_protected["POST /v1/admin/trust/cases/{caseId}/appeal-resolution"].authorization_scopes) == toset(["trust:review", "trust:appeal:resolve"])
    )
    error_message = "Development contribution mode must preserve JWT identity, provider verification, Trust assignments/evidence, role scopes, and bounded concurrency; the Trust signal runtime must remain unchanged."
  }
}

run "d2_development_provider_selection_greenhouse" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = true
      development_contribution_providers = ["greenhouse"]
      policy_endpoint_enabled            = false
    })
  }

  assert {
    condition = (
      !contains(keys(aws_lambda_function.gateway[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON") &&
      !contains(keys(aws_lambda_function.d2_community_scheduled[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON") &&
      !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON") &&
      var.d2_community_runtime.deploy && var.d2_community_runtime.enabled &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_CONTRIBUTION_ROUTES_ENABLED == "true" &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_SOURCES_JSON == var.d2_active_runtime_fixture.provider_sources_json &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_VERIFICATION_REGISTRATIONS_JSON == var.d2_active_runtime_fixture.provider_verification_registrations_json &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_REVIEWER_ASSIGNMENTS_JSON == var.d2_active_runtime_fixture.trust_reviewer_assignments_json &&
      aws_lambda_function.d2_community_scheduled[0].reserved_concurrent_executions == 1 &&
      aws_lambda_function.d2_trust_signal[0].reserved_concurrent_executions == 2
    )
    error_message = "The exact development provider selection must reach only Gateway and scheduled processing, without changing source registrations, Trust identity, activation flags, or concurrency; the existing Greenhouse-only shape must remain unchanged."
  }
}

run "d2_development_provider_selection_lever" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = true
      development_contribution_providers = ["lever"]
      policy_endpoint_enabled            = false
    })
  }

  assert {
    condition = (
      aws_lambda_function.gateway[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON == jsonencode(["lever"]) &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON == jsonencode(["lever"]) &&
      !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON") &&
      var.d2_community_runtime.deploy && var.d2_community_runtime.enabled &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_CONTRIBUTION_ROUTES_ENABLED == "true" &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_SOURCES_JSON == var.d2_active_runtime_fixture.provider_sources_json &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_VERIFICATION_REGISTRATIONS_JSON == var.d2_active_runtime_fixture.provider_verification_registrations_json &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_REVIEWER_ASSIGNMENTS_JSON == var.d2_active_runtime_fixture.trust_reviewer_assignments_json &&
      aws_lambda_function.d2_community_scheduled[0].reserved_concurrent_executions == 1 &&
      aws_lambda_function.d2_trust_signal[0].reserved_concurrent_executions == 2
    )
    error_message = "The exact development provider selection must reach only Gateway and scheduled processing, without changing source registrations, Trust identity, activation flags, or concurrency; the existing Greenhouse-only shape must remain unchanged."
  }
}

run "d2_development_provider_selection_ashby" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = true
      development_contribution_providers = ["ashby"]
      policy_endpoint_enabled            = false
    })
  }

  assert {
    condition = (
      aws_lambda_function.gateway[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON == jsonencode(["ashby"]) &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON == jsonencode(["ashby"]) &&
      !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON") &&
      var.d2_community_runtime.deploy && var.d2_community_runtime.enabled &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_CONTRIBUTION_ROUTES_ENABLED == "true" &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_SOURCES_JSON == var.d2_active_runtime_fixture.provider_sources_json &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_VERIFICATION_REGISTRATIONS_JSON == var.d2_active_runtime_fixture.provider_verification_registrations_json &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_REVIEWER_ASSIGNMENTS_JSON == var.d2_active_runtime_fixture.trust_reviewer_assignments_json &&
      aws_lambda_function.d2_community_scheduled[0].reserved_concurrent_executions == 1 &&
      aws_lambda_function.d2_trust_signal[0].reserved_concurrent_executions == 2
    )
    error_message = "The exact development provider selection must reach only Gateway and scheduled processing, without changing source registrations, Trust identity, activation flags, or concurrency; the existing Greenhouse-only shape must remain unchanged."
  }
}

run "d2_development_provider_selection_greenhouse_lever" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = true
      development_contribution_providers = ["greenhouse", "lever"]
      policy_endpoint_enabled            = false
    })
  }

  assert {
    condition = (
      aws_lambda_function.gateway[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON == jsonencode(["greenhouse", "lever"]) &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON == jsonencode(["greenhouse", "lever"]) &&
      !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON") &&
      var.d2_community_runtime.deploy && var.d2_community_runtime.enabled &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_CONTRIBUTION_ROUTES_ENABLED == "true" &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_SOURCES_JSON == var.d2_active_runtime_fixture.provider_sources_json &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_VERIFICATION_REGISTRATIONS_JSON == var.d2_active_runtime_fixture.provider_verification_registrations_json &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_REVIEWER_ASSIGNMENTS_JSON == var.d2_active_runtime_fixture.trust_reviewer_assignments_json &&
      aws_lambda_function.d2_community_scheduled[0].reserved_concurrent_executions == 1 &&
      aws_lambda_function.d2_trust_signal[0].reserved_concurrent_executions == 2
    )
    error_message = "The exact development provider selection must reach only Gateway and scheduled processing, without changing source registrations, Trust identity, activation flags, or concurrency; the existing Greenhouse-only shape must remain unchanged."
  }
}

run "d2_development_provider_selection_greenhouse_ashby" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = true
      development_contribution_providers = ["greenhouse", "ashby"]
      policy_endpoint_enabled            = false
    })
  }

  assert {
    condition = (
      aws_lambda_function.gateway[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON == jsonencode(["greenhouse", "ashby"]) &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON == jsonencode(["greenhouse", "ashby"]) &&
      !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON") &&
      var.d2_community_runtime.deploy && var.d2_community_runtime.enabled &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_CONTRIBUTION_ROUTES_ENABLED == "true" &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_SOURCES_JSON == var.d2_active_runtime_fixture.provider_sources_json &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_VERIFICATION_REGISTRATIONS_JSON == var.d2_active_runtime_fixture.provider_verification_registrations_json &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_REVIEWER_ASSIGNMENTS_JSON == var.d2_active_runtime_fixture.trust_reviewer_assignments_json &&
      aws_lambda_function.d2_community_scheduled[0].reserved_concurrent_executions == 1 &&
      aws_lambda_function.d2_trust_signal[0].reserved_concurrent_executions == 2
    )
    error_message = "The exact development provider selection must reach only Gateway and scheduled processing, without changing source registrations, Trust identity, activation flags, or concurrency; the existing Greenhouse-only shape must remain unchanged."
  }
}

run "d2_development_provider_selection_lever_ashby" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = true
      development_contribution_providers = ["lever", "ashby"]
      policy_endpoint_enabled            = false
    })
  }

  assert {
    condition = (
      aws_lambda_function.gateway[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON == jsonencode(["lever", "ashby"]) &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON == jsonencode(["lever", "ashby"]) &&
      !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON") &&
      var.d2_community_runtime.deploy && var.d2_community_runtime.enabled &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_CONTRIBUTION_ROUTES_ENABLED == "true" &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_SOURCES_JSON == var.d2_active_runtime_fixture.provider_sources_json &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_VERIFICATION_REGISTRATIONS_JSON == var.d2_active_runtime_fixture.provider_verification_registrations_json &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_REVIEWER_ASSIGNMENTS_JSON == var.d2_active_runtime_fixture.trust_reviewer_assignments_json &&
      aws_lambda_function.d2_community_scheduled[0].reserved_concurrent_executions == 1 &&
      aws_lambda_function.d2_trust_signal[0].reserved_concurrent_executions == 2
    )
    error_message = "The exact development provider selection must reach only Gateway and scheduled processing, without changing source registrations, Trust identity, activation flags, or concurrency; the existing Greenhouse-only shape must remain unchanged."
  }
}

run "d2_development_provider_selection_all" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = true
      development_contribution_providers = ["greenhouse", "lever", "ashby"]
      policy_endpoint_enabled            = false
    })
  }

  assert {
    condition = (
      aws_lambda_function.gateway[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON == jsonencode(["greenhouse", "lever", "ashby"]) &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON == jsonencode(["greenhouse", "lever", "ashby"]) &&
      !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON") &&
      var.d2_community_runtime.deploy && var.d2_community_runtime.enabled &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_CONTRIBUTION_ROUTES_ENABLED == "true" &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_SOURCES_JSON == var.d2_active_runtime_fixture.provider_sources_json &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_VERIFICATION_REGISTRATIONS_JSON == var.d2_active_runtime_fixture.provider_verification_registrations_json &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_REVIEWER_ASSIGNMENTS_JSON == var.d2_active_runtime_fixture.trust_reviewer_assignments_json &&
      aws_lambda_function.d2_community_scheduled[0].reserved_concurrent_executions == 1 &&
      aws_lambda_function.d2_trust_signal[0].reserved_concurrent_executions == 2
    )
    error_message = "The exact development provider selection must reach only Gateway and scheduled processing, without changing source registrations, Trust identity, activation flags, or concurrency; the existing Greenhouse-only shape must remain unchanged."
  }
}

run "d2_development_provider_selection_none" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = true
      development_contribution_providers = []
      policy_endpoint_enabled            = false
    })
  }

  assert {
    condition = (
      aws_lambda_function.gateway[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON == jsonencode([]) &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON == jsonencode([]) &&
      !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON") &&
      var.d2_community_runtime.deploy && var.d2_community_runtime.enabled &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_CONTRIBUTION_ROUTES_ENABLED == "true" &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_SOURCES_JSON == var.d2_active_runtime_fixture.provider_sources_json &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_VERIFICATION_REGISTRATIONS_JSON == var.d2_active_runtime_fixture.provider_verification_registrations_json &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_REVIEWER_ASSIGNMENTS_JSON == var.d2_active_runtime_fixture.trust_reviewer_assignments_json &&
      aws_lambda_function.d2_community_scheduled[0].reserved_concurrent_executions == 1 &&
      aws_lambda_function.d2_trust_signal[0].reserved_concurrent_executions == 2
    )
    error_message = "The exact development provider selection must reach only Gateway and scheduled processing, without changing source registrations, Trust identity, activation flags, or concurrency; the existing Greenhouse-only shape must remain unchanged."
  }
}

run "d2_development_provider_selection_rejects_duplicate" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = true
      development_contribution_providers = ["lever", "lever"]
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_development_provider_selection_rejects_too_many" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = true
      development_contribution_providers = ["greenhouse", "lever", "ashby", "greenhouse"]
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_development_provider_selection_rejects_unknown" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = true
      development_contribution_providers = ["icims"]
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_development_workday_selection_and_self_check_reach_only_their_runtimes" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled          = true
      development_contribution_providers         = ["greenhouse", "lever", "ashby", "workday", "other"]
      development_contribution_domains           = ["jobs.lever.co", "*.myworkdayjobs.com", "any-website"]
      development_contributor_self_check_enabled = true
      policy_endpoint_enabled                    = false
    })
  }

  assert {
    condition = (
      aws_lambda_function.gateway[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON == jsonencode(["greenhouse", "lever", "ashby", "workday", "other"]) &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_DOMAINS_JSON == jsonencode(["jobs.lever.co", "*.myworkdayjobs.com", "any-website"]) &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_CONTRIBUTOR_SELF_CHECK_ENABLED == "true" &&
      !contains(keys(aws_lambda_function.d2_community_scheduled[0].environment[0].variables), "D2_TRUST_CONTRIBUTOR_SELF_CHECK_ENABLED") &&
      !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "D2_TRUST_CONTRIBUTOR_SELF_CHECK_ENABLED")
    )
    error_message = "Workday selection and the development self-check must reach only the Gateway and scheduled processor that use them."
  }
}

run "d2_contributor_self_check_is_off_by_default" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = true
      policy_endpoint_enabled           = false
    })
  }

  assert {
    condition     = !contains(keys(aws_lambda_function.gateway[0].environment[0].variables), "D2_TRUST_CONTRIBUTOR_SELF_CHECK_ENABLED")
    error_message = "The contributor self-check must stay off unless explicitly enabled."
  }
}

run "d2_contributor_self_check_requires_development_contribution_mode" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributor_self_check_enabled = true
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_contributor_self_check_is_rejected_in_staging" {
  command = plan

  variables {
    environment = "staging"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributor_self_check_enabled = true
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_development_provider_selection_rejects_case_changed" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = true
      development_contribution_providers = ["Lever"]
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_development_provider_selection_rejects_whitespace" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = true
      development_contribution_providers = ["ashby "]
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_development_provider_selection_rejects_null_element" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = true
      development_contribution_providers = [null]
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_development_provider_selection_rejects_flag_off" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = false
      development_contribution_providers = ["lever"]
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_development_provider_selection_rejects_deny_all_flag_off" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = false
      development_contribution_providers = []
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_development_provider_selection_rejects_staging" {
  command = plan

  variables {
    environment = "staging"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = false
      development_contribution_providers = ["lever"]
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_development_provider_selection_rejects_production" {
  command = plan

  variables {
    environment = "production"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = false
      development_contribution_providers = ["ashby"]
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_development_provider_selection_rejects_deny_all_staging" {
  command = plan

  variables {
    environment = "staging"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = false
      development_contribution_providers = []
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_development_provider_selection_rejects_deny_all_production" {
  command = plan

  variables {
    environment = "production"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = false
      development_contribution_providers = []
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_development_provider_selection_does_not_enable_dark_runtime" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      deploy                             = true
      enabled                            = false
      policy_endpoint_enabled            = false
      provider_private_egress            = false
      development_contributions_enabled  = true
      development_contribution_providers = ["greenhouse", "lever", "ashby"]
    })
  }

  assert {
    condition = (
      !local.d2_community_enabled &&
      !local.d2_development_contributions_enabled &&
      !contains(keys(aws_lambda_function.gateway[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON") &&
      !contains(keys(aws_lambda_function.d2_community_scheduled[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON") &&
      length(aws_apigatewayv2_route.d2_community_protected) == 0 &&
      length(aws_cloudwatch_event_rule.d2_community_schedule) == 0 &&
      length(aws_lambda_event_source_mapping.d2_trust_signal) == 0 &&
      length(aws_nat_gateway.ingestion_provider) == 0
    )
    error_message = "A development provider selection must not activate a dark runtime, enable routes/triggers/egress, or leak selection into inactive runtime environments."
  }
}

run "d2_development_domain_null_preserves_existing_environment_shape" {
  command = plan
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = true
      development_contribution_domains  = null
      policy_endpoint_enabled           = false
    })
  }
  assert {
    condition = (
      var.d2_community_runtime.development_contribution_domains == null &&
      !contains(keys(aws_lambda_function.gateway[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_DOMAINS_JSON") &&
      !contains(keys(aws_lambda_function.d2_community_scheduled[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_DOMAINS_JSON") &&
      !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_DOMAINS_JSON")
    )
    error_message = "Null domain restriction must preserve the existing environment shape."
  }
}

run "d2_development_domain_selection_global_lever_and_hosted_ashby" {
  command = plan
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = true
      development_contribution_providers = ["greenhouse", "lever", "ashby"]
      development_contribution_domains   = ["boards.greenhouse.io", "job-boards.greenhouse.io", "jobs.lever.co", "jobs.ashbyhq.com"]
      policy_endpoint_enabled            = false
    })
  }
  assert {
    condition = (
      aws_lambda_function.gateway[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_DOMAINS_JSON == jsonencode(["boards.greenhouse.io", "job-boards.greenhouse.io", "jobs.lever.co", "jobs.ashbyhq.com"]) &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_DOMAINS_JSON == jsonencode(["boards.greenhouse.io", "job-boards.greenhouse.io", "jobs.lever.co", "jobs.ashbyhq.com"]) &&
      !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_DOMAINS_JSON") &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON == jsonencode(["greenhouse", "lever", "ashby"]) &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_SOURCES_JSON == var.d2_active_runtime_fixture.provider_sources_json &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_VERIFICATION_REGISTRATIONS_JSON == var.d2_active_runtime_fixture.provider_verification_registrations_json &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_REVIEWER_ASSIGNMENTS_JSON == var.d2_active_runtime_fixture.trust_reviewer_assignments_json &&
      aws_lambda_function.d2_community_scheduled[0].reserved_concurrent_executions == 1 &&
      aws_lambda_function.d2_trust_signal[0].reserved_concurrent_executions == 2
    )
    error_message = "Only the exact domain subset may reach Gateway and scheduled processing; provider, Trust and execution controls must stay independent."
  }
}

run "d2_development_domain_selection_all_five" {
  command = plan
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = true
      development_contribution_providers = ["greenhouse", "lever", "ashby"]
      development_contribution_domains   = ["boards.greenhouse.io", "job-boards.greenhouse.io", "jobs.lever.co", "jobs.eu.lever.co", "jobs.ashbyhq.com"]
      policy_endpoint_enabled            = false
    })
  }
  assert {
    condition = (
      aws_lambda_function.gateway[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_DOMAINS_JSON == jsonencode(["boards.greenhouse.io", "job-boards.greenhouse.io", "jobs.lever.co", "jobs.eu.lever.co", "jobs.ashbyhq.com"]) &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_DOMAINS_JSON == jsonencode(["boards.greenhouse.io", "job-boards.greenhouse.io", "jobs.lever.co", "jobs.eu.lever.co", "jobs.ashbyhq.com"]) &&
      !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_DOMAINS_JSON") &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON == jsonencode(["greenhouse", "lever", "ashby"]) &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_SOURCES_JSON == var.d2_active_runtime_fixture.provider_sources_json &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_VERIFICATION_REGISTRATIONS_JSON == var.d2_active_runtime_fixture.provider_verification_registrations_json &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_REVIEWER_ASSIGNMENTS_JSON == var.d2_active_runtime_fixture.trust_reviewer_assignments_json &&
      aws_lambda_function.d2_community_scheduled[0].reserved_concurrent_executions == 1 &&
      aws_lambda_function.d2_trust_signal[0].reserved_concurrent_executions == 2
    )
    error_message = "Only the exact domain subset may reach Gateway and scheduled processing; provider, Trust and execution controls must stay independent."
  }
}

run "d2_development_domain_selection_deny_all" {
  command = plan
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled  = true
      development_contribution_providers = ["greenhouse", "lever", "ashby"]
      development_contribution_domains   = []
      policy_endpoint_enabled            = false
    })
  }
  assert {
    condition = (
      aws_lambda_function.gateway[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_DOMAINS_JSON == jsonencode([]) &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_DOMAINS_JSON == jsonencode([]) &&
      !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_DOMAINS_JSON") &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON == jsonencode(["greenhouse", "lever", "ashby"]) &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_SOURCES_JSON == var.d2_active_runtime_fixture.provider_sources_json &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_VERIFICATION_REGISTRATIONS_JSON == var.d2_active_runtime_fixture.provider_verification_registrations_json &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_REVIEWER_ASSIGNMENTS_JSON == var.d2_active_runtime_fixture.trust_reviewer_assignments_json &&
      aws_lambda_function.d2_community_scheduled[0].reserved_concurrent_executions == 1 &&
      aws_lambda_function.d2_trust_signal[0].reserved_concurrent_executions == 2
    )
    error_message = "Only the exact domain subset may reach Gateway and scheduled processing; provider, Trust and execution controls must stay independent."
  }
}

run "d2_development_domain_selection_rejects_duplicate" {
  command = plan
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = true
      development_contribution_domains  = ["jobs.lever.co", "jobs.lever.co"]
    })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_development_domain_selection_rejects_too_many" {
  command = plan
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = true
      development_contribution_domains  = ["boards.greenhouse.io", "job-boards.greenhouse.io", "jobs.lever.co", "jobs.eu.lever.co", "jobs.ashbyhq.com", "jobs.lever.co"]
    })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_development_domain_selection_rejects_unknown" {
  command = plan
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = true
      development_contribution_domains  = ["jobs.example.test"]
    })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_development_domain_selection_rejects_case_changed" {
  command = plan
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = true
      development_contribution_domains  = ["JOBS.lever.co"]
    })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_development_domain_selection_rejects_whitespace" {
  command = plan
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = true
      development_contribution_domains  = ["jobs.lever.co "]
    })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_development_domain_selection_rejects_wildcard" {
  command = plan
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = true
      development_contribution_domains  = ["*.lever.co"]
    })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_development_domain_selection_rejects_url" {
  command = plan
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = true
      development_contribution_domains  = ["https://jobs.lever.co"]
    })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_development_domain_selection_rejects_port" {
  command = plan
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = true
      development_contribution_domains  = ["jobs.lever.co:443"]
    })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_development_domain_selection_rejects_trailing_dot" {
  command = plan
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = true
      development_contribution_domains  = ["jobs.lever.co."]
    })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_development_domain_selection_rejects_null_element" {
  command = plan
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = true
      development_contribution_domains  = [null]
    })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_development_domain_selection_rejects_flag_off" {
  command = plan
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = false
      development_contribution_domains  = ["jobs.lever.co"]
    })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_development_domain_selection_rejects_deny_all_flag_off" {
  command = plan
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = false
      development_contribution_domains  = []
    })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_development_domain_selection_rejects_staging" {
  command = plan
  variables {
    environment = "staging"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = false
      development_contribution_domains  = ["jobs.lever.co"]
    })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_development_domain_selection_rejects_deny_all_staging" {
  command = plan
  variables {
    environment = "staging"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = false
      development_contribution_domains  = []
    })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_development_domain_selection_rejects_production" {
  command = plan
  variables {
    environment = "production"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = false
      development_contribution_domains  = ["jobs.lever.co"]
    })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_development_domain_selection_rejects_deny_all_production" {
  command = plan
  variables {
    environment = "production"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = false
      development_contribution_domains  = []
    })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_development_domain_selection_does_not_activate_dark_runtime" {
  command = plan
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      enabled                           = false
      policy_endpoint_enabled           = false
      provider_private_egress           = false
      development_contributions_enabled = true
      development_contribution_domains  = ["jobs.lever.co"]
    })
  }
  assert {
    condition = (
      !local.d2_community_enabled &&
      !contains(keys(aws_lambda_function.gateway[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_DOMAINS_JSON") &&
      !contains(keys(aws_lambda_function.d2_community_scheduled[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_DOMAINS_JSON") &&
      length(aws_apigatewayv2_route.d2_community_protected) == 0 &&
      length(aws_cloudwatch_event_rule.d2_community_schedule) == 0 &&
      length(aws_lambda_event_source_mapping.d2_trust_signal) == 0 &&
      length(aws_nat_gateway.ingestion_provider) == 0
    )
    error_message = "A domain restriction alone must not activate any runtime, routes, triggers or egress."
  }
}

run "d2_development_domain_configuration_budget_boundary_without_restriction" {
  command = plan
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = true
      development_contribution_domains  = null
      policy_endpoint_enabled           = false
      signed_policy_json                = ""
      signed_public_keys_json           = ""
      trust_evidence_allowlist_json = format("[]%s", substr(join("", [for index in range(1024) : "  "]), 0, 2250 - 2 - length(join("", [
        var.d2_active_runtime_fixture.trust_reviewer_assignments_json,
        var.d2_active_runtime_fixture.provider_sources_json,
        var.d2_active_runtime_fixture.provider_verification_registrations_json
      ]))))
    })
  }
  assert {
    condition = (
      !contains(keys(aws_lambda_function.gateway[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_DOMAINS_JSON") &&
      length(base64encode(join("", [
        var.d2_community_runtime.trust_reviewer_assignments_json,
        var.d2_community_runtime.trust_evidence_allowlist_json,
        var.d2_community_runtime.provider_sources_json,
        var.d2_community_runtime.provider_verification_registrations_json
      ]))) == 3000
    )
    error_message = "The development-only 3000-character encoded configuration boundary must pass without an omitted restriction's bytes."
  }
}

run "d2_development_domain_configuration_budget_includes_restriction" {
  command = plan
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = true
      development_contribution_domains  = ["jobs.lever.co"]
      policy_endpoint_enabled           = false
      signed_policy_json                = ""
      signed_public_keys_json           = ""
      trust_evidence_allowlist_json = format("[]%s", substr(join("", [for index in range(1024) : "  "]), 0, 2250 - 2 - length(join("", [
        var.d2_active_runtime_fixture.trust_reviewer_assignments_json,
        var.d2_active_runtime_fixture.provider_sources_json,
        var.d2_active_runtime_fixture.provider_verification_registrations_json
      ]))))
    })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_development_configuration_rejects_3004_encoded_characters" {
  command = plan
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = true
      development_contribution_domains  = null
      policy_endpoint_enabled           = false
      signed_policy_json                = ""
      signed_public_keys_json           = ""
      # 2251 UTF-8 bytes encode to exactly 3004 Base64 characters.
      trust_evidence_allowlist_json = format("[]%s", substr(join("", [for index in range(1024) : "  "]), 0, 2251 - 2 - length(join("", [
        var.d2_active_runtime_fixture.trust_reviewer_assignments_json,
        var.d2_active_runtime_fixture.provider_sources_json,
        var.d2_active_runtime_fixture.provider_verification_registrations_json
      ]))))
    })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_development_contributions_ignore_legacy_signatures" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = true
      signed_policy_json                = "expired legacy signature data"
      signed_public_keys_json           = "removed legacy signing keys"
    })
  }

  assert {
    condition = (
      length(aws_apigatewayv2_route.d2_contribution_policy) == 1 &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_CONTRIBUTION_POLICY_ROUTE_ENABLED == "true" &&
      !contains(keys(aws_lambda_function.gateway[0].environment[0].variables), "JOB_CONTRIBUTION_CAPABILITY_POLICY_JSON") &&
      !contains(keys(aws_lambda_function.gateway[0].environment[0].variables), "JOB_CONTRIBUTION_CAPABILITY_PUBLIC_KEYS_JSON") &&
      !contains(keys(aws_lambda_function.d2_community_scheduled[0].environment[0].variables), "JOB_CONTRIBUTION_CAPABILITY_POLICY_JSON") &&
      !contains(keys(aws_lambda_function.d2_community_scheduled[0].environment[0].variables), "JOB_CONTRIBUTION_CAPABILITY_PUBLIC_KEYS_JSON")
    )
    error_message = "Retaining the legacy policy route must not reintroduce signed-policy data into enabled development intake or scheduled processing."
  }
}

run "d2_development_flag_alone_cannot_activate_runtime" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      deploy                            = false
      enabled                           = false
      policy_endpoint_enabled           = false
      provider_private_egress           = false
      development_contributions_enabled = true
    })
  }

  assert {
    condition = (
      !local.d2_development_contributions_enabled &&
      !contains(keys(aws_lambda_function.gateway[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTIONS_ENABLED") &&
      length(aws_lambda_function.d2_community_scheduled) == 0 &&
      length(aws_apigatewayv2_route.d2_community_protected) == 0 &&
      length(aws_cloudwatch_event_rule.d2_community_schedule) == 0 &&
      length(aws_lambda_event_source_mapping.d2_trust_signal) == 0 &&
      length(aws_nat_gateway.ingestion_provider) == 0
    )
    error_message = "The development mode flag must never implicitly activate deployment, routes, schedules, queues, or egress."
  }
}

run "d2_development_mode_is_rejected_in_staging" {
  command = plan

  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = true
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_development_mode_is_rejected_in_production" {
  command = plan

  variables {
    environment = "production"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = true
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_development_defaults_still_require_signed_policy" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      signed_policy_json      = ""
      signed_public_keys_json = ""
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_development_mode_preserves_configuration_size_limit" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = true
      signed_policy_json                = ""
      signed_public_keys_json           = ""
      trust_evidence_allowlist_json     = jsonencode([join("", [for i in range(1000) : "aaa"])])
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_development_mode_still_requires_provider_verification" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled        = true
      provider_verification_registrations_json = "[]"
    })
  }

  expect_failures = [var.d2_community_runtime]
}

run "d2_maintenance_pauses_execution_without_changing_the_activated_boundary" {
  command = plan

  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, { maintenance_mode = true })
  }

  assert {
    condition = (
      local.d2_community_enabled && !local.d2_community_operational &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_RUNTIME_ENABLED == "false" &&
      aws_lambda_function.d2_trust_signal[0].environment[0].variables.D2_COMMUNITY_RUNTIME_ENABLED == "false" &&
      aws_lambda_function.d2_community_scheduled[0].reserved_concurrent_executions == 0 &&
      aws_lambda_function.d2_trust_signal[0].reserved_concurrent_executions == 0 &&
      aws_cloudwatch_event_rule.d2_community_schedule[0].state == "DISABLED" &&
      !aws_lambda_event_source_mapping.d2_trust_signal[0].enabled &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_CONTRIBUTION_ROUTES_ENABLED == "false" &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_REVIEWER_ROUTES_ENABLED == "false" &&
      var.d2_community_runtime.scheduled_reserved_concurrency == 1 &&
      var.d2_community_runtime.signal_reserved_concurrency == 2 &&
      aws_lambda_event_source_mapping.d2_trust_signal[0].scaling_config[0].maximum_concurrency == 2
    )
    error_message = "Maintenance must pause both existing handlers, reservations, triggers and mutation/review gates while retaining valid configured concurrency."
  }

  assert {
    condition = (
      length(aws_lambda_function.d2_community_scheduled) == 1 &&
      length(aws_lambda_function.d2_trust_signal) == 1 &&
      length(aws_lambda_alias.d2_community_scheduled) == 1 &&
      length(aws_lambda_alias.d2_trust_signal) == 1 &&
      length(aws_iam_role.d2_community_scheduled) == 1 &&
      length(aws_iam_role.d2_trust_signal) == 1 &&
      length(aws_iam_role_policy.d2_community_scheduled) == 1 &&
      length(aws_iam_role_policy.d2_trust_signal) == 1 &&
      length(aws_sqs_queue.d2_trust_signal) == 1 &&
      length(aws_sqs_queue.d2_trust_signal_dead_letter) == 1 &&
      length(aws_cloudwatch_event_rule.d2_community_schedule) == 1 &&
      length(aws_cloudwatch_event_target.d2_community_schedule) == 1 &&
      length(aws_lambda_permission.d2_community_schedule) == 1 &&
      length(aws_lambda_event_source_mapping.d2_trust_signal) == 1 &&
      length(aws_apigatewayv2_route.d2_community_protected) == 20 &&
      length(aws_apigatewayv2_route.d2_contribution_policy) == 1 &&
      length(aws_nat_gateway.ingestion_provider) == 1 &&
      local.provider_private_egress &&
      length(aws_subnet.ingestion_provider) == 2 &&
      length(aws_cloudwatch_metric_alarm.d2_community_lambda_errors) == 2 &&
      length(aws_cloudwatch_metric_alarm.d2_community_lambda_throttles) == 2 &&
      length(aws_cloudwatch_metric_alarm.d2_community_lambda_duration) == 2 &&
      length(aws_cloudwatch_metric_alarm.d2_community_application_failures) == 5 &&
      length(aws_cloudwatch_metric_alarm.d2_trust_signal_queue_age) == 1 &&
      length(aws_cloudwatch_metric_alarm.d2_trust_signal_dead_letter) == 1 &&
      aws_lambda_function.d2_community_scheduled[0].s3_key == var.d2_community_runtime.artifact_s3_key &&
      aws_lambda_function.d2_community_scheduled[0].s3_object_version == var.d2_community_runtime.artifact_s3_object_version &&
      aws_lambda_function.d2_trust_signal[0].s3_key == var.d2_community_runtime.artifact_s3_key &&
      aws_lambda_function.d2_trust_signal[0].s3_object_version == var.d2_community_runtime.artifact_s3_object_version &&
      aws_sqs_queue.d2_trust_signal[0].message_retention_seconds == var.d2_community_runtime.queue_message_retention_seconds &&
      aws_sqs_queue.d2_trust_signal_dead_letter[0].message_retention_seconds == var.d2_community_runtime.dead_letter_retention_seconds &&
      aws_cloudwatch_event_rule.d2_community_schedule[0].schedule_expression == var.d2_community_runtime.schedule_expression
    )
    error_message = "Maintenance must retain all routes, queues, immutable artifact inputs, aliases, IAM, alarms, provider networking, and configured scheduling/retention."
  }

  assert {
    condition = (
      aws_lambda_function.gateway[0].environment[0].variables.D2_PRIVATE_CAPTURE_ROUTES_ENABLED == "true" &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_CONTRIBUTION_POLICY_ROUTE_ENABLED == "true" &&
      aws_lambda_function.gateway[0].environment[0].variables.OIDC_ISSUER == var.oidc_issuer &&
      aws_lambda_function.gateway[0].environment[0].variables.OIDC_AUDIENCE == var.oidc_audience &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_REVIEWER_ASSIGNMENTS_JSON == var.d2_community_runtime.trust_reviewer_assignments_json &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_EVIDENCE_ALLOWLIST_JSON == var.d2_community_runtime.trust_evidence_allowlist_json &&
      aws_lambda_function.gateway[0].environment[0].variables.JOB_CONTRIBUTION_CAPABILITY_POLICY_JSON == var.d2_community_runtime.signed_policy_json &&
      aws_lambda_function.gateway[0].environment[0].variables.UGC_CONTRIBUTION_POLICY_VERSION == var.d2_community_runtime.ugc_contribution_policy_version &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_ACTIVATION_ALLOWED == "true" &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_SOURCES_JSON == var.d2_community_runtime.provider_sources_json &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_PROVIDER_VERIFICATION_REGISTRATIONS_JSON == var.d2_community_runtime.provider_verification_registrations_json &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_TRUST_REVIEWER_ASSIGNMENTS_JSON == var.d2_community_runtime.trust_reviewer_assignments_json &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_TRUST_POLICY_VERSION == var.d2_community_runtime.trust_policy_version &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.JOB_CONTRIBUTION_CAPABILITY_POLICY_JSON == var.d2_community_runtime.signed_policy_json &&
      aws_lambda_function.d2_trust_signal[0].environment[0].variables.D2_COMMUNITY_PROCESSING_POLICY_VERSION == var.d2_community_runtime.processing_policy_version &&
      alltrue([for route in aws_apigatewayv2_route.d2_community_protected : route.authorization_type == "JWT"]) &&
      toset(aws_apigatewayv2_route.d2_community_protected["POST /v1/jobs/contributions"].authorization_scopes) == toset(["jobs:contribute"]) &&
      toset(aws_apigatewayv2_route.d2_community_protected["POST /v1/admin/trust/cases/{caseId}/appeal-resolution"].authorization_scopes) == toset(["trust:review", "trust:appeal:resolve"]) &&
      toset(aws_apigatewayv2_route.d2_community_protected["GET /v1/saved-job-captures/{captureId}"].authorization_scopes) == toset(["jobs:read"])
    )
    error_message = "Maintenance must retain private captures, read-only policy, provider/Trust configuration, identity and exact authorization scopes without adding authority."
  }
}

run "d2_development_maintenance_retains_unsigned_mode_and_provider_selection" {
  command = plan

  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      maintenance_mode                   = true
      development_contributions_enabled  = true
      development_contribution_providers = ["greenhouse", "lever", "ashby"]
      development_contribution_domains   = ["boards.greenhouse.io", "job-boards.greenhouse.io", "jobs.lever.co", "jobs.ashbyhq.com"]
      policy_endpoint_enabled            = false
      signed_policy_json                 = ""
      signed_public_keys_json            = ""
    })
  }

  assert {
    condition = (
      local.d2_development_contributions_enabled && !local.d2_community_operational &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_DOMAINS_JSON == jsonencode(var.d2_community_runtime.development_contribution_domains) &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_DOMAINS_JSON == jsonencode(var.d2_community_runtime.development_contribution_domains) &&
      !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "D2_DEVELOPMENT_CONTRIBUTION_DOMAINS_JSON") &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_CONTRIBUTION_ROUTES_ENABLED == "false" &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_REVIEWER_ROUTES_ENABLED == "false" &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_PRIVATE_CAPTURE_ROUTES_ENABLED == "true" &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTIONS_ENABLED == "true" &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTIONS_ENABLED == "true" &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON == jsonencode(["greenhouse", "lever", "ashby"]) &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON == jsonencode(["greenhouse", "lever", "ashby"]) &&
      !contains(keys(aws_lambda_function.gateway[0].environment[0].variables), "JOB_CONTRIBUTION_CAPABILITY_POLICY_JSON") &&
      !contains(keys(aws_lambda_function.d2_community_scheduled[0].environment[0].variables), "JOB_CONTRIBUTION_CAPABILITY_POLICY_JSON") &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_RUNTIME_ENABLED == "false" &&
      aws_lambda_function.d2_trust_signal[0].environment[0].variables.D2_COMMUNITY_RUNTIME_ENABLED == "false" &&
      aws_lambda_function.d2_community_scheduled[0].reserved_concurrent_executions == 0 &&
      aws_lambda_function.d2_trust_signal[0].reserved_concurrent_executions == 0 &&
      aws_cloudwatch_event_rule.d2_community_schedule[0].state == "DISABLED" &&
      !aws_lambda_event_source_mapping.d2_trust_signal[0].enabled &&
      length(aws_apigatewayv2_route.d2_community_protected) == 20 &&
      length(aws_apigatewayv2_route.d2_contribution_policy) == 0 &&
      length(aws_nat_gateway.ingestion_provider) == 1
    )
    error_message = "Development maintenance must pause execution without removing persistent development mode, selected providers, routes, or networking."
  }
}

run "d2_maintenance_false_restores_reviewed_execution_limits" {
  command = plan

  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      maintenance_mode               = false
      scheduled_reserved_concurrency = 3
      signal_reserved_concurrency    = 5
    })
  }

  assert {
    condition = (
      local.d2_community_operational &&
      aws_lambda_function.d2_community_scheduled[0].reserved_concurrent_executions == 3 &&
      aws_lambda_function.d2_trust_signal[0].reserved_concurrent_executions == 5 &&
      aws_lambda_event_source_mapping.d2_trust_signal[0].scaling_config[0].maximum_concurrency == 5 &&
      aws_cloudwatch_event_rule.d2_community_schedule[0].state == "ENABLED" &&
      aws_lambda_event_source_mapping.d2_trust_signal[0].enabled &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_RUNTIME_ENABLED == "true" &&
      aws_lambda_function.d2_trust_signal[0].environment[0].variables.D2_COMMUNITY_RUNTIME_ENABLED == "true" &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_CONTRIBUTION_ROUTES_ENABLED == "true" &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_REVIEWER_ROUTES_ENABLED == "true" &&
      length(aws_apigatewayv2_route.d2_community_protected) == 20
    )
    error_message = "Leaving maintenance must restore exact configured bounds and existing triggers/routes, not hardcoded concurrency defaults."
  }
}

run "d2_maintenance_alone_does_not_activate_or_deploy" {
  command = plan

  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      deploy                      = false
      enabled                     = false
      maintenance_mode            = true
      policy_endpoint_enabled     = false
      provider_activation_allowed = false
      provider_private_egress     = false
    })
  }

  assert {
    condition = (
      !local.d2_community_deployed && !local.d2_community_enabled && !local.d2_community_operational &&
      length(aws_lambda_function.d2_community_scheduled) == 0 &&
      length(aws_lambda_function.d2_trust_signal) == 0 &&
      length(aws_sqs_queue.d2_trust_signal) == 0 &&
      length(aws_cloudwatch_event_rule.d2_community_schedule) == 0 &&
      length(aws_lambda_event_source_mapping.d2_trust_signal) == 0 &&
      length(aws_apigatewayv2_route.d2_community_protected) == 0 &&
      length(aws_nat_gateway.ingestion_provider) == 0 &&
      !contains(keys(aws_lambda_function.gateway[0].environment[0].variables), "D2_CONTRIBUTION_ROUTES_ENABLED")
    )
    error_message = "A maintenance preference alone cannot deploy, activate, or authorize any D2 capability."
  }
}

run "d2_maintenance_keeps_live_d1_routes_and_workflow_triggers_available" {
  command = plan

  variables {
    serverless_runtime_enabled                            = true
    deploy_serverless_outbox                              = true
    workflow_ingress_artifact_s3_key                      = "lambda/workflow-ingress.zip"
    workflow_ingress_artifact_s3_object_version           = "ingress-version"
    workflow_ingress_artifact_sha256                      = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    workflow_ingress_artifact_base64sha256                = "YmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmI="
    workflow_ingress_lambda_extension_layer_arn           = "arn:aws:lambda:us-east-2:590474943231:layer:AWS-Parameters-and-Secrets-Lambda-Extension:114"
    deploy_profile_readiness_durable                      = true
    profile_readiness_durable_artifact_s3_key             = "lambda/profile/durable.zip"
    profile_readiness_durable_artifact_s3_object_version  = "durable-version"
    profile_readiness_durable_artifact_sha256             = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
    profile_readiness_durable_artifact_base64sha256       = "Y2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2M="
    profile_readiness_activity_artifact_s3_key            = "lambda/profile/activity.zip"
    profile_readiness_activity_artifact_s3_object_version = "activity-version"
    profile_readiness_activity_artifact_sha256            = "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"
    profile_readiness_activity_artifact_base64sha256      = "ZGRkZGRkZGRkZGRkZGRkZGRkZGRkZGRkZGRkZGRkZGQ="
    profile_readiness_lambda_extension_layer_arn          = "arn:aws:lambda:us-east-2:590474943231:layer:AWS-Parameters-and-Secrets-Lambda-Extension:114"
    d2_community_runtime                                  = merge(var.d2_active_runtime_fixture, { maintenance_mode = true })
  }

  assert {
    condition = (
      var.serverless_runtime_enabled &&
      length(aws_apigatewayv2_route.gateway) == 1 &&
      length(aws_apigatewayv2_route.gateway_lambda_public) == 2 &&
      aws_lambda_event_source_mapping.outbox_starter[0].enabled &&
      aws_cloudwatch_event_rule.outbox_reconciler[0].state == "ENABLED" &&
      aws_cloudwatch_event_rule.profile_readiness_terminal[0].state == "ENABLED" &&
      aws_lambda_function.gateway[0].reserved_concurrent_executions == var.gateway_lambda_reserved_concurrency &&
      aws_lambda_function.gateway[0].environment[0].variables.OUTBOX_DISPATCH_TARGET == "lambda_durable" &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_PRIVATE_CAPTURE_ROUTES_ENABLED == "true" &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_CONTRIBUTION_ROUTES_ENABLED == "false" &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_REVIEWER_ROUTES_ENABLED == "false" &&
      aws_lambda_function.d2_community_scheduled[0].reserved_concurrent_executions == 0 &&
      aws_lambda_function.d2_trust_signal[0].reserved_concurrent_executions == 0
    )
    error_message = "D2 maintenance must not disable the D1 gateway, public health routes, outbox, profile workflows, or private captures."
  }
}

run "outbox_pause_keeps_d2_routes_and_community_workers_available" {
  command = plan

  variables {
    serverless_runtime_enabled                            = true
    outbox_starts_paused                                  = true
    deploy_serverless_outbox                              = true
    workflow_ingress_artifact_s3_key                      = "lambda/workflow-ingress.zip"
    workflow_ingress_artifact_s3_object_version           = "ingress-version"
    workflow_ingress_artifact_sha256                      = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    workflow_ingress_artifact_base64sha256                = "YmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmI="
    workflow_ingress_lambda_extension_layer_arn           = "arn:aws:lambda:us-east-2:590474943231:layer:AWS-Parameters-and-Secrets-Lambda-Extension:114"
    deploy_profile_readiness_durable                      = true
    profile_readiness_durable_artifact_s3_key             = "lambda/profile/durable.zip"
    profile_readiness_durable_artifact_s3_object_version  = "durable-version"
    profile_readiness_durable_artifact_sha256             = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
    profile_readiness_durable_artifact_base64sha256       = "Y2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2M="
    profile_readiness_activity_artifact_s3_key            = "lambda/profile/activity.zip"
    profile_readiness_activity_artifact_s3_object_version = "activity-version"
    profile_readiness_activity_artifact_sha256            = "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"
    profile_readiness_activity_artifact_base64sha256      = "ZGRkZGRkZGRkZGRkZGRkZGRkZGRkZGRkZGRkZGRkZGQ="
    profile_readiness_lambda_extension_layer_arn          = "arn:aws:lambda:us-east-2:590474943231:layer:AWS-Parameters-and-Secrets-Lambda-Extension:114"
    d2_community_runtime                                  = var.d2_active_runtime_fixture
  }

  assert {
    condition = (
      !aws_lambda_event_source_mapping.outbox_starter[0].enabled &&
      local.d2_community_operational &&
      length(aws_apigatewayv2_route.gateway) == 1 &&
      length(aws_apigatewayv2_route.d2_community_protected) > 0 &&
      length(aws_apigatewayv2_route.d2_contribution_policy) == 1 &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_PRIVATE_CAPTURE_ROUTES_ENABLED == "true" &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_CONTRIBUTION_ROUTES_ENABLED == "true" &&
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_REVIEWER_ROUTES_ENABLED == "true" &&
      aws_lambda_function.d2_community_scheduled[0].reserved_concurrent_executions == 1 &&
      aws_lambda_function.d2_trust_signal[0].reserved_concurrent_executions == 2 &&
      aws_cloudwatch_event_rule.d2_community_schedule[0].state == "ENABLED" &&
      aws_lambda_event_source_mapping.d2_trust_signal[0].enabled
    )
    error_message = "A profile-workflow starter pause must not put D2 into maintenance or disable its independent routes and workers."
  }
}

run "d2_maintenance_still_rejects_invalid_configured_signal_concurrency" {
  command = plan
  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, { maintenance_mode = true, signal_reserved_concurrency = 1 })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_maintenance_still_rejects_invalid_configured_scheduled_concurrency" {
  command = plan
  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, { maintenance_mode = true, scheduled_reserved_concurrency = 0 })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_maintenance_still_requires_provider_registrations" {
  command = plan
  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, { maintenance_mode = true, provider_verification_registrations_json = "[]" })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_maintenance_still_requires_reviewer_assignments" {
  command = plan
  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, { maintenance_mode = true, trust_reviewer_assignments_json = "[]" })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_signed_configuration_accepts_2400_encoded_bytes" {
  command = plan
  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      trust_evidence_allowlist_json = format("[]%s", substr(join("", [for index in range(1024) : "  "]), 0, 1800 - 2 - length(join("", [
        var.d2_active_runtime_fixture.signed_policy_json,
        var.d2_active_runtime_fixture.signed_public_keys_json,
        var.d2_active_runtime_fixture.trust_reviewer_assignments_json,
        var.d2_active_runtime_fixture.provider_sources_json,
        var.d2_active_runtime_fixture.provider_verification_registrations_json
      ]))))
    })
  }
  assert {
    condition     = contains(keys(aws_lambda_function.d2_community_scheduled[0].environment[0].variables), "JOB_CONTRIBUTION_CAPABILITY_POLICY_JSON")
    error_message = "Signed configuration must still accept its existing 2400-byte encoded boundary."
  }
}

run "d2_signed_configuration_rejects_2404_encoded_bytes" {
  command = plan
  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      trust_evidence_allowlist_json = format("[]%s", substr(join("", [for index in range(1024) : "  "]), 0, 1801 - 2 - length(join("", [
        var.d2_active_runtime_fixture.signed_policy_json,
        var.d2_active_runtime_fixture.signed_public_keys_json,
        var.d2_active_runtime_fixture.trust_reviewer_assignments_json,
        var.d2_active_runtime_fixture.provider_sources_json,
        var.d2_active_runtime_fixture.provider_verification_registrations_json
      ]))))
    })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_decision_evidence_is_gateway_only" {
  command = plan
  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      trust_evidence_allowlist_json = jsonencode([{
        contributionId       = "019d04cf-1f80-7000-8000-000000000001"
        evidenceDigestSha256 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        purposes             = ["development_test_takedown"]
      }])
    })
  }
  assert {
    condition = (
      aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_EVIDENCE_ALLOWLIST_JSON == var.d2_community_runtime.trust_evidence_allowlist_json &&
      length(jsondecode(aws_lambda_function.gateway[0].environment[0].variables.D2_TRUST_EVIDENCE_ALLOWLIST_JSON)) == 1 &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_TRUST_EVIDENCE_ALLOWLIST_JSON == "[]" &&
      !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "D2_TRUST_EVIDENCE_ALLOWLIST_JSON")
    )
    error_message = "Reviewer decision evidence must remain exact on Gateway and grant no decision authority to either worker."
  }
}

run "d2_scheduled_complete_environment_counts_serialized_utf8_and_escaping" {
  command = plan
  override_resource {
    target          = aws_secretsmanager_secret.database_url
    override_during = plan
    values = {
      arn = "arn:aws:secretsmanager:us-east-2:111122223333:secret:synthetic-db"
    }
  }
  override_resource {
    target          = aws_sqs_queue.d2_trust_signal[0]
    override_during = plan
    values = {
      arn = "arn:aws:sqs:us-east-2:111122223333:synthetic-signals"
      url = "https://sqs.us-east-2.amazonaws.com/111122223333/synthetic-signals"
    }
  }
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = true
      policy_endpoint_enabled           = false
      signed_policy_json                = ""
      signed_public_keys_json           = ""
      # 100 supplementary-plane characters add 300 UTF-8 bytes beyond character count.
      trust_reviewer_assignments_json = format("[\"%s\"]%s", join("", [for index in range(100) : "😀"]), substr(join("", [for index in range(1024) : "  "]), 0, 1800 - 104 - length(join("", [
        var.d2_active_runtime_fixture.trust_evidence_allowlist_json,
        var.d2_active_runtime_fixture.provider_sources_json,
        var.d2_active_runtime_fixture.provider_verification_registrations_json
      ]))))
    })
  }
  assert {
    condition = (
      local.d2_community_scheduled_environment_bytes == 300 + length(jsonencode(local.d2_community_scheduled_environment)) &&
      local.d2_community_scheduled_environment_bytes > 300 + sum([for key, value in aws_lambda_function.d2_community_scheduled[0].environment[0].variables : length(key) + length(value)]) &&
      jsondecode(local.d2_community_scheduled_environment.D2_TRUST_REVIEWER_ASSIGNMENTS_JSON)[0] == join("", [for index in range(100) : "😀"]) &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables == local.d2_community_scheduled_environment
    )
    error_message = "The full scheduled environment must preserve Unicode and count UTF-8 serialized JSON, including delimiters and nested-JSON escaping."
  }
}

run "d2_scheduled_rejects_full_environment_excess_outside_selected_json" {
  command = plan
  override_resource {
    target          = aws_secretsmanager_secret.database_url
    override_during = plan
    values = {
      arn = "arn:aws:secretsmanager:us-east-2:111122223333:secret:ai-job-apply-development-database-url-synthetic"
    }
  }
  override_resource {
    target          = aws_sqs_queue.d2_trust_signal[0]
    override_during = plan
    values = {
      arn = "arn:aws:sqs:us-east-2:111122223333:ai-job-apply-development-d2-trust-signals"
      url = "https://sqs.us-east-2.amazonaws.com/111122223333/ai-job-apply-development-d2-trust-signals"
    }
  }
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled              = true
      policy_endpoint_enabled                        = false
      signed_policy_json                             = ""
      signed_public_keys_json                        = ""
      processing_policy_version                      = join("", [for index in range(100) : "a"])
      processing_worker_id                           = join("", [for index in range(100) : "a"])
      contribution_delivery_worker_id                = join("", [for index in range(100) : "a"])
      trust_delivery_worker_id                       = join("", [for index in range(100) : "a"])
      trust_policy_version                           = join("", [for index in range(100) : "a"])
      processing_max_attempts                        = 5
      contribution_delivery_max_attempts             = 5
      trust_delivery_max_attempts                    = 5
      processing_retry_delay_milliseconds            = [86400000, 86400000, 86400000, 86400000]
      contribution_delivery_retry_delay_milliseconds = [86400000, 86400000, 86400000, 86400000]
      trust_delivery_retry_delay_milliseconds        = [86400000, 86400000, 86400000, 86400000]
      # The selected fields still total exactly 2800 encoded bytes. Longer valid
      # runtime settings outside that list exhaust the independent full-env limit.
      trust_reviewer_assignments_json = format("[\"%s\"]%s", join("", [for index in range(100) : "😀"]), substr(join("", [for index in range(1024) : "  "]), 0, 1800 - 104 - length(join("", [
        var.d2_active_runtime_fixture.trust_evidence_allowlist_json,
        var.d2_active_runtime_fixture.provider_sources_json,
        var.d2_active_runtime_fixture.provider_verification_registrations_json
      ]))))
    })
  }
  expect_failures = [aws_lambda_function.d2_community_scheduled]
}

run "d2_scheduled_accepts_4096_total_environment_bytes" {
  command = plan
  override_resource {
    target          = aws_secretsmanager_secret.database_url
    override_during = plan
    values = {
      arn = "arn:aws:secretsmanager:us-east-2:111122223333:secret:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    }
  }
  override_resource {
    target          = aws_sqs_queue.d2_trust_signal[0]
    override_during = plan
    values = {
      arn = "arn:aws:sqs:us-east-2:111122223333:synthetic-signals"
      url = "https://sqs.us-east-2.amazonaws.com/111122223333/synthetic-signals"
    }
  }
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = true
      policy_endpoint_enabled           = false
      signed_policy_json                = ""
      signed_public_keys_json           = ""
      trust_reviewer_assignments_json = format("[\"synthetic\"]%s", substr(join("", [for index in range(1024) : "  "]), 0, 2100 - 13 - length(join("", [
        var.d2_active_runtime_fixture.trust_evidence_allowlist_json,
        var.d2_active_runtime_fixture.provider_sources_json,
        var.d2_active_runtime_fixture.provider_verification_registrations_json
      ]))))
    })
  }
  assert {
    condition     = local.d2_community_scheduled_environment_bytes == 4096
    error_message = "The complete scheduled environment must accept exactly 4096 UTF-8 bytes."
  }
}

run "d2_scheduled_rejects_4097_total_environment_bytes" {
  command = plan
  override_resource {
    target          = aws_secretsmanager_secret.database_url
    override_during = plan
    values = {
      arn = "arn:aws:secretsmanager:us-east-2:111122223333:secret:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    }
  }
  override_resource {
    target          = aws_sqs_queue.d2_trust_signal[0]
    override_during = plan
    values = {
      arn = "arn:aws:sqs:us-east-2:111122223333:synthetic-signals"
      url = "https://sqs.us-east-2.amazonaws.com/111122223333/synthetic-signals"
    }
  }
  variables {
    environment = "development"
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      development_contributions_enabled = true
      policy_endpoint_enabled           = false
      signed_policy_json                = ""
      signed_public_keys_json           = ""
      trust_reviewer_assignments_json = format("[\"synthetic\"]%s", substr(join("", [for index in range(1024) : "  "]), 0, 2100 - 13 - length(join("", [
        var.d2_active_runtime_fixture.trust_evidence_allowlist_json,
        var.d2_active_runtime_fixture.provider_sources_json,
        var.d2_active_runtime_fixture.provider_verification_registrations_json
      ]))))
    })
  }
  expect_failures = [aws_lambda_function.d2_community_scheduled]
  assert {
    condition     = local.d2_community_scheduled_environment_bytes == 4097
    error_message = "The rejection fixture must exceed the serialized UTF-8 environment limit by exactly one byte."
  }
}

run "settings_file_is_off_by_default_and_changes_nothing" {
  command = plan

  variables {
    environment          = "development"
    d2_community_runtime = var.d2_active_runtime_fixture
  }

  assert {
    condition = (
      length(aws_lambda_layer_version.gateway_settings) == 0 &&
      length(aws_lambda_layer_version.d2_community_scheduled_settings) == 0 &&
      length(data.archive_file.gateway_settings) == 0 &&
      length(local.gateway_settings_file) == 0 &&
      length(local.d2_community_scheduled_settings_file) == 0 &&
      sort(keys(aws_lambda_function.gateway[0].environment[0].variables)) == sort(keys(local.gateway_environment_complete)) &&
      sort(keys(aws_lambda_function.d2_community_scheduled[0].environment[0].variables)) == sort(keys(local.d2_community_scheduled_environment)) &&
      contains(keys(aws_lambda_function.gateway[0].environment[0].variables), "D2_TRUST_REVIEWER_ASSIGNMENTS_JSON") &&
      !contains(keys(aws_lambda_function.gateway[0].environment[0].variables), "SETTINGS_FILE_SHA256") &&
      !contains(keys(aws_lambda_function.d2_community_scheduled[0].environment[0].variables), "SETTINGS_FILE_SHA256")
    )
    error_message = "Without the switch every setting must stay inline and no settings layer may exist."
  }
}

run "settings_file_moves_only_the_structured_settings_and_pins_the_file" {
  command = plan

  variables {
    environment                  = "development"
    lambda_settings_file_enabled = true
    d2_community_runtime         = var.d2_active_runtime_fixture
  }

  assert {
    condition = (
      length(aws_lambda_layer_version.gateway_settings) == 1 &&
      !contains(keys(aws_lambda_function.gateway[0].environment[0].variables), "D2_TRUST_REVIEWER_ASSIGNMENTS_JSON") &&
      !contains(keys(aws_lambda_function.gateway[0].environment[0].variables), "D2_TRUST_EVIDENCE_ALLOWLIST_JSON") &&
      contains(keys(aws_lambda_function.gateway[0].environment[0].variables), "D2_TRUST_REVIEWER_ROUTES_ENABLED") &&
      aws_lambda_function.gateway[0].environment[0].variables.SETTINGS_FILE_SHA256 == sha256(local.gateway_settings_file_json) &&
      jsondecode(local.gateway_settings_file_json).D2_TRUST_REVIEWER_ASSIGNMENTS_JSON == var.d2_active_runtime_fixture.trust_reviewer_assignments_json &&
      alltrue([for key in keys(local.gateway_settings_file) : contains(local.lambda_settings_file_keys, key)]) &&
      sort(concat(keys(local.gateway_settings_file), [for key in keys(aws_lambda_function.gateway[0].environment[0].variables) : key if key != "SETTINGS_FILE_SHA256"])) == sort(keys(local.gateway_environment_complete))
    )
    error_message = "The Gateway must receive every setting exactly once: structured ones in the pinned file, the rest inline."
  }

  assert {
    condition = (
      length(aws_lambda_layer_version.d2_community_scheduled_settings) == 1 &&
      !contains(keys(aws_lambda_function.d2_community_scheduled[0].environment[0].variables), "D2_TRUST_REVIEWER_ASSIGNMENTS_JSON") &&
      contains(keys(aws_lambda_function.d2_community_scheduled[0].environment[0].variables), "D2_COMMUNITY_PROVIDER_SOURCES_JSON") &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.SETTINGS_FILE_SHA256 == sha256(local.d2_community_scheduled_settings_file_json) &&
      sort(concat(keys(local.d2_community_scheduled_settings_file), [for key in keys(aws_lambda_function.d2_community_scheduled[0].environment[0].variables) : key if key != "SETTINGS_FILE_SHA256"])) == sort(keys(local.d2_community_scheduled_environment))
    )
    error_message = "The scheduled D2 function must receive every setting exactly once."
  }

  assert {
    condition     = !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "SETTINGS_FILE_SHA256")
    error_message = "Functions without structured settings must not receive a settings file."
  }
}

run "d2_shared_job_review_switches_are_off_by_default" {
  command = plan

  variables {
    d2_community_runtime = var.d2_active_runtime_fixture
  }

  assert {
    condition = (
      !contains(keys(local.d2_community_scheduled_environment), "SOURCE_VETTING_ENABLED") &&
      !contains(keys(local.d2_community_scheduled_environment), "OPENAI_API_KEY_SECRET_ID") &&
      !contains(keys(local.d2_community_scheduled_environment), "D2_COMMUNITY_ANY_EMPLOYER_ENABLED") &&
      !contains(keys(local.d2_community_scheduled_environment), "JOB_DEPARTMENT_CHOICE_ENABLED") &&
      !contains(keys(local.d2_community_scheduled_environment), "JOB_SKILLS_ENABLED") &&
      length(aws_secretsmanager_secret.openai_api_key) == 0 &&
      length([for statement in data.aws_iam_policy_document.d2_community_scheduled[0].statement : statement if statement.sid == "ReadAiReviewProviderKey"]) == 0 &&
      length(aws_cloudwatch_metric_alarm.d2_community_application_failures) == 5
    )
    error_message = "Neither ADR-066 switch may turn on by itself, and the provider key must not exist or be readable without one."
  }
}

run "d2_ai_review_reaches_only_the_scheduled_function" {
  command = plan

  override_resource {
    target          = aws_secretsmanager_secret.openai_api_key[0]
    override_during = plan
    values          = { arn = "arn:aws:secretsmanager:us-east-2:111122223333:secret:synthetic-openai" }
  }
  override_resource {
    target          = aws_iam_role.d2_community_scheduled[0]
    override_during = plan
    values          = { arn = "arn:aws:iam::111122223333:role/synthetic-d2-scheduled" }
  }

  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      ai_review_enabled                = true
      lambda_timeout_seconds           = 120
      queue_visibility_timeout_seconds = 180
    })
  }

  assert {
    condition = (
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.SOURCE_VETTING_ENABLED == "true" &&
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.OPENAI_API_KEY_SECRET_ID == "arn:aws:secretsmanager:us-east-2:111122223333:secret:synthetic-openai" &&
      !contains(keys(aws_lambda_function.d2_community_scheduled[0].environment[0].variables), "D2_COMMUNITY_ANY_EMPLOYER_ENABLED") &&
      !contains(keys(aws_lambda_function.d2_community_scheduled[0].environment[0].variables), "JOB_DEPARTMENT_CHOICE_ENABLED") &&
      !contains(keys(aws_lambda_function.d2_community_scheduled[0].environment[0].variables), "JOB_SKILLS_ENABLED") &&
      !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "OPENAI_API_KEY_SECRET_ID") &&
      !contains(keys(local.gateway_environment_complete), "OPENAI_API_KEY_SECRET_ID") &&
      length(aws_cloudwatch_metric_alarm.d2_community_application_failures) == 7
    )
    error_message = "AI review must reach only the scheduled function, with its key reference and failure alarms, and turn on nothing else."
  }

  assert {
    condition = (
      one([for statement in data.aws_iam_policy_document.d2_community_scheduled[0].statement : statement if statement.sid == "ReadAiReviewProviderKey"]).resources == toset(["arn:aws:secretsmanager:us-east-2:111122223333:secret:synthetic-openai"]) &&
      length([for statement in data.aws_iam_policy_document.d2_trust_signal[0].statement : statement if statement.sid == "ReadAiReviewProviderKey"]) == 0
    )
    error_message = "Only the scheduled role may read exactly the provider key."
  }
}

run "d2_department_choice_is_a_separate_switch" {
  command = plan

  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      ai_review_enabled                = true
      department_choice_enabled        = true
      lambda_timeout_seconds           = 120
      queue_visibility_timeout_seconds = 180
    })
  }

  assert {
    condition = (
      local.d2_community_scheduled_environment.JOB_DEPARTMENT_CHOICE_ENABLED == "true" &&
      !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "JOB_DEPARTMENT_CHOICE_ENABLED") &&
      !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "JOB_SKILLS_ENABLED")
    )
    error_message = "Department choice must reach only the scheduled function, and only when named."
  }
}

run "d2_department_choice_needs_the_ai_review" {
  command = plan
  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, { department_choice_enabled = true })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_job_skills_is_a_separate_switch" {
  command = plan

  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      ai_review_enabled                = true
      job_skills_enabled               = true
      lambda_timeout_seconds           = 120
      queue_visibility_timeout_seconds = 180
    })
  }

  assert {
    condition = (
      local.d2_community_scheduled_environment.JOB_SKILLS_ENABLED == "true" &&
      !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "JOB_SKILLS_ENABLED") &&
      !contains(keys(aws_lambda_function.d2_trust_signal[0].environment[0].variables), "JOB_DEPARTMENT_CHOICE_ENABLED")
    )
    error_message = "Reading skills must reach only the scheduled function, and only when named."
  }
}

run "d2_job_skills_needs_the_ai_review" {
  command = plan
  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, { job_skills_enabled = true })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_any_employer_is_a_separate_switch" {
  command = plan

  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      any_employer_enabled                = true
      processing_retry_delay_milliseconds = [1800000, 1800000]
    })
  }

  assert {
    condition = (
      aws_lambda_function.d2_community_scheduled[0].environment[0].variables.D2_COMMUNITY_ANY_EMPLOYER_ENABLED == "true" &&
      !contains(keys(aws_lambda_function.d2_community_scheduled[0].environment[0].variables), "SOURCE_VETTING_ENABLED") &&
      length(aws_secretsmanager_secret.openai_api_key) == 0
    )
    error_message = "Reading unregistered employers must not turn on AI review."
  }
}

run "d2_ai_review_rejects_a_short_time_limit" {
  command = plan
  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, { ai_review_enabled = true })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_any_employer_rejects_less_than_an_hour_of_retries" {
  command = plan
  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, { any_employer_enabled = true })
  }
  expect_failures = [var.d2_community_runtime]
}

run "d2_shutdown_keeps_the_provider_key_and_stops_the_review" {
  command = plan
  variables {
    d2_community_runtime = merge(var.d2_active_runtime_fixture, {
      enabled                   = false
      provider_private_egress   = false
      ai_review_enabled         = true
      any_employer_enabled      = true
      department_choice_enabled = true
      job_skills_enabled        = true
    })
  }
  assert {
    condition = (
      length(aws_secretsmanager_secret.openai_api_key) == 1 &&
      !contains(keys(local.d2_community_scheduled_environment), "SOURCE_VETTING_ENABLED") &&
      !contains(keys(local.d2_community_scheduled_environment), "D2_COMMUNITY_ANY_EMPLOYER_ENABLED") &&
      !contains(keys(local.d2_community_scheduled_environment), "JOB_DEPARTMENT_CHOICE_ENABLED") &&
      !contains(keys(local.d2_community_scheduled_environment), "JOB_SKILLS_ENABLED")
    )
    error_message = "Shutting the runtime down must stop both features without deleting the provider key."
  }
}
