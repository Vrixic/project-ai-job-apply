# Settings file (ADR-065).
#
# A Lambda environment holds about 4 KB. Structured settings (lists and documents) grow with every
# reviewer, employer and retained task revision, so they and the Trust and contribution policy values
# that belong with them are delivered in a small JSON file instead:
# one Lambda layer per function, extracted to /opt/settings/settings.json. The function's environment
# pins the file's SHA-256 (SETTINGS_FILE_SHA256); the runtime refuses to start on a missing or
# different file and then reads the settings exactly as if they had been inline.
#
# A published function version names its layer version, so code, inline settings and file settings
# change and roll back together. Switches, resource identifiers and everything an operator script
# reads stay inline.

locals {
  # The only settings that may be delivered in the file. Add a setting here when it is structured or
  # a policy value, is not a switch, and no operator script reads it from the function's environment.
  lambda_settings_file_keys = [
    "D2_TRUST_APPEAL_WINDOW_MILLISECONDS",
    "D2_TRUST_EVIDENCE_ALLOWLIST_JSON",
    "D2_TRUST_POLICY_VERSION",
    "D2_TRUST_REVIEWER_ASSIGNMENTS_JSON",
    "D2_TRUST_SYSTEM_ACTOR_ID",
    "JOB_CONTRIBUTION_CAPABILITY_POLICY_JSON",
    "JOB_CONTRIBUTION_CAPABILITY_PUBLIC_KEYS_JSON",
    "NATIVE_APPLICATION_DISPOSAL_DEPLOYMENTS",
    "UGC_CONTRIBUTION_POLICY_VERSION",
  ]

  gateway_settings_file_deployed = var.lambda_settings_file_enabled && var.deploy_gateway_lambda
  gateway_settings_file = {
    for key, value in local.gateway_environment_complete : key => value
    if local.gateway_settings_file_deployed && contains(local.lambda_settings_file_keys, key)
  }
  gateway_settings_file_json = jsonencode(local.gateway_settings_file)
  gateway_environment = merge(
    {
      for key, value in local.gateway_environment_complete : key => value
      if !(local.gateway_settings_file_deployed && contains(local.lambda_settings_file_keys, key))
    },
    local.gateway_settings_file_deployed ? { SETTINGS_FILE_SHA256 = sha256(local.gateway_settings_file_json) } : {}
  )
  # Same measure as the scheduled D2 function: JSON syntax and escaping count, and base64 arithmetic
  # preserves UTF-8 bytes.
  gateway_environment_encoded = base64encode(jsonencode(local.gateway_environment))
  gateway_environment_bytes   = length(local.gateway_environment_encoded) / 4 * 3 - length(regexall("=", local.gateway_environment_encoded))

  d2_community_scheduled_settings_file_deployed = var.lambda_settings_file_enabled && local.d2_community_deployed
  d2_community_scheduled_settings_file = {
    for key, value in local.d2_community_scheduled_environment : key => value
    if local.d2_community_scheduled_settings_file_deployed && contains(local.lambda_settings_file_keys, key)
  }
  d2_community_scheduled_settings_file_json = jsonencode(local.d2_community_scheduled_settings_file)
  d2_community_scheduled_inline_environment = merge(
    {
      for key, value in local.d2_community_scheduled_environment : key => value
      if !(local.d2_community_scheduled_settings_file_deployed && contains(local.lambda_settings_file_keys, key))
    },
    local.d2_community_scheduled_settings_file_deployed ? { SETTINGS_FILE_SHA256 = sha256(local.d2_community_scheduled_settings_file_json) } : {}
  )
}

data "archive_file" "gateway_settings" {
  count            = local.gateway_settings_file_deployed ? 1 : 0
  type             = "zip"
  output_path      = "${path.root}/.terraform/lambda-settings/gateway.zip"
  output_file_mode = "0644"

  source {
    filename = "settings/settings.json"
    content  = local.gateway_settings_file_json
  }
}

resource "aws_lambda_layer_version" "gateway_settings" {
  count                    = local.gateway_settings_file_deployed ? 1 : 0
  layer_name               = "${var.name}-${var.environment}-gateway-settings"
  description              = "Structured Gateway settings, pinned by SETTINGS_FILE_SHA256 (ADR-065)"
  filename                 = data.archive_file.gateway_settings[0].output_path
  source_code_hash         = data.archive_file.gateway_settings[0].output_base64sha256
  compatible_runtimes      = ["nodejs24.x"]
  compatible_architectures = ["x86_64"]

  lifecycle {
    create_before_destroy = true
  }
}

data "archive_file" "d2_community_scheduled_settings" {
  count            = local.d2_community_scheduled_settings_file_deployed ? 1 : 0
  type             = "zip"
  output_path      = "${path.root}/.terraform/lambda-settings/d2-community-scheduled.zip"
  output_file_mode = "0644"

  source {
    filename = "settings/settings.json"
    content  = local.d2_community_scheduled_settings_file_json
  }
}

resource "aws_lambda_layer_version" "d2_community_scheduled_settings" {
  count                    = local.d2_community_scheduled_settings_file_deployed ? 1 : 0
  layer_name               = "${var.name}-${var.environment}-d2-community-scheduled-settings"
  description              = "Structured scheduled D2 settings, pinned by SETTINGS_FILE_SHA256 (ADR-065)"
  filename                 = data.archive_file.d2_community_scheduled_settings[0].output_path
  source_code_hash         = data.archive_file.d2_community_scheduled_settings[0].output_base64sha256
  compatible_runtimes      = ["nodejs24.x"]
  compatible_architectures = ["x86_64"]

  lifecycle {
    create_before_destroy = true
  }
}
