data "aws_availability_zones" "available" {
  state = "available"
}

data "aws_region" "current" {}

data "aws_caller_identity" "current" {}

data "aws_iam_policy" "workload_boundary" {
  name = "${var.name}-${var.environment}-workload-boundary"
}

locals {
  document_processing_kms_enabled = contains(
    ["kms-prerequisite", "parser-dark", "complete-dark"],
    var.document_processing_deployment_stage
  )
  document_parser_dark_enabled   = contains(["parser-dark", "complete-dark"], var.document_processing_deployment_stage)
  document_complete_dark_enabled = var.document_processing_deployment_stage == "complete-dark"
  azs                            = slice(data.aws_availability_zones.available.names, 0, 2)
  private_cidrs                  = [cidrsubnet(var.vpc_cidr, 4, 0), cidrsubnet(var.vpc_cidr, 4, 1)]
  public_cidrs                   = [cidrsubnet(var.vpc_cidr, 4, 8), cidrsubnet(var.vpc_cidr, 4, 9)]
  application_metric_namespace   = "${var.name}/${var.environment}/application"
  operational_metric_namespace   = "${var.name}/${var.environment}/operational"
  observability_runbook_url      = "https://github.com/Vrixic/project-ai-job-apply/blob/main/infrastructure/runbooks/observability/development-alert-delivery.md"
  provider_recovery_runbook_url  = "https://github.com/Vrixic/project-ai-job-apply/blob/main/infrastructure/runbooks/providers/development-provider-and-log-recovery.md"
  platform_kms_key_arn           = "arn:aws:kms:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:key/${aws_kms_key.platform.key_id}"
  database_metric_identifier = (
    var.persistent_data_plane_enabled
    ? "${var.name}-${var.environment}"
    : "${var.name}-${var.environment}-dormant"
  )
  public_job_route_enabled = (
    var.deploy_public_job_reader &&
    var.public_job_route_activation_allowed &&
    var.serverless_runtime_enabled &&
    var.runtime_activation_allowed &&
    var.persistent_data_plane_enabled
  )
  public_job_function_name            = "${var.name}-${var.environment}-public-job-reader"
  public_job_function_arn             = "arn:aws:lambda:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:function:${local.public_job_function_name}"
  public_job_projection_function_name = "${var.name}-${var.environment}-public-job-projection"
  public_job_projection_function_arn  = "arn:aws:lambda:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:function:${local.public_job_projection_function_name}"
}

locals {
  # The Gateway may reach resume text only through the Documents runtime (ADR-031).
  document_tailoring_invoke_enabled = (
    var.document_tailoring_invoke_enabled && var.deploy_gateway_lambda && local.document_complete_dark_enabled
  )
}

data "aws_iam_policy_document" "platform_kms" {
  dynamic "statement" {
    for_each = var.native_preparation_releases
    content {
      sid       = "PreparationState${statement.key}"
      effect    = "Allow"
      actions   = ["kms:GenerateDataKey", "kms:Decrypt"]
      resources = ["*"]
      principals {
        type        = "Service"
        identifiers = ["lambda.amazonaws.com"]
      }
      condition {
        test     = "StringEquals"
        variable = "aws:SourceAccount"
        values   = [data.aws_caller_identity.current.account_id]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:SourceArn"
        values   = ["arn:aws:lambda:us-east-2:${data.aws_caller_identity.current.account_id}:function:${var.name}-${var.environment}-prep-durable-${statement.key}"]
      }
      condition {
        test     = "StringEquals"
        variable = "kms:EncryptionContext:aws:lambda:FunctionArn"
        values   = ["arn:aws:lambda:us-east-2:${data.aws_caller_identity.current.account_id}:function:${var.name}-${var.environment}-prep-durable-${statement.key}"]
      }
    }
  }
  dynamic "statement" {
    for_each = var.native_material_observation_releases
    content {
      sid       = "MaterialEventFailure${statement.key}"
      effect    = "Allow"
      actions   = ["kms:GenerateDataKey", "kms:Decrypt"]
      resources = ["*"]
      principals {
        type        = "Service"
        identifiers = ["events.amazonaws.com"]
      }
      condition {
        test     = "StringEquals"
        variable = "aws:SourceAccount"
        values   = [data.aws_caller_identity.current.account_id]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:SourceArn"
        values   = [local.material_event_rules[statement.key]]
      }
    }
  }
  dynamic "statement" {
    for_each = var.native_preparation_releases
    content {
      sid       = "PreparationFailure${statement.key}"
      effect    = "Allow"
      actions   = ["kms:GenerateDataKey", "kms:Decrypt"]
      resources = ["*"]
      principals {
        type        = "Service"
        identifiers = ["events.amazonaws.com"]
      }
      condition {
        test     = "StringEquals"
        variable = "aws:SourceAccount"
        values   = [data.aws_caller_identity.current.account_id]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:SourceArn"
        values   = local.preparation_rules[statement.key]
      }
    }
  }

  dynamic "statement" {
    for_each = var.native_resume_dispatch_revisions
    content {
      sid       = "OriginalResumeDurableEncryption${statement.value}"
      effect    = "Allow"
      actions   = ["kms:GenerateDataKey", "kms:Decrypt"]
      resources = ["*"]
      principals {
        type        = "Service"
        identifiers = ["lambda.amazonaws.com"]
      }
      condition {
        test     = "StringEquals"
        variable = "aws:SourceAccount"
        values   = [data.aws_caller_identity.current.account_id]
      }
      condition {
        test     = "StringEquals"
        variable = "aws:SourceArn"
        values   = ["arn:aws:lambda:us-east-2:${data.aws_caller_identity.current.account_id}:function:${var.name}-${var.environment}-resume-durable-r${statement.value}"]
      }
      condition {
        test     = "StringEquals"
        variable = "kms:EncryptionContext:aws:lambda:FunctionArn"
        values   = ["arn:aws:lambda:us-east-2:${data.aws_caller_identity.current.account_id}:function:${var.name}-${var.environment}-resume-durable-r${statement.value}"]
      }
    }
  }

  dynamic "statement" {
    for_each = length(var.native_resume_observation_releases) > 0 ? [1] : []
    content {
      sid       = "OriginalResumeObservationFailureEncryption"
      effect    = "Allow"
      actions   = ["kms:Decrypt", "kms:GenerateDataKey"]
      resources = ["*"]
      principals {
        type        = "Service"
        identifiers = ["events.amazonaws.com"]
      }
      condition {
        test     = "StringEquals"
        variable = "aws:SourceAccount"
        values   = [data.aws_caller_identity.current.account_id]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:SourceArn"
        values   = concat(values(local.native_resume_observer_rules), values(local.native_resume_terminal_rules), values(local.native_resume_sweep_rules), values(local.native_resume_execution_rules))
      }
    }
  }
  statement {
    sid       = "EnableAccountIAMPermissions"
    effect    = "Allow"
    actions   = ["kms:*"]
    resources = ["*"]
    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${data.aws_caller_identity.current.account_id}:root"]
    }
  }

  dynamic "statement" {
    for_each = var.deploy_profile_readiness_durable ? [1] : []
    content {
      sid    = "AllowLambdaDurableStateEncryption"
      effect = "Allow"
      actions = [
        "kms:Decrypt",
        "kms:GenerateDataKey"
      ]
      resources = ["*"]
      principals {
        type        = "Service"
        identifiers = ["lambda.amazonaws.com"]
      }
      condition {
        test     = "StringEquals"
        variable = "aws:SourceAccount"
        values   = [data.aws_caller_identity.current.account_id]
      }
      condition {
        test     = "StringEquals"
        variable = "aws:SourceArn"
        values   = [local.profile_readiness_durable_function_arn]
      }
      condition {
        test     = "StringEquals"
        variable = "kms:EncryptionContext:aws:lambda:FunctionArn"
        values   = [local.profile_readiness_durable_function_arn]
      }
    }
  }

  dynamic "statement" {
    for_each = var.deploy_ingestion_runtime ? [1] : []
    content {
      sid       = "AllowIngestionLambdaDurableStateEncryption"
      effect    = "Allow"
      actions   = ["kms:Decrypt", "kms:GenerateDataKey"]
      resources = ["*"]
      principals {
        type        = "Service"
        identifiers = ["lambda.amazonaws.com"]
      }
      condition {
        test     = "StringEquals"
        variable = "aws:SourceAccount"
        values   = [data.aws_caller_identity.current.account_id]
      }
      condition {
        test     = "StringEquals"
        variable = "aws:SourceArn"
        values   = [local.ingestion_durable_arn]
      }
      condition {
        test     = "StringEquals"
        variable = "kms:EncryptionContext:aws:lambda:FunctionArn"
        values   = [local.ingestion_durable_arn]
      }
    }
  }

  dynamic "statement" {
    for_each = var.deploy_ingestion_runtime ? [1] : []
    content {
      sid       = "AllowIngestionDurableRoleStateDecryption"
      effect    = "Allow"
      actions   = ["kms:Decrypt"]
      resources = ["*"]
      principals {
        type        = "AWS"
        identifiers = [aws_iam_role.ingestion_durable[0].arn]
      }
      condition {
        test     = "StringEquals"
        variable = "kms:ViaService"
        values   = ["lambda.${data.aws_region.current.region}.amazonaws.com"]
      }
      condition {
        test     = "StringEquals"
        variable = "kms:EncryptionContext:aws:lambda:FunctionArn"
        values   = [local.ingestion_durable_arn]
      }
    }
  }

  dynamic "statement" {
    for_each = local.document_processing_kms_enabled ? [1] : []
    content {
      sid    = "AllowEventBridgeDocumentScanQueueEncryption"
      effect = "Allow"
      actions = [
        "kms:Decrypt",
        "kms:GenerateDataKey"
      ]
      resources = ["*"]
      principals {
        type        = "Service"
        identifiers = ["events.amazonaws.com"]
      }
      condition {
        test     = "StringEquals"
        variable = "aws:SourceAccount"
        values   = [data.aws_caller_identity.current.account_id]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:SourceArn"
        values = [
          "arn:aws:events:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:rule/${var.name}-${var.environment}-document-scan-results",
          "arn:aws:events:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:rule/${var.name}-${var.environment}-document-processing-reconciler"
        ]
      }
    }
  }

  dynamic "statement" {
    for_each = var.deploy_ingestion_runtime ? [1] : []
    content {
      sid       = "AllowEventBridgeIngestionQueueEncryption"
      effect    = "Allow"
      actions   = ["kms:Decrypt", "kms:GenerateDataKey"]
      resources = ["*"]
      principals {
        type        = "Service"
        identifiers = ["events.amazonaws.com"]
      }
      condition {
        test     = "StringEquals"
        variable = "aws:SourceAccount"
        values   = [data.aws_caller_identity.current.account_id]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:SourceArn"
        values   = [local.ingestion_schedule_rule_arn, local.ingestion_terminal_rule_arn]
      }
    }
  }

  dynamic "statement" {
    for_each = local.document_processing_kms_enabled ? [1] : []
    content {
      sid       = "AllowEventBridgeDocumentOperationalAlertEncryption"
      effect    = "Allow"
      actions   = ["kms:Decrypt", "kms:GenerateDataKey"]
      resources = ["*"]
      principals {
        type        = "Service"
        identifiers = ["events.amazonaws.com"]
      }
      condition {
        test     = "StringEquals"
        variable = "aws:SourceAccount"
        values   = [data.aws_caller_identity.current.account_id]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:SourceArn"
        values = [
          "arn:aws:events:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:rule/${var.name}-${var.environment}-document-scan-tag-failure",
          "arn:aws:events:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:rule/${var.name}-${var.environment}-document-scan-plan-unhealthy"
        ]
      }
    }
  }

  dynamic "statement" {
    for_each = var.deploy_profile_readiness_durable ? [1] : []
    content {
      sid    = "AllowEventBridgeTerminalDlqEncryption"
      effect = "Allow"
      actions = [
        "kms:Decrypt",
        "kms:GenerateDataKey"
      ]
      resources = ["*"]
      principals {
        type        = "Service"
        identifiers = ["events.amazonaws.com"]
      }
      condition {
        test     = "StringEquals"
        variable = "aws:SourceAccount"
        values   = [data.aws_caller_identity.current.account_id]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:SourceArn"
        values = concat(
          ["arn:aws:events:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:rule/${var.name}-${var.environment}-profile-readiness-terminal"],
          var.candidate_rights_enabled ? [local.candidate_rights_maintenance_rule_arn] : []
        )
      }
    }
  }

  dynamic "statement" {
    for_each = var.deploy_profile_readiness_durable ? [1] : []
    content {
      sid       = "AllowDurableRoleStateDecryption"
      effect    = "Allow"
      actions   = ["kms:Decrypt"]
      resources = ["*"]
      principals {
        type        = "AWS"
        identifiers = [aws_iam_role.profile_readiness_durable[0].arn]
      }
      condition {
        test     = "StringEquals"
        variable = "kms:ViaService"
        values   = ["lambda.${data.aws_region.current.region}.amazonaws.com"]
      }
      condition {
        test     = "StringEquals"
        variable = "kms:EncryptionContext:aws:lambda:FunctionArn"
        values   = [local.profile_readiness_durable_function_arn]
      }
    }
  }

  dynamic "statement" {
    for_each = var.deploy_profile_readiness_durable ? [1] : []
    content {
      sid    = "AllowDurableRoleEncryptedDlqWrites"
      effect = "Allow"
      actions = [
        "kms:Decrypt",
        "kms:GenerateDataKey"
      ]
      resources = ["*"]
      principals {
        type        = "AWS"
        identifiers = [aws_iam_role.profile_readiness_durable[0].arn]
      }
      condition {
        test     = "StringEquals"
        variable = "kms:ViaService"
        values   = ["sqs.${data.aws_region.current.region}.amazonaws.com"]
      }
    }
  }

  statement {
    sid    = "AllowCloudWatchLogsEncryption"
    effect = "Allow"
    actions = [
      "kms:Decrypt*",
      "kms:Describe*",
      "kms:Encrypt*",
      "kms:GenerateDataKey*",
      "kms:ReEncrypt*"
    ]
    resources = ["*"]
    principals {
      type        = "Service"
      identifiers = ["logs.${data.aws_region.current.region}.amazonaws.com"]
    }
    condition {
      test     = "ArnLike"
      variable = "kms:EncryptionContext:aws:logs:arn"
      values = [
        "arn:aws:logs:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:log-group:/${var.name}/${var.environment}/application*"
      ]
    }
  }

  statement {
    sid    = "AllowCloudWatchAlarmNotificationEncryption"
    effect = "Allow"
    actions = [
      "kms:Decrypt",
      "kms:GenerateDataKey*"
    ]
    resources = ["*"]
    principals {
      type        = "Service"
      identifiers = ["cloudwatch.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      values = [
        "arn:aws:cloudwatch:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:alarm:${var.name}-${var.environment}-*"
      ]
    }
  }

  statement {
    sid    = "AllowAwsBudgetsNotificationEncryption"
    effect = "Allow"
    actions = [
      "kms:Decrypt",
      "kms:GenerateDataKey*"
    ]
    resources = ["*"]
    principals {
      type        = "Service"
      identifiers = ["budgets.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      values   = ["arn:aws:budgets::${data.aws_caller_identity.current.account_id}:*"]
    }
  }
}

resource "aws_kms_key" "platform" {
  description             = "${var.name} ${var.environment} data encryption"
  deletion_window_in_days = 30
  enable_key_rotation     = true
  policy                  = data.aws_iam_policy_document.platform_kms.json

  lifecycle {
    precondition {
      condition     = !var.serverless_runtime_enabled || var.persistent_data_plane_enabled
      error_message = "The serverless runtime must be quiesced before the persistent data plane can be disabled."
    }

    precondition {
      condition     = var.persistent_data_plane_enabled || !var.database_deletion_protection
      error_message = "Database deletion protection must be disabled by a separate reviewed apply before the persistent data plane is removed."
    }

    precondition {
      condition     = !var.serverless_runtime_enabled || var.runtime_activation_allowed
      error_message = "This environment lifecycle state does not permit public runtime activation."
    }
  }
}

resource "aws_kms_alias" "platform" {
  name          = "alias/${var.name}-${var.environment}"
  target_key_id = aws_kms_key.platform.key_id
}

resource "aws_sns_topic" "operational_alerts" {
  name              = "${var.name}-${var.environment}-operational-alerts"
  kms_master_key_id = aws_kms_key.platform.arn
}

data "aws_iam_policy_document" "operational_alerts" {
  statement {
    sid    = "AllowAccountAdministration"
    effect = "Allow"
    actions = [
      "SNS:AddPermission",
      "SNS:DeleteTopic",
      "SNS:GetTopicAttributes",
      "SNS:ListSubscriptionsByTopic",
      "SNS:Publish",
      "SNS:RemovePermission",
      "SNS:SetTopicAttributes",
      "SNS:Subscribe"
    ]
    resources = [aws_sns_topic.operational_alerts.arn]
    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${data.aws_caller_identity.current.account_id}:root"]
    }
  }

  dynamic "statement" {
    for_each = local.document_parser_dark_enabled ? [1] : []
    content {
      sid       = "AllowExactDocumentOperationalRules"
      effect    = "Allow"
      actions   = ["SNS:Publish"]
      resources = [aws_sns_topic.operational_alerts.arn]
      principals {
        type        = "Service"
        identifiers = ["events.amazonaws.com"]
      }
      condition {
        test     = "StringEquals"
        variable = "aws:SourceAccount"
        values   = [data.aws_caller_identity.current.account_id]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:SourceArn"
        values = [
          "arn:aws:events:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:rule/${var.name}-${var.environment}-document-scan-tag-failure",
          "arn:aws:events:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:rule/${var.name}-${var.environment}-document-scan-plan-unhealthy"
        ]
      }
    }
  }

  statement {
    sid       = "AllowCloudWatchAlarmPublishing"
    effect    = "Allow"
    actions   = ["SNS:Publish"]
    resources = [aws_sns_topic.operational_alerts.arn]
    principals {
      type        = "Service"
      identifiers = ["cloudwatch.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      values = [
        "arn:aws:cloudwatch:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:alarm:${var.name}-${var.environment}-*"
      ]
    }
  }

  statement {
    sid       = "AllowAwsBudgetsPublishing"
    effect    = "Allow"
    actions   = ["SNS:Publish"]
    resources = [aws_sns_topic.operational_alerts.arn]
    principals {
      type        = "Service"
      identifiers = ["budgets.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      values   = ["arn:aws:budgets::${data.aws_caller_identity.current.account_id}:*"]
    }
  }
}

resource "aws_sns_topic_policy" "operational_alerts" {
  arn    = aws_sns_topic.operational_alerts.arn
  policy = data.aws_iam_policy_document.operational_alerts.json
}

resource "aws_vpc" "this" {
  cidr_block           = var.vpc_cidr
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags                 = { Name = "${var.name}-${var.environment}" }
}

resource "aws_internet_gateway" "this" {
  vpc_id = aws_vpc.this.id
}

resource "aws_subnet" "public" {
  count                   = 2
  vpc_id                  = aws_vpc.this.id
  availability_zone       = local.azs[count.index]
  cidr_block              = local.public_cidrs[count.index]
  map_public_ip_on_launch = false
  tags                    = { Name = "${var.name}-${var.environment}-public-${count.index + 1}" }
}

resource "aws_subnet" "private" {
  count             = 2
  vpc_id            = aws_vpc.this.id
  availability_zone = local.azs[count.index]
  cidr_block        = local.private_cidrs[count.index]
  tags              = { Name = "${var.name}-${var.environment}-private-${count.index + 1}" }
}

resource "aws_eip" "nat" {
  count  = var.private_application_networking ? (var.high_availability ? length(local.azs) : 1) : 0
  domain = "vpc"
}

resource "aws_nat_gateway" "this" {
  count         = var.private_application_networking ? (var.high_availability ? length(local.azs) : 1) : 0
  allocation_id = aws_eip.nat[count.index].id
  subnet_id     = aws_subnet.public[count.index].id
  depends_on    = [aws_internet_gateway.this]
}

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.this.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.this.id
  }
}

resource "aws_route_table_association" "public" {
  count          = 2
  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public.id
}

resource "aws_route_table" "private" {
  count  = 2
  vpc_id = aws_vpc.this.id
  dynamic "route" {
    for_each = var.private_application_networking ? [1] : []
    content {
      cidr_block     = "0.0.0.0/0"
      nat_gateway_id = aws_nat_gateway.this[var.high_availability ? count.index : 0].id
    }
  }
}

resource "aws_route_table_association" "private" {
  count          = 2
  subnet_id      = aws_subnet.private[count.index].id
  route_table_id = aws_route_table.private[count.index].id
}

resource "aws_security_group" "application" {
  name_prefix = "${var.name}-${var.environment}-app-"
  vpc_id      = aws_vpc.this.id

  # Lambda functions only initiate connections. Keep this explicit so Terraform removes any
  # historical inline ingress rule instead of treating omitted ingress as unmanaged.
  ingress = []

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group" "data" {
  name_prefix = "${var.name}-${var.environment}-data-"
  vpc_id      = aws_vpc.this.id
  ingress {
    from_port       = 5432
    to_port         = 5432
    protocol        = "tcp"
    security_groups = sort(distinct(concat([aws_security_group.application.id], local.preparation_security_groups, local.material_control_groups)))
  }
  dynamic "ingress" {
    for_each = var.enable_redis ? [1] : []
    content {
      from_port       = 6379
      to_port         = 6379
      protocol        = "tcp"
      security_groups = [aws_security_group.application.id]
    }
  }
}

resource "random_password" "database" {
  length  = 40
  special = false
}

resource "aws_db_subnet_group" "this" {
  name       = "${var.name}-${var.environment}"
  subnet_ids = aws_subnet.private[*].id
}

# ADR-013 keeps prelaunch environments Single-AZ until launch review or measured demand.
resource "aws_db_instance" "postgres" { # nosemgrep: semgrep-rules.terraform.aws.best-practice.aws-rds-multiaz-not-enabled
  count                               = local.database_provisioned ? 1 : 0
  identifier                          = "${var.name}-${var.environment}"
  engine                              = "postgres"
  engine_version                      = var.database_engine_version
  instance_class                      = var.database_instance_class
  allocated_storage                   = 20
  max_allocated_storage               = 100
  storage_type                        = "gp3"
  storage_encrypted                   = true
  kms_key_id                          = aws_kms_key.platform.arn
  multi_az                            = var.high_availability
  iam_database_authentication_enabled = true
  enabled_cloudwatch_logs_exports     = ["postgresql"]
  db_name                             = "ai_job_apply"
  username                            = "platform"
  password                            = random_password.database.result
  db_subnet_group_name                = aws_db_subnet_group.this.name
  vpc_security_group_ids              = [aws_security_group.data.id]
  backup_retention_period             = var.database_backup_retention_days
  copy_tags_to_snapshot               = true
  deletion_protection                 = var.development_database_mode != "snapshot-prepared" && var.database_deletion_protection
  performance_insights_enabled        = var.database_performance_insights
  skip_final_snapshot                 = var.development_database_mode == "retained" && !var.retain_database_snapshot_on_destroy
  final_snapshot_identifier           = var.development_database_recovery != null ? var.development_database_recovery.final_snapshot_identifier : (var.retain_database_snapshot_on_destroy ? "${var.name}-${var.environment}-final" : null)
  snapshot_identifier                 = try(var.development_database_recovery.restore_snapshot_identifier, null)
  delete_automated_backups            = var.development_database_mode == "retained" && !var.retain_database_snapshot_on_destroy
}

resource "aws_elasticache_subnet_group" "this" {
  count      = var.enable_redis && var.persistent_data_plane_enabled ? 1 : 0
  name       = "${var.name}-${var.environment}"
  subnet_ids = aws_subnet.private[*].id
}

resource "aws_elasticache_replication_group" "redis" {
  count                      = var.enable_redis && var.persistent_data_plane_enabled ? 1 : 0
  replication_group_id       = "${var.name}-${var.environment}"
  description                = "Ephemeral cache and rate limits"
  node_type                  = "cache.t4g.small"
  engine                     = "redis"
  engine_version             = "7.1"
  port                       = 6379
  parameter_group_name       = "default.redis7"
  subnet_group_name          = aws_elasticache_subnet_group.this[0].name
  security_group_ids         = [aws_security_group.data.id]
  at_rest_encryption_enabled = true
  transit_encryption_enabled = true
  automatic_failover_enabled = var.high_availability
  multi_az_enabled           = var.high_availability
  num_cache_clusters         = var.high_availability ? 2 : 1
  snapshot_retention_limit   = 7
}

resource "aws_s3_bucket" "artifacts" { # nosemgrep: semgrep-rules.terraform.aws.best-practice.aws-s3-bucket-versioning-not-enabled -- versioning is managed by aws_s3_bucket_versioning.artifacts
  bucket_prefix = "${var.name}-${var.environment}-artifacts-"
}

resource "aws_s3_bucket_versioning" "artifacts" {
  bucket = aws_s3_bucket.artifacts.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "artifacts" {
  bucket = aws_s3_bucket.artifacts.id
  rule {
    apply_server_side_encryption_by_default {
      kms_master_key_id = aws_kms_key.platform.arn
      sse_algorithm     = "aws:kms"
    }
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_public_access_block" "artifacts" {
  bucket                  = aws_s3_bucket.artifacts.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_sqs_queue" "dead_letter" {
  name                      = "${var.name}-${var.environment}-dead-letter"
  message_retention_seconds = 1209600
  kms_master_key_id         = aws_kms_key.platform.arn
}

resource "aws_sqs_queue" "events" {
  name                       = "${var.name}-${var.environment}-events"
  visibility_timeout_seconds = 120
  message_retention_seconds  = 345600
  kms_master_key_id          = aws_kms_key.platform.arn
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dead_letter.arn
    maxReceiveCount     = 5
  })
}

resource "aws_ecr_repository" "migration" {
  name                 = "${var.name}/migration"
  image_tag_mutability = "IMMUTABLE"
  encryption_configuration {
    encryption_type = "KMS"
    kms_key         = aws_kms_key.platform.arn
  }
  image_scanning_configuration {
    scan_on_push = true
  }
}

resource "aws_ecs_cluster" "this" {
  name = "${var.name}-${var.environment}"
  setting {
    name  = "containerInsights"
    value = var.enable_container_insights ? "enabled" : "disabled"
  }
}

resource "aws_cloudwatch_log_group" "application" {
  name              = "/${var.name}/${var.environment}/application"
  retention_in_days = 30
  kms_key_id        = aws_kms_key.platform.arn
}

resource "aws_secretsmanager_secret" "database_url" {
  name       = "${var.name}/${var.environment}/database-url"
  kms_key_id = aws_kms_key.platform.arn
}

resource "aws_secretsmanager_secret_version" "database_url" {
  count     = var.persistent_data_plane_enabled ? 1 : 0
  secret_id = aws_secretsmanager_secret.database_url.id
  secret_string = format(
    "postgres://platform:%s@%s:%s/ai_job_apply?sslmode=require",
    urlencode(random_password.database.result),
    local.retained_database_address,
    local.retained_database_port
  )
}

data "aws_iam_policy_document" "task_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "execution" {
  name                 = "${var.name}-${var.environment}-execution"
  assume_role_policy   = data.aws_iam_policy_document.task_assume.json
  permissions_boundary = data.aws_iam_policy.workload_boundary.arn
}

resource "aws_iam_role_policy_attachment" "execution" {
  role       = aws_iam_role.execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role_policy" "execution_secrets" {
  name = "read-runtime-secrets"
  role = aws_iam_role.execution.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = ["secretsmanager:GetSecretValue", "kms:Decrypt"]
      Resource = [
        aws_secretsmanager_secret.database_url.arn,
        local.platform_kms_key_arn
      ]
    }]
  })
}

locals {
  migration_task_enabled = var.migration_image != "" && var.persistent_data_plane_enabled
}

resource "aws_security_group" "migration_aws_endpoints" {
  count       = local.migration_task_enabled ? 1 : 0
  name_prefix = "${var.name}-${var.environment}-migration-aws-endpoints-"
  description = "TLS from migration tasks to exact private AWS service endpoints"
  vpc_id      = aws_vpc.this.id

  ingress {
    from_port       = 443
    to_port         = 443
    protocol        = "tcp"
    security_groups = [aws_security_group.application.id]
  }
}

data "aws_iam_policy_document" "migration_ecr_endpoint" {
  count = local.migration_task_enabled ? 1 : 0

  statement {
    sid       = "ExactExecutionRoleRegistryAuthorization"
    effect    = "Allow"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
    principals {
      type        = "AWS"
      identifiers = [aws_iam_role.execution.arn]
    }
  }

  statement {
    sid    = "ExactMigrationRepositoryPull"
    effect = "Allow"
    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:BatchGetImage",
      "ecr:GetDownloadUrlForLayer"
    ]
    resources = [aws_ecr_repository.migration.arn]
    principals {
      type        = "AWS"
      identifiers = [aws_iam_role.execution.arn]
    }
  }
  dynamic "statement" {
    for_each = var.native_material_image_access
    content {
      sid       = "NativeRegistryAuthorization${replace(statement.key, "-", "")}"
      effect    = "Allow"
      actions   = ["ecr:GetAuthorizationToken"]
      resources = ["*"]
      principals {
        type        = "AWS"
        identifiers = [statement.value.execution_role_arn]
      }
    }
  }
  dynamic "statement" {
    for_each = var.native_material_image_access
    content {
      sid       = "NativeRepositoryPull${replace(statement.key, "-", "")}"
      effect    = "Allow"
      actions   = ["ecr:BatchCheckLayerAvailability", "ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"]
      resources = [statement.value.repository_arn]
      principals {
        type        = "AWS"
        identifiers = [statement.value.execution_role_arn]
      }
    }
  }
}

resource "aws_vpc_endpoint" "migration_ecr_api" {
  count               = var.private_service_endpoints_enabled && (local.migration_task_enabled) ? 1 : 0
  vpc_id              = aws_vpc.this.id
  service_name        = "com.amazonaws.${data.aws_region.current.region}.ecr.api"
  vpc_endpoint_type   = "Interface"
  private_dns_enabled = true
  subnet_ids          = [aws_subnet.private[0].id]
  security_group_ids  = concat([aws_security_group.migration_aws_endpoints[0].id], aws_security_group.native_material_image_endpoint[*].id)
  policy              = data.aws_iam_policy_document.migration_ecr_endpoint[0].json
}

resource "aws_vpc_endpoint" "migration_ecr_dkr" {
  count               = var.private_service_endpoints_enabled && (local.migration_task_enabled) ? 1 : 0
  vpc_id              = aws_vpc.this.id
  service_name        = "com.amazonaws.${data.aws_region.current.region}.ecr.dkr"
  vpc_endpoint_type   = "Interface"
  private_dns_enabled = true
  subnet_ids          = [aws_subnet.private[0].id]
  security_group_ids  = concat([aws_security_group.migration_aws_endpoints[0].id], aws_security_group.native_material_image_endpoint[*].id)
  policy              = data.aws_iam_policy_document.migration_ecr_endpoint[0].json
}

data "aws_iam_policy_document" "migration_logs_endpoint" {
  count = local.migration_task_enabled ? 1 : 0

  statement {
    sid       = "ExactMigrationLogDelivery"
    effect    = "Allow"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.application.arn}:*"]
    principals {
      type        = "AWS"
      identifiers = [aws_iam_role.execution.arn]
    }
  }
}

resource "aws_vpc_endpoint" "migration_logs" {
  count               = var.private_service_endpoints_enabled && (local.migration_task_enabled) ? 1 : 0
  vpc_id              = aws_vpc.this.id
  service_name        = "com.amazonaws.${data.aws_region.current.region}.logs"
  vpc_endpoint_type   = "Interface"
  private_dns_enabled = true
  subnet_ids          = [aws_subnet.private[0].id]
  security_group_ids  = [aws_security_group.migration_aws_endpoints[0].id]
  policy              = data.aws_iam_policy_document.migration_logs_endpoint[0].json
}

data "aws_iam_policy_document" "migration_s3_endpoint" {
  count = local.migration_task_enabled ? 1 : 0

  statement {
    sid       = "ExactRegionalEcrLayerReads"
    effect    = "Allow"
    actions   = ["s3:GetObject"]
    resources = ["arn:aws:s3:::prod-${data.aws_region.current.region}-starport-layer-bucket/*"]
    principals {
      # ECR returns presigned regional layer URLs whose GET is performed with an
      # AWS-managed service identity, not the task execution role. The endpoint
      # remains bounded to GetObject on only the regional ECR layer bucket.
      type        = "*"
      identifiers = ["*"]
    }
  }
}

resource "aws_vpc_endpoint" "migration_s3" {
  count             = local.migration_task_enabled ? 1 : 0
  vpc_id            = aws_vpc.this.id
  service_name      = "com.amazonaws.${data.aws_region.current.region}.s3"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = [aws_route_table.public.id]
  policy            = data.aws_iam_policy_document.migration_s3_endpoint[0].json
}

resource "aws_apigatewayv2_api" "gateway" {
  count         = var.deploy_applications ? 1 : 0
  name          = "${var.name}-${var.environment}-gateway"
  protocol_type = "HTTP"
}

resource "aws_apigatewayv2_integration" "gateway_lambda" {
  count                  = var.deploy_gateway_lambda ? 1 : 0
  api_id                 = aws_apigatewayv2_api.gateway[0].id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_alias.gateway[0].invoke_arn
  integration_method     = "POST"
  payload_format_version = "2.0"
  timeout_milliseconds   = 15000
}

resource "aws_apigatewayv2_integration" "public_job_lambda" {
  count                  = local.public_job_route_enabled ? 1 : 0
  api_id                 = aws_apigatewayv2_api.gateway[0].id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_alias.public_job[0].invoke_arn
  integration_method     = "POST"
  payload_format_version = "2.0"
  timeout_milliseconds   = 10000
}

resource "aws_apigatewayv2_route" "gateway" {
  count              = var.serverless_runtime_enabled ? 1 : 0
  api_id             = aws_apigatewayv2_api.gateway[0].id
  route_key          = "$default"
  target             = "integrations/${aws_apigatewayv2_integration.gateway_lambda[0].id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.gateway[0].id
  authorization_scopes = concat(
    ["jobs:moderate", "jobs:read", "jobs:write", "profile:read", "profile:write"],
    var.deploy_applications ? ["applications:read", "applications:write"] : [],
    var.deploy_document_intake ? ["documents:read", "documents:write"] : []
  )
}

resource "aws_apigatewayv2_route" "gateway_lambda_public" {
  for_each = var.serverless_runtime_enabled ? toset([
    "GET /health/live",
    "GET /health/ready"
  ]) : toset([])

  api_id             = aws_apigatewayv2_api.gateway[0].id
  route_key          = each.value
  target             = "integrations/${aws_apigatewayv2_integration.gateway_lambda[0].id}"
  authorization_type = "NONE"
}

resource "aws_apigatewayv2_route" "public_job" {
  count              = local.public_job_route_enabled ? 1 : 0
  api_id             = aws_apigatewayv2_api.gateway[0].id
  route_key          = "GET /v1/public/jobs/{jobId}"
  target             = "integrations/${aws_apigatewayv2_integration.public_job_lambda[0].id}"
  authorization_type = "NONE"
}

resource "aws_apigatewayv2_route" "public_job_sitemap" {
  count              = local.public_job_route_enabled ? 1 : 0
  api_id             = aws_apigatewayv2_api.gateway[0].id
  route_key          = "GET /v1/public/jobs/sitemap"
  target             = "integrations/${aws_apigatewayv2_integration.public_job_lambda[0].id}"
  authorization_type = "NONE"
}

resource "aws_apigatewayv2_stage" "gateway" {
  count       = var.deploy_applications ? 1 : 0
  api_id      = aws_apigatewayv2_api.gateway[0].id
  name        = "$default"
  auto_deploy = true

  dynamic "route_settings" {
    for_each = toset(concat(
      local.public_job_route_enabled ? [
        aws_apigatewayv2_route.public_job[0].route_key,
        aws_apigatewayv2_route.public_job_sitemap[0].route_key
      ] : [],
      local.d2_community_enabled ? [
        for route in values(aws_apigatewayv2_route.d2_community_protected) : route.route_key
      ] : [],
      local.d2_policy_endpoint_enabled ? [
        aws_apigatewayv2_route.d2_contribution_policy[0].route_key
      ] : []
    ))
    content {
      route_key                = route_settings.value
      detailed_metrics_enabled = true
      throttling_rate_limit = contains(local.d2_route_keys, route_settings.value) ? (
        var.d2_community_runtime.route_throttling_rate_limit
      ) : var.public_job_route_throttling_rate_limit
      throttling_burst_limit = contains(local.d2_route_keys, route_settings.value) ? (
        var.d2_community_runtime.route_throttling_burst_limit
      ) : var.public_job_route_throttling_burst_limit
    }
  }
}

resource "aws_ecs_task_definition" "migration" {
  count                    = var.migration_image != "" && var.persistent_data_plane_enabled ? 1 : 0
  family                   = "${var.name}-${var.environment}-database-migration"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.execution.arn
  enable_fault_injection   = false

  lifecycle {
    create_before_destroy = true

    precondition {
      condition = startswith(
        var.migration_image,
        "${aws_ecr_repository.migration.repository_url}@sha256:"
      )
      error_message = "The migration task must use an immutable digest from the dedicated migration repository."
    }
  }

  runtime_platform {
    cpu_architecture        = "X86_64"
    operating_system_family = "LINUX"
  }
  container_definitions = jsonencode([{
    name                   = "database-migration"
    image                  = var.migration_image
    essential              = true
    command                = ["runner/dist/src/main.js"]
    readonlyRootFilesystem = true
    environment = [
      { name = "NODE_ENV", value = "production" }
    ]
    secrets = [
      { name = "DATABASE_URL", valueFrom = aws_secretsmanager_secret.database_url.arn }
    ]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.application.name
        awslogs-region        = data.aws_region.current.region
        awslogs-stream-prefix = "database-migration"
      }
    }
  }])
}

resource "aws_cloudwatch_metric_alarm" "database_cpu" {
  count               = var.persistent_data_plane_enabled ? 1 : 0
  alarm_name          = "${var.name}-${var.environment}-database-cpu"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 3
  metric_name         = "CPUUtilization"
  namespace           = "AWS/RDS"
  period              = 300
  statistic           = "Average"
  threshold           = 80
  treat_missing_data  = "missing"
  alarm_actions       = [aws_sns_topic.operational_alerts.arn]
  ok_actions          = [aws_sns_topic.operational_alerts.arn]
  alarm_description   = "Database CPU has remained high. Runbook: ${local.observability_runbook_url}"
  dimensions = {
    DBInstanceIdentifier = "${var.name}-${var.environment}"
  }
}

resource "aws_cloudwatch_metric_alarm" "database_free_storage" {
  count               = var.persistent_data_plane_enabled ? 1 : 0
  alarm_name          = "${var.name}-${var.environment}-database-free-storage"
  comparison_operator = "LessThanThreshold"
  evaluation_periods  = 3
  metric_name         = "FreeStorageSpace"
  namespace           = "AWS/RDS"
  period              = 300
  statistic           = "Average"
  threshold           = 5368709120
  treat_missing_data  = "missing"
  alarm_actions       = [aws_sns_topic.operational_alerts.arn]
  ok_actions          = [aws_sns_topic.operational_alerts.arn]
  alarm_description   = "Database free storage has remained below 5 GiB. Runbook: ${local.observability_runbook_url}"
  dimensions = {
    DBInstanceIdentifier = "${var.name}-${var.environment}"
  }
}

resource "aws_cloudwatch_metric_alarm" "dead_letter_messages" {
  alarm_name          = "${var.name}-${var.environment}-dead-letter-messages"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "ApproximateNumberOfMessagesVisible"
  namespace           = "AWS/SQS"
  period              = 300
  statistic           = "Maximum"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.operational_alerts.arn]
  ok_actions          = [aws_sns_topic.operational_alerts.arn]
  alarm_description   = "One or more messages are waiting in the dead-letter queue. Runbook: ${local.observability_runbook_url}"
  dimensions = {
    QueueName = aws_sqs_queue.dead_letter.name
  }
}

resource "aws_cloudwatch_metric_alarm" "event_queue_age" {
  alarm_name          = "${var.name}-${var.environment}-event-queue-age"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 2
  metric_name         = "ApproximateAgeOfOldestMessage"
  namespace           = "AWS/SQS"
  period              = 60
  statistic           = "Maximum"
  threshold           = 300
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.operational_alerts.arn]
  ok_actions          = [aws_sns_topic.operational_alerts.arn]
  alarm_description   = "The oldest event has remained queued for more than five minutes. Runbook: ${local.observability_runbook_url}"
  dimensions = {
    QueueName = aws_sqs_queue.events.name
  }
}

resource "aws_cloudwatch_log_metric_filter" "application_errors" {
  name           = "${var.name}-${var.environment}-application-errors"
  pattern        = "{ $.level >= 50 }"
  log_group_name = aws_cloudwatch_log_group.application.name

  metric_transformation {
    name          = "ErrorEvents"
    namespace     = local.application_metric_namespace
    value         = "1"
    default_value = "0"
    unit          = "Count"
  }
}

resource "aws_cloudwatch_metric_alarm" "application_errors" {
  alarm_name          = "${var.name}-${var.environment}-application-errors"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "ErrorEvents"
  namespace           = local.application_metric_namespace
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.operational_alerts.arn]
  ok_actions          = [aws_sns_topic.operational_alerts.arn]
  alarm_description   = "One or more error-level application events were emitted. Runbook: ${local.observability_runbook_url}"

  depends_on = [aws_cloudwatch_log_metric_filter.application_errors]
}

resource "aws_cloudwatch_metric_alarm" "alert_delivery_canary" {
  alarm_name          = "${var.name}-${var.environment}-alert-delivery-canary"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "AlertDeliveryCanary"
  namespace           = local.operational_metric_namespace
  period              = 60
  statistic           = "Maximum"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.operational_alerts.arn]
  ok_actions          = [aws_sns_topic.operational_alerts.arn]
  alarm_description   = "Synthetic notification-path canary; this is not a service incident. Runbook: ${local.observability_runbook_url}"
}

resource "aws_cloudwatch_dashboard" "operations" {
  dashboard_name = "${var.name}-${var.environment}-operations"
  dashboard_body = jsonencode({
    widgets = concat(
      [
        {
          type   = "text"
          x      = 0
          y      = 0
          width  = 24
          height = 2
          properties = {
            markdown = "# ${var.name} ${var.environment}\nSynthetic-safe operational signals. Runbook: ${local.observability_runbook_url}"
          }
        },
        {
          type   = "metric"
          x      = 0
          y      = 2
          width  = 12
          height = 6
          properties = {
            region = data.aws_region.current.region
            title  = "Application errors and alert-delivery canary"
            view   = "timeSeries"
            period = 60
            metrics = [
              [local.application_metric_namespace, "ErrorEvents", { label = "Error events", stat = "Sum" }],
              [local.operational_metric_namespace, "AlertDeliveryCanary", { label = "Alert canary", stat = "Maximum" }]
            ]
          }
        },
        {
          type   = "metric"
          x      = 12
          y      = 2
          width  = 12
          height = 6
          properties = {
            region = data.aws_region.current.region
            title  = "PostgreSQL capacity"
            view   = "timeSeries"
            period = 300
            metrics = [
              ["AWS/RDS", "CPUUtilization", "DBInstanceIdentifier", local.database_metric_identifier, { label = "CPU %", stat = "Average" }],
              ["AWS/RDS", "FreeStorageSpace", "DBInstanceIdentifier", local.database_metric_identifier, { label = "Free storage", stat = "Average", yAxis = "right" }]
            ]
          }
        },
        {
          type   = "metric"
          x      = 0
          y      = 8
          width  = 12
          height = 6
          properties = {
            region = data.aws_region.current.region
            title  = "Queue health"
            view   = "timeSeries"
            period = 60
            metrics = [
              ["AWS/SQS", "ApproximateAgeOfOldestMessage", "QueueName", aws_sqs_queue.events.name, { label = "Oldest event age", stat = "Maximum" }],
              ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", aws_sqs_queue.dead_letter.name, { label = "DLQ visible", stat = "Maximum" }]
            ]
          }
        },
        {
          type   = "log"
          x      = 0
          y      = 14
          width  = 24
          height = 6
          properties = {
            region = data.aws_region.current.region
            title  = "Warning and error events"
            view   = "table"
            query  = "SOURCE '${aws_cloudwatch_log_group.application.name}' | fields @timestamp, service, level, msg | filter level >= 40 | sort @timestamp desc | limit 50"
          }
        }
      ],
      var.deploy_gateway_lambda ? [
        {
          type   = "metric"
          x      = 12
          y      = 8
          width  = 12
          height = 6
          properties = {
            region = data.aws_region.current.region
            title  = "Serverless runtime"
            view   = "timeSeries"
            period = 60
            metrics = concat(
              [
                ["AWS/Lambda", "Invocations", "FunctionName", aws_lambda_function.gateway[0].function_name, { label = "Gateway invocations", stat = "Sum" }],
                ["AWS/Lambda", "Errors", "FunctionName", aws_lambda_function.gateway[0].function_name, { label = "Gateway errors", stat = "Sum" }],
                ["AWS/Lambda", "Throttles", "FunctionName", aws_lambda_function.gateway[0].function_name, { label = "Gateway throttles", stat = "Sum" }]
              ],
              var.deploy_serverless_outbox ? [
                ["AWS/Lambda", "Errors", "FunctionName", aws_lambda_function.outbox_starter[0].function_name, { label = "Outbox starter errors", stat = "Sum" }],
                ["AWS/Lambda", "Errors", "FunctionName", aws_lambda_function.outbox_reconciler[0].function_name, { label = "Outbox reconciler errors", stat = "Sum" }]
              ] : [],
              var.deploy_profile_readiness_durable ? [
                ["AWS/Lambda", "Errors", "FunctionName", local.profile_readiness_durable_function_name, { label = "Durable workflow errors", stat = "Sum" }],
                ["AWS/Lambda", "Errors", "FunctionName", aws_lambda_function.profile_readiness_activity[0].function_name, { label = "Workflow activity errors", stat = "Sum" }],
                ["AWS/Lambda", "Errors", "FunctionName", aws_lambda_function.profile_readiness_terminal[0].function_name, { label = "Workflow terminal errors", stat = "Sum" }]
              ] : []
            )
          }
        }
      ] : [],
      var.deploy_applications ? [
        {
          type   = "metric"
          x      = 0
          y      = 20
          width  = 24
          height = 6
          properties = {
            region = data.aws_region.current.region
            title  = "Regional API Gateway requests"
            view   = "timeSeries"
            period = 60
            metrics = [
              ["AWS/ApiGateway", "Count", "ApiId", aws_apigatewayv2_api.gateway[0].id, { label = "Requests", stat = "Sum" }],
              ["AWS/ApiGateway", "4xx", "ApiId", aws_apigatewayv2_api.gateway[0].id, { label = "4xx", stat = "Sum" }],
              ["AWS/ApiGateway", "5xx", "ApiId", aws_apigatewayv2_api.gateway[0].id, { label = "5xx", stat = "Sum" }]
            ]
          }
        }
      ] : []
    )
  })
}

data "aws_iam_policy_document" "gateway_lambda_assume" {
  count = var.deploy_gateway_lambda || var.deploy_public_job_reader ? 1 : 0

  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "public_job_lambda" {
  count                = var.deploy_public_job_reader ? 1 : 0
  name                 = "${var.name}-${var.environment}-public-job-projection"
  assume_role_policy   = data.aws_iam_policy_document.gateway_lambda_assume[0].json
  permissions_boundary = data.aws_iam_policy.workload_boundary.arn
}

resource "aws_iam_role" "public_job_edge" {
  count                = var.deploy_public_job_reader ? 1 : 0
  name                 = "${var.name}-${var.environment}-public-job-reader"
  assume_role_policy   = data.aws_iam_policy_document.gateway_lambda_assume[0].json
  permissions_boundary = data.aws_iam_policy.workload_boundary.arn
}

data "aws_iam_policy_document" "public_job_edge" {
  count = var.deploy_public_job_reader ? 1 : 0

  statement {
    sid       = "WriteOwnedLogs"
    effect    = "Allow"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.application.arn}:*"]
  }
  statement {
    sid       = "InvokeExactPublicProjection"
    effect    = "Allow"
    actions   = ["lambda:InvokeFunction"]
    resources = ["${local.public_job_projection_function_arn}:${var.environment}"]
  }
  statement {
    sid       = "DecryptLambdaEnvironmentAtColdStart"
    effect    = "Allow"
    actions   = ["kms:Decrypt"]
    resources = [local.platform_kms_key_arn]
  }
  statement {
    sid       = "WriteNativeTraces"
    effect    = "Allow"
    actions   = ["xray:PutTelemetryRecords", "xray:PutTraceSegments"]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "public_job_edge" {
  count  = var.deploy_public_job_reader ? 1 : 0
  name   = "public-job-edge-runtime"
  role   = aws_iam_role.public_job_edge[0].id
  policy = data.aws_iam_policy_document.public_job_edge[0].json
}

data "aws_iam_policy_document" "public_job_lambda" {
  count = var.deploy_public_job_reader ? 1 : 0

  statement {
    sid       = "WriteOwnedLogs"
    effect    = "Allow"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.application.arn}:*"]
  }
  statement {
    sid    = "ManageVpcInterfaces"
    effect = "Allow"
    actions = [
      "ec2:AssignPrivateIpAddresses", "ec2:CreateNetworkInterface",
      "ec2:DeleteNetworkInterface", "ec2:DescribeNetworkInterfaces",
      "ec2:DescribeSubnets", "ec2:UnassignPrivateIpAddresses"
    ]
    resources = ["*"]
  }
  statement {
    sid       = "ConnectAsExactPublicJobReader"
    effect    = "Allow"
    actions   = ["rds-db:connect"]
    resources = ["arn:aws:rds-db:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:dbuser:${local.retained_database_resource_id}/ai_job_apply_public_job_reader"]
  }
  statement {
    sid       = "DecryptLambdaEnvironmentAtColdStart"
    effect    = "Allow"
    actions   = ["kms:Decrypt"]
    resources = [local.platform_kms_key_arn]
  }
  statement {
    sid       = "WriteNativeTraces"
    effect    = "Allow"
    actions   = ["xray:PutTelemetryRecords", "xray:PutTraceSegments"]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "public_job_lambda" {
  count  = var.deploy_public_job_reader ? 1 : 0
  name   = "public-job-reader-runtime"
  role   = aws_iam_role.public_job_lambda[0].id
  policy = data.aws_iam_policy_document.public_job_lambda[0].json
}

resource "aws_iam_role_policy" "public_job_lambda_vpc_guard" {
  count = var.deploy_public_job_reader ? 1 : 0
  name  = "public-job-reader-vpc-code-guard"
  role  = aws_iam_role.public_job_lambda[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid    = "DenyFunctionCodeVpcMutation"
      Effect = "Deny"
      Action = [
        "ec2:AssignPrivateIpAddresses",
        "ec2:CreateNetworkInterface",
        "ec2:DeleteNetworkInterface",
        "ec2:DescribeNetworkInterfaces",
        "ec2:DescribeSubnets",
        "ec2:DetachNetworkInterface",
        "ec2:UnassignPrivateIpAddresses"
      ]
      Resource = "*"
      Condition = {
        ArnEquals = { "lambda:SourceFunctionArn" = local.public_job_projection_function_arn }
      }
    }]
  })
}

data "aws_iam_policy_document" "public_job_lambda_kms_code_guard" {
  count = var.deploy_public_job_reader ? 1 : 0

  statement {
    sid       = "DenyFunctionCodeEnvironmentDecrypt"
    effect    = "Deny"
    actions   = ["kms:Decrypt"]
    resources = [local.platform_kms_key_arn]
    condition {
      test     = "ArnEquals"
      variable = "lambda:SourceFunctionArn"
      values   = [local.public_job_projection_function_arn]
    }
  }
}

resource "aws_iam_role_policy" "public_job_lambda_kms_code_guard" {
  count  = var.deploy_public_job_reader ? 1 : 0
  name   = "public-job-reader-kms-code-guard"
  role   = aws_iam_role.public_job_lambda[0].id
  policy = data.aws_iam_policy_document.public_job_lambda_kms_code_guard[0].json
}

data "aws_iam_policy_document" "public_job_edge_kms_code_guard" {
  count = var.deploy_public_job_reader ? 1 : 0

  statement {
    sid       = "DenyFunctionCodeEnvironmentDecrypt"
    effect    = "Deny"
    actions   = ["kms:Decrypt"]
    resources = [local.platform_kms_key_arn]
    condition {
      test     = "ArnEquals"
      variable = "lambda:SourceFunctionArn"
      values   = [local.public_job_function_arn]
    }
  }
}

resource "aws_iam_role_policy" "public_job_edge_kms_code_guard" {
  count  = var.deploy_public_job_reader ? 1 : 0
  name   = "public-job-edge-kms-code-guard"
  role   = aws_iam_role.public_job_edge[0].id
  policy = data.aws_iam_policy_document.public_job_edge_kms_code_guard[0].json
}

resource "aws_iam_role" "gateway_lambda" {
  count                = var.deploy_gateway_lambda ? 1 : 0
  name                 = "${var.name}-${var.environment}-gateway-lambda"
  assume_role_policy   = data.aws_iam_policy_document.gateway_lambda_assume[0].json
  permissions_boundary = data.aws_iam_policy.workload_boundary.arn
}

data "aws_iam_policy_document" "gateway_lambda" {
  count = var.deploy_gateway_lambda ? 1 : 0

  statement {
    sid    = "WriteOwnedLogs"
    effect = "Allow"
    actions = [
      "logs:CreateLogStream",
      "logs:PutLogEvents"
    ]
    resources = ["${aws_cloudwatch_log_group.application.arn}:*"]
  }

  statement {
    sid    = "ManageVpcInterfaces"
    effect = "Allow"
    actions = [
      "ec2:AssignPrivateIpAddresses",
      "ec2:CreateNetworkInterface",
      "ec2:DeleteNetworkInterface",
      "ec2:DescribeNetworkInterfaces",
      "ec2:DescribeSubnets",
      "ec2:UnassignPrivateIpAddresses"
    ]
    resources = ["*"]
  }

  statement {
    sid       = "ReadDatabaseSecret"
    effect    = "Allow"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_secretsmanager_secret.database_url.arn]
  }

  statement {
    sid       = "DecryptDatabaseSecret"
    effect    = "Allow"
    actions   = ["kms:Decrypt"]
    resources = [local.platform_kms_key_arn]
  }

  dynamic "statement" {
    for_each = var.narrative_answers_enabled ? [1] : []
    content {
      sid       = "ReadNarrativeAnswersProviderKey"
      effect    = "Allow"
      actions   = ["secretsmanager:GetSecretValue"]
      resources = [aws_secretsmanager_secret.openai_api_key[0].arn]
    }
  }

  dynamic "statement" {
    for_each = var.choice_answers_enabled ? [1] : []
    content {
      sid       = "ReadChoiceAnswersProviderKey"
      effect    = "Allow"
      actions   = ["secretsmanager:GetSecretValue"]
      resources = [aws_secretsmanager_secret.typesafe_api_key[0].arn]
    }
  }

  statement {
    sid    = "WriteNativeTraces"
    effect = "Allow"
    actions = [
      "xray:PutTelemetryRecords",
      "xray:PutTraceSegments"
    ]
    resources = ["*"]
  }

  dynamic "statement" {
    for_each = var.deploy_serverless_outbox ? [1] : []
    content {
      sid       = "SendIdentifierOnlyOutboxNudges"
      effect    = "Allow"
      actions   = ["sqs:SendMessage"]
      resources = [aws_sqs_queue.events.arn]
    }
  }

  dynamic "statement" {
    for_each = var.deploy_serverless_outbox ? [1] : []
    content {
      sid    = "EncryptIdentifierOnlyOutboxNudges"
      effect = "Allow"
      actions = [
        "kms:Decrypt",
        "kms:GenerateDataKey"
      ]
      resources = [local.platform_kms_key_arn]
    }
  }

  dynamic "statement" {
    for_each = var.deploy_document_intake ? [1] : []
    content {
      sid       = "RegisterExactCandidateDocumentUploads"
      effect    = "Allow"
      actions   = ["s3:PutObject"]
      resources = ["${aws_s3_bucket.candidate_documents[0].arn}/${local.candidate_document_prefix}*"]
    }
  }


  dynamic "statement" {
    for_each = var.candidate_rights_enabled ? [1] : []
    content {
      sid       = "ReadExactCandidateExportVersions"
      effect    = "Allow"
      actions   = ["s3:GetObjectVersion"]
      resources = ["${aws_s3_bucket.candidate_data_exports[0].arn}/${local.candidate_data_export_prefix}*"]
    }
  }

  dynamic "statement" {
    for_each = var.candidate_rights_enabled ? [1] : []
    content {
      sid       = "WriteCandidateDeletionConfirmationJournal"
      effect    = "Allow"
      actions   = ["s3:GetObject", "s3:PutObject", "s3:PutObjectRetention"]
      resources = ["${aws_s3_bucket.candidate_deletion_recovery[0].arn}/${local.candidate_deletion_recovery_prefix}*"]
    }
  }

  dynamic "statement" {
    for_each = var.candidate_rights_enabled ? [1] : []
    content {
      sid       = "EncryptCandidateDeletionConfirmationLocator"
      effect    = "Allow"
      actions   = ["kms:Encrypt"]
      resources = [local.platform_kms_key_arn]
    }
  }

  dynamic "statement" {
    for_each = var.deploy_document_intake ? [1] : []
    content {
      sid       = "EncryptCandidateDocumentUploads"
      effect    = "Allow"
      actions   = ["kms:GenerateDataKey"]
      resources = [local.platform_kms_key_arn]
    }
  }

  dynamic "statement" {
    for_each = local.document_tailoring_invoke_enabled ? [1] : []
    content {
      sid       = "InvokeExactDocumentTailoringRuntime"
      effect    = "Allow"
      actions   = ["lambda:InvokeFunction"]
      resources = [local.document_processor_alias_arn]
    }
  }

  dynamic "statement" {
    for_each = var.restricted_answer_vault_enabled ? [1] : []
    content {
      sid       = "EncryptDecryptRestrictedAnswerVault"
      effect    = "Allow"
      actions   = ["kms:Encrypt", "kms:Decrypt"]
      resources = [aws_kms_key.restricted_answer_vault[0].arn]
    }
  }
}

resource "aws_iam_role_policy" "gateway_lambda" {
  count  = var.deploy_gateway_lambda ? 1 : 0
  name   = "gateway-lambda-runtime"
  role   = aws_iam_role.gateway_lambda[0].id
  policy = data.aws_iam_policy_document.gateway_lambda[0].json
}

resource "aws_security_group" "secrets_endpoint" {
  count       = local.native_resume_reconciliation_configured || local.material_private_configured || local.preparation_configured || local.native_resume_rpc_configured || length(var.native_resume_secret_readers) > 0 || local.audit_retention_deployed || local.job_retention_deployed || local.native_cleanup_deployed || var.deploy_gateway_lambda || var.deploy_serverless_outbox || var.deploy_profile_readiness_durable || local.document_complete_dark_enabled || var.deploy_ingestion_runtime ? 1 : 0
  name_prefix = "${var.name}-${var.environment}-secrets-endpoint-"
  description = "TLS from private application functions to the Secrets Manager endpoint"
  vpc_id      = aws_vpc.this.id

  ingress {
    from_port       = 443
    to_port         = 443
    protocol        = "tcp"
    security_groups = sort(distinct(concat([aws_security_group.application.id], sort(tolist(var.native_resume_secret_security_group_ids)), local.preparation_security_groups, local.material_control_groups, local.material_task_groups)))
  }
  lifecycle {
    precondition {
      condition     = length(setintersection(toset(local.material_task_groups), toset(concat([aws_security_group.application.id], local.preparation_security_groups, local.material_control_groups)))) == 0
      error_message = "Material task security groups must not share SQL-authorized application, preparation or control groups."
    }
  }
}

data "aws_iam_policy_document" "secrets_endpoint" {
  count = local.material_private_configured || local.preparation_configured || length(var.native_resume_secret_readers) > 0 || local.audit_retention_deployed || local.job_retention_deployed || local.native_cleanup_deployed || var.deploy_gateway_lambda || var.deploy_serverless_outbox || var.deploy_profile_readiness_durable || local.document_complete_dark_enabled || var.deploy_ingestion_runtime ? 1 : 0
  dynamic "statement" {
    for_each = local.material_secret_access
    content {
      sid       = "MaterialSecret${statement.key}"
      effect    = "Allow"
      actions   = ["secretsmanager:GetSecretValue"]
      resources = [statement.value.secret]
      principals {
        type        = "*"
        identifiers = ["*"]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:PrincipalArn"
        values   = [statement.value.role]
      }
      dynamic "condition" {
        for_each = statement.value.version == null ? [] : [statement.value.version]
        content {
          test     = "StringEquals"
          variable = "secretsmanager:VersionId"
          values   = [condition.value]
        }
      }
    }
  }
  dynamic "statement" {
    for_each = local.preparation_secrets
    content {
      sid       = "PreparationSecret${statement.key}"
      effect    = "Allow"
      actions   = ["secretsmanager:GetSecretValue"]
      resources = [statement.value.secret]
      principals {
        type        = "*"
        identifiers = ["*"]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:PrincipalArn"
        values   = [statement.value.role]
      }
    }
  }


  dynamic "statement" {
    for_each = var.native_resume_secret_readers
    content {
      sid       = replace(statement.key, "-", "")
      effect    = "Allow"
      actions   = ["secretsmanager:GetSecretValue"]
      resources = [statement.value.secret_arn]
      principals {
        type        = "*"
        identifiers = ["*"]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:PrincipalArn"
        values   = ["arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/${statement.key}"]
      }
      dynamic "condition" {
        for_each = statement.value.version_id == null ? [] : [statement.value.version_id]
        content {
          test     = "StringEquals"
          variable = "secretsmanager:VersionId"
          values   = [condition.value]
        }
      }
    }
  }

  statement {
    sid       = "ExactMigrationExecutionRoleDatabaseSecret"
    effect    = "Allow"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_secretsmanager_secret.database_url.arn]

    # ECS resolves the one-off migration task's database secret before its container starts.
    principals {
      type        = "AWS"
      identifiers = [aws_iam_role.execution.arn]
    }
  }


  dynamic "statement" {
    for_each = var.narrative_answers_enabled && var.deploy_gateway_lambda ? [1] : []
    content {
      sid       = "ExactGatewayNarrativeAnswersProviderKey"
      effect    = "Allow"
      actions   = ["secretsmanager:GetSecretValue"]
      resources = [aws_secretsmanager_secret.openai_api_key[0].arn]
      principals {
        type        = "*"
        identifiers = ["*"]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:PrincipalArn"
        values   = [aws_iam_role.gateway_lambda[0].arn]
      }
    }
  }

  dynamic "statement" {
    for_each = local.d2_ai_review_enabled ? [1] : []
    content {
      sid       = "ExactD2AiReviewProviderKey"
      effect    = "Allow"
      actions   = ["secretsmanager:GetSecretValue"]
      resources = [aws_secretsmanager_secret.openai_api_key[0].arn]
      principals {
        type        = "*"
        identifiers = ["*"]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:PrincipalArn"
        values   = [aws_iam_role.d2_community_scheduled[0].arn]
      }
    }
  }

  dynamic "statement" {
    for_each = var.choice_answers_enabled && var.deploy_gateway_lambda ? [1] : []
    content {
      sid       = "ExactGatewayChoiceAnswersProviderKey"
      effect    = "Allow"
      actions   = ["secretsmanager:GetSecretValue"]
      resources = [aws_secretsmanager_secret.typesafe_api_key[0].arn]
      principals {
        type        = "*"
        identifiers = ["*"]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:PrincipalArn"
        values   = [aws_iam_role.gateway_lambda[0].arn]
      }
    }
  }

  dynamic "statement" {
    for_each = var.candidate_rights_enabled ? [1] : []
    content {
      sid       = "ExactCandidateRightsIdentitySecret"
      effect    = "Allow"
      actions   = ["secretsmanager:GetSecretValue"]
      resources = [aws_secretsmanager_secret.candidate_rights_auth0[0].arn]
      principals {
        type        = "*"
        identifiers = ["*"]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:PrincipalArn"
        values   = [aws_iam_role.profile_readiness_activity[0].arn]
      }
    }
  }

  dynamic "statement" {
    for_each = anytrue([local.audit_retention_deployed, local.job_retention_deployed, local.native_cleanup_deployed, var.deploy_gateway_lambda, var.deploy_serverless_outbox, var.deploy_profile_readiness_durable, var.candidate_deletion_restore_role_enabled, local.document_complete_dark_enabled, var.deploy_ingestion_runtime, local.d2_community_deployed, var.applications_attempt_recovery_enabled]) ? [1] : []
    content {
      sid       = "ExactLambdaRolesDatabaseSecretOnly"
      effect    = "Allow"
      actions   = ["secretsmanager:GetSecretValue"]
      resources = [aws_secretsmanager_secret.database_url.arn]

      # Avoid IAM principal-propagation races while retaining an exact-role endpoint boundary.
      # For an assumed role request, aws:PrincipalArn contains the IAM role ARN, not the session ARN.
      principals {
        type        = "*"
        identifiers = ["*"]
      }

      condition {
        test     = "ArnEquals"
        variable = "aws:PrincipalArn"
        values = compact([
          local.audit_retention_deployed ? aws_iam_role.audit_retention[0].arn : "",
          local.job_retention_deployed ? aws_iam_role.job_retention[0].arn : "",
          local.native_cleanup_deployed ? aws_iam_role.native_cleanup[0].arn : "",
          var.deploy_gateway_lambda ? aws_iam_role.gateway_lambda[0].arn : "",
          var.deploy_serverless_outbox ? aws_iam_role.outbox_starter[0].arn : "",
          var.deploy_serverless_outbox ? aws_iam_role.outbox_reconciler[0].arn : "",
          var.deploy_profile_readiness_durable ? aws_iam_role.profile_readiness_activity[0].arn : "",
          var.candidate_deletion_restore_role_enabled ? local.candidate_deletion_restore_role_arn : "",
          var.deploy_profile_readiness_durable ? aws_iam_role.profile_readiness_terminal[0].arn : "",
          local.document_complete_dark_enabled ? local.document_processor_role_arn : "",
          var.deploy_ingestion_runtime ? aws_iam_role.ingestion_runtime["coordinator"].arn : "",
          var.deploy_ingestion_runtime ? aws_iam_role.ingestion_runtime["starter"].arn : "",
          var.deploy_ingestion_runtime ? aws_iam_role.ingestion_runtime["activity"].arn : "",
          var.deploy_ingestion_runtime ? aws_iam_role.ingestion_runtime["terminal"].arn : "",
          local.d2_community_deployed ? aws_iam_role.d2_community_scheduled[0].arn : "",
          local.d2_community_deployed ? aws_iam_role.d2_trust_signal[0].arn : "",
          var.applications_attempt_recovery_enabled ? aws_iam_role.applications_attempt_recovery[0].arn : ""
        ])
      }
    }
  }
}

resource "aws_vpc_endpoint" "secretsmanager" {
  count = (
    var.private_service_endpoints_enabled && var.persistent_data_plane_enabled && (
      local.material_private_configured || local.preparation_configured || length(var.native_resume_secret_readers) > 0 || local.audit_retention_deployed || local.job_retention_deployed || local.native_cleanup_deployed || var.deploy_gateway_lambda || var.deploy_serverless_outbox || var.deploy_profile_readiness_durable || local.document_complete_dark_enabled || var.deploy_ingestion_runtime || local.d2_community_deployed
    )
  ) ? 1 : 0
  vpc_id              = aws_vpc.this.id
  service_name        = "com.amazonaws.${data.aws_region.current.region}.secretsmanager"
  vpc_endpoint_type   = "Interface"
  private_dns_enabled = true
  subnet_ids          = [aws_subnet.private[0].id]
  security_group_ids  = [aws_security_group.secrets_endpoint[0].id]
  policy              = data.aws_iam_policy_document.secrets_endpoint[0].json

  depends_on = [aws_iam_role.document_processor]
}

locals {
  # Every Gateway setting. Terraform delivers each one either inline or in the settings file
  # (lambda-settings-file.tf).
  gateway_environment_complete = merge(
    {
      NODE_ENV           = "production"
      RELEASE_SHA        = var.gateway_lambda_artifact_sha256
      LOG_LEVEL          = "info"
      DATABASE_SECRET_ID = aws_secretsmanager_secret.database_url.arn
      OIDC_ISSUER        = var.oidc_issuer
      OIDC_AUDIENCE      = var.oidc_audience
    },
    local.gateway_native_material_environment,
    local.legacy_receipt_gateway_environment,
    var.privileged_moderation_audit_enabled ? {
      PRIVILEGED_MODERATION_AUDIT_ENABLED = "true"
    } : {},
    var.deploy_serverless_outbox ? {
      OUTBOX_DISPATCH_TARGET = "lambda_durable"
      OUTBOX_QUEUE_URL       = aws_sqs_queue.events.url
    } : {},
    var.deploy_document_intake ? {
      DOCUMENT_UPLOAD_BUCKET      = aws_s3_bucket.candidate_documents[0].id
      DOCUMENT_UPLOAD_KMS_KEY_ARN = aws_kms_key.platform.arn
    } : {},
    var.candidate_rights_enabled ? {
      CANDIDATE_DATA_EXPORT_BUCKET                 = aws_s3_bucket.candidate_data_exports[0].id
      CANDIDATE_DATA_EXPORT_KMS_KEY_ARN            = aws_kms_key.platform.arn
      CANDIDATE_DELETION_RECOVERY_BUCKET           = aws_s3_bucket.candidate_deletion_recovery[0].id
      OIDC_ID_TOKEN_AUDIENCE                       = var.candidate_rights_id_token_audience
      CANDIDATE_RIGHTS_POLICY_VERSION              = var.candidate_rights_policy_version
      CANDIDATE_RIGHTS_POLICY_SHA256               = var.candidate_rights_policy_sha256
      CANDIDATE_RIGHTS_EXPORT_LIFETIME_SECONDS     = tostring(var.candidate_rights_export_lifetime_seconds)
      CANDIDATE_RIGHTS_DOWNLOAD_GRANT_SECONDS      = tostring(var.candidate_rights_download_grant_seconds)
      CANDIDATE_RIGHTS_BACKUP_RETENTION_DAYS       = tostring(var.candidate_rights_backup_retention_days)
      CANDIDATE_RIGHTS_RECENT_AUTH_MAX_AGE_SECONDS = tostring(var.candidate_rights_recent_auth_max_age_seconds)
      CANDIDATE_RIGHTS_OWNER_INVENTORY             = var.candidate_rights_owner_inventory
      CANDIDATE_RIGHTS_SUBPROCESSOR_INVENTORY      = var.candidate_rights_subprocessor_inventory
    } : {},
    var.notifications_enabled ? { NOTIFICATIONS_ENABLED = "true" } : {},
    var.narrative_answers_enabled ? {
      NARRATIVE_ANSWERS_ENABLED = "true"
      OPENAI_API_KEY_SECRET_ID  = aws_secretsmanager_secret.openai_api_key[0].arn
    } : {},
    var.choice_answers_enabled ? {
      CHOICE_ANSWERS_ENABLED     = "true"
      TYPESAFE_API_KEY_SECRET_ID = aws_secretsmanager_secret.typesafe_api_key[0].arn
    } : {},
    local.d2_policy_endpoint_enabled ? {
      D2_CONTRIBUTION_POLICY_ROUTE_ENABLED = "true"
    } : {},
    local.d2_policy_endpoint_enabled && !local.d2_development_contributions_enabled ? {
      JOB_CONTRIBUTION_CAPABILITY_POLICY_JSON      = var.d2_community_runtime.signed_policy_json
      JOB_CONTRIBUTION_CAPABILITY_PUBLIC_KEYS_JSON = var.d2_community_runtime.signed_public_keys_json
    } : {},
    local.d2_development_contribution_environment,
    local.document_tailoring_invoke_enabled ? {
      DOCUMENT_TAILORING_FUNCTION_ARN = local.document_processor_alias_arn
    } : {},
    local.document_tailoring_invoke_enabled && var.uploaded_resume_attachment_enabled ? {
      UPLOADED_RESUME_ATTACHMENT_ENABLED = "true"
    } : {},
    var.restricted_answer_vault_enabled ? {
      RESTRICTED_ANSWER_VAULT_KMS_KEY_ARN = aws_kms_key.restricted_answer_vault[0].arn
    } : {},
    var.restricted_answer_reuse_enabled ? {
      RESTRICTED_ANSWER_REUSE_ENABLED = "true"
    } : {},
    local.d2_community_enabled ? {
      D2_PRIVATE_CAPTURE_ROUTES_ENABLED   = "true"
      D2_CONTRIBUTION_ROUTES_ENABLED      = tostring(local.d2_community_operational)
      D2_TRUST_REVIEWER_ROUTES_ENABLED    = tostring(local.d2_community_operational)
      UGC_CONTRIBUTION_POLICY_VERSION     = var.d2_community_runtime.ugc_contribution_policy_version
      D2_TRUST_REVIEWER_ASSIGNMENTS_JSON  = var.d2_community_runtime.trust_reviewer_assignments_json
      D2_TRUST_EVIDENCE_ALLOWLIST_JSON    = var.d2_community_runtime.trust_evidence_allowlist_json
      D2_TRUST_POLICY_VERSION             = var.d2_community_runtime.trust_policy_version
      D2_TRUST_APPEAL_WINDOW_MILLISECONDS = tostring(var.d2_community_runtime.trust_appeal_window_milliseconds)
      D2_TRUST_SYSTEM_ACTOR_ID            = var.d2_community_runtime.trust_system_actor_id
    } : {},
    local.d2_community_enabled && local.d2_development_contributions_enabled && var.d2_community_runtime.development_contributor_self_check_enabled ? {
      D2_TRUST_CONTRIBUTOR_SELF_CHECK_ENABLED = "true"
    } : {}
  )
}

resource "aws_lambda_function" "gateway" {
  count                          = var.deploy_gateway_lambda ? 1 : 0
  function_name                  = "${var.name}-${var.environment}-gateway"
  description                    = "Dark-deployed candidate API; API traffic remains on ECS until reviewed cutover"
  role                           = aws_iam_role.gateway_lambda[0].arn
  runtime                        = "nodejs24.x"
  architectures                  = ["x86_64"]
  handler                        = "index.handler"
  memory_size                    = 1024
  timeout                        = 15
  reserved_concurrent_executions = var.gateway_lambda_reserved_concurrency
  publish                        = true
  s3_bucket                      = aws_s3_bucket.artifacts.bucket
  s3_key                         = var.gateway_lambda_artifact_s3_key
  s3_object_version              = var.gateway_lambda_artifact_s3_object_version
  source_code_hash               = var.gateway_lambda_artifact_base64sha256
  layers                         = concat([var.gateway_lambda_extension_layer_arn], aws_lambda_layer_version.gateway_settings[*].arn)
  kms_key_arn                    = aws_kms_key.platform.arn

  environment {
    variables = local.gateway_environment
  }

  vpc_config {
    subnet_ids         = aws_subnet.private[*].id
    security_group_ids = [aws_security_group.application.id]
  }

  tracing_config {
    mode = "Active"
  }

  logging_config {
    log_format            = "JSON"
    application_log_level = "INFO"
    system_log_level      = "WARN"
    log_group             = aws_cloudwatch_log_group.application.name
  }

  lifecycle {
    create_before_destroy = true
    precondition {
      condition     = local.gateway_environment_bytes <= 4096
      error_message = "The Gateway Lambda environment must not exceed 4096 UTF-8 bytes including serialized JSON syntax and escaping. Set lambda_settings_file_enabled, or add the largest structured setting to lambda_settings_file_keys."
    }
  }

  depends_on = [
    aws_iam_role_policy.gateway_lambda,
    aws_iam_role_policy.gateway_native_packet,
    aws_vpc_endpoint.native_preparation_kms,
    aws_vpc_endpoint.secretsmanager
  ]
}

resource "aws_lambda_function" "public_job" {
  count                          = var.deploy_public_job_reader ? 1 : 0
  function_name                  = local.public_job_function_name
  description                    = "Default-off anonymous edge for identifier-only public job projection"
  role                           = aws_iam_role.public_job_edge[0].arn
  runtime                        = "nodejs24.x"
  architectures                  = ["x86_64"]
  handler                        = "index.handler"
  memory_size                    = 512
  timeout                        = 10
  reserved_concurrent_executions = 1
  publish                        = true
  s3_bucket                      = aws_s3_bucket.artifacts.bucket
  s3_key                         = var.public_job_lambda_artifact_s3_key
  s3_object_version              = var.public_job_lambda_artifact_s3_object_version
  source_code_hash               = var.public_job_lambda_artifact_base64sha256
  kms_key_arn                    = aws_kms_key.platform.arn

  environment {
    variables = {
      NODE_ENV                         = "production"
      RELEASE_SHA                      = var.public_job_lambda_artifact_sha256
      LOG_LEVEL                        = "info"
      PUBLIC_JOB_PROJECTION_ARN        = "${local.public_job_projection_function_arn}:${var.environment}"
      PUBLIC_JOB_CACHE_CAPACITY        = "128"
      PUBLIC_JOB_CACHE_TTL_MS          = "15000"
      PUBLIC_JOB_NEGATIVE_CACHE_TTL_MS = "2000"
    }
  }

  tracing_config { mode = "Active" }
  logging_config {
    log_format            = "JSON"
    application_log_level = "INFO"
    system_log_level      = "WARN"
    log_group             = aws_cloudwatch_log_group.application.name
  }
  lifecycle { create_before_destroy = true }
  depends_on = [
    aws_iam_role_policy.public_job_edge,
    aws_iam_role_policy.public_job_edge_kms_code_guard,
    aws_lambda_alias.public_job_projection
  ]
}

resource "aws_lambda_function" "public_job_projection" {
  count                          = var.deploy_public_job_reader ? 1 : 0
  function_name                  = local.public_job_projection_function_name
  description                    = "Private VPC and database projection for current public job detail"
  role                           = aws_iam_role.public_job_lambda[0].arn
  runtime                        = "nodejs24.x"
  architectures                  = ["x86_64"]
  handler                        = "index.projectionHandler"
  memory_size                    = 512
  timeout                        = 8
  reserved_concurrent_executions = 1
  publish                        = true
  s3_bucket                      = aws_s3_bucket.artifacts.bucket
  s3_key                         = var.public_job_projection_artifact_s3_key
  s3_object_version              = var.public_job_projection_artifact_s3_object_version
  source_code_hash               = var.public_job_projection_artifact_base64sha256
  kms_key_arn                    = aws_kms_key.platform.arn

  environment {
    variables = {
      NODE_ENV                         = "production"
      NODE_EXTRA_CA_CERTS              = "/var/runtime/ca-cert.pem"
      RELEASE_SHA                      = var.public_job_projection_artifact_sha256
      LOG_LEVEL                        = "info"
      PUBLIC_JOB_DATABASE_HOST         = local.retained_database_address
      PUBLIC_JOB_DATABASE_PORT         = tostring(local.retained_database_port)
      PUBLIC_JOB_DATABASE_NAME         = local.retained_database_name
      PUBLIC_JOB_DATABASE_USER         = "ai_job_apply_public_job_reader"
      PUBLIC_JOB_CACHE_CAPACITY        = "128"
      PUBLIC_JOB_CACHE_TTL_MS          = "15000"
      PUBLIC_JOB_NEGATIVE_CACHE_TTL_MS = "2000"
    }
  }

  vpc_config {
    subnet_ids         = aws_subnet.private[*].id
    security_group_ids = [aws_security_group.application.id]
  }
  tracing_config { mode = "Active" }
  logging_config {
    log_format            = "JSON"
    application_log_level = "INFO"
    system_log_level      = "WARN"
    log_group             = aws_cloudwatch_log_group.application.name
  }
  lifecycle { create_before_destroy = true }
  depends_on = [
    aws_iam_role_policy.public_job_lambda,
    aws_iam_role_policy.public_job_lambda_vpc_guard,
    aws_iam_role_policy.public_job_lambda_kms_code_guard
  ]
}

resource "aws_lambda_alias" "public_job_projection" {
  count            = var.deploy_public_job_reader ? 1 : 0
  name             = var.environment
  description      = "Reviewed immutable ${var.environment} private public-job projection release"
  function_name    = aws_lambda_function.public_job_projection[0].function_name
  function_version = aws_lambda_function.public_job_projection[0].version
}

resource "aws_lambda_alias" "public_job" {
  count            = var.deploy_public_job_reader ? 1 : 0
  name             = var.environment
  description      = "Reviewed immutable ${var.environment} public-job reader release"
  function_name    = aws_lambda_function.public_job[0].function_name
  function_version = aws_lambda_function.public_job[0].version
}

resource "aws_lambda_permission" "public_job_api" {
  count         = local.public_job_route_enabled ? 1 : 0
  statement_id  = "AllowExactPublicJobRoute"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.public_job[0].function_name
  qualifier     = aws_lambda_alias.public_job[0].name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.gateway[0].execution_arn}/${aws_apigatewayv2_stage.gateway[0].name}/GET/v1/public/jobs/*"
}

resource "aws_cloudwatch_metric_alarm" "public_job_lambda_errors" {
  count               = var.deploy_public_job_reader ? 1 : 0
  alarm_name          = "${var.name}-${var.environment}-public-job-lambda-errors"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "Errors"
  namespace           = "AWS/Lambda"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.operational_alerts.arn]
  ok_actions          = [aws_sns_topic.operational_alerts.arn]
  alarm_description   = "Public job Lambda error; anonymous publication remains review-gated. Runbook: ${local.observability_runbook_url}"
  dimensions          = { FunctionName = aws_lambda_function.public_job[0].function_name }
}

resource "aws_cloudwatch_metric_alarm" "public_job_lambda_throttles" {
  count               = var.deploy_public_job_reader ? 1 : 0
  alarm_name          = "${var.name}-${var.environment}-public-job-lambda-throttles"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "Throttles"
  namespace           = "AWS/Lambda"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.operational_alerts.arn]
  ok_actions          = [aws_sns_topic.operational_alerts.arn]
  alarm_description   = "Public job Lambda reached its one-connection concurrency ceiling. Runbook: ${local.observability_runbook_url}"
  dimensions          = { FunctionName = aws_lambda_function.public_job[0].function_name }
}

resource "aws_cloudwatch_metric_alarm" "public_job_lambda_duration" {
  count               = var.deploy_public_job_reader ? 1 : 0
  alarm_name          = "${var.name}-${var.environment}-public-job-lambda-duration"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 2
  metric_name         = "Duration"
  namespace           = "AWS/Lambda"
  period              = 60
  extended_statistic  = "p95"
  threshold           = 5000
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.operational_alerts.arn]
  ok_actions          = [aws_sns_topic.operational_alerts.arn]
  alarm_description   = "Public job Lambda p95 duration exceeded five seconds. Runbook: ${local.observability_runbook_url}"
  dimensions          = { FunctionName = aws_lambda_function.public_job[0].function_name }
}

resource "aws_cloudwatch_metric_alarm" "public_job_projection_errors" {
  count               = var.deploy_public_job_reader ? 1 : 0
  alarm_name          = "${var.name}-${var.environment}-public-job-projection-errors"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "Errors"
  namespace           = "AWS/Lambda"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.operational_alerts.arn]
  ok_actions          = [aws_sns_topic.operational_alerts.arn]
  alarm_description   = "Private public-job projection error; the edge must return availability failure. Runbook: ${local.observability_runbook_url}"
  dimensions          = { FunctionName = aws_lambda_function.public_job_projection[0].function_name }
}

resource "aws_cloudwatch_metric_alarm" "public_job_projection_throttles" {
  count               = var.deploy_public_job_reader ? 1 : 0
  alarm_name          = "${var.name}-${var.environment}-public-job-projection-throttles"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "Throttles"
  namespace           = "AWS/Lambda"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.operational_alerts.arn]
  ok_actions          = [aws_sns_topic.operational_alerts.arn]
  alarm_description   = "Private public-job projection reached its one-connection concurrency ceiling. Runbook: ${local.observability_runbook_url}"
  dimensions          = { FunctionName = aws_lambda_function.public_job_projection[0].function_name }
}

resource "aws_cloudwatch_metric_alarm" "public_job_projection_duration" {
  count               = var.deploy_public_job_reader ? 1 : 0
  alarm_name          = "${var.name}-${var.environment}-public-job-projection-duration"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 2
  metric_name         = "Duration"
  namespace           = "AWS/Lambda"
  period              = 60
  extended_statistic  = "p95"
  threshold           = 5000
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.operational_alerts.arn]
  ok_actions          = [aws_sns_topic.operational_alerts.arn]
  alarm_description   = "Private public-job projection p95 duration exceeded five seconds. Runbook: ${local.observability_runbook_url}"
  dimensions          = { FunctionName = aws_lambda_function.public_job_projection[0].function_name }
}

resource "aws_cloudwatch_metric_alarm" "public_job_route_4xx" {
  count               = local.public_job_route_enabled ? 1 : 0
  alarm_name          = "${var.name}-${var.environment}-public-job-route-4xx"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 2
  metric_name         = "4xx"
  namespace           = "AWS/ApiGateway"
  period              = 60
  statistic           = "Sum"
  threshold           = 20
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.operational_alerts.arn]
  ok_actions          = [aws_sns_topic.operational_alerts.arn]
  alarm_description   = "Anonymous public-job route 4xx volume, including managed edge throttling, exceeded the prelaunch boundary. Runbook: ${local.observability_runbook_url}"
  dimensions = {
    ApiId = aws_apigatewayv2_api.gateway[0].id
    Stage = aws_apigatewayv2_stage.gateway[0].name
    Route = aws_apigatewayv2_route.public_job[0].route_key
  }
}

resource "aws_cloudwatch_metric_alarm" "public_job_route_5xx" {
  count               = local.public_job_route_enabled ? 1 : 0
  alarm_name          = "${var.name}-${var.environment}-public-job-route-5xx"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "5xx"
  namespace           = "AWS/ApiGateway"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.operational_alerts.arn]
  ok_actions          = [aws_sns_topic.operational_alerts.arn]
  alarm_description   = "Anonymous public-job route emitted an integration 5xx. Runbook: ${local.observability_runbook_url}"
  dimensions = {
    ApiId = aws_apigatewayv2_api.gateway[0].id
    Stage = aws_apigatewayv2_stage.gateway[0].name
    Route = aws_apigatewayv2_route.public_job[0].route_key
  }
}

resource "aws_cloudwatch_metric_alarm" "public_job_sitemap_route_4xx" {
  count               = local.public_job_route_enabled ? 1 : 0
  alarm_name          = "${var.name}-${var.environment}-public-job-sitemap-route-4xx"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 2
  metric_name         = "4xx"
  namespace           = "AWS/ApiGateway"
  period              = 60
  statistic           = "Sum"
  threshold           = 20
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.operational_alerts.arn]
  ok_actions          = [aws_sns_topic.operational_alerts.arn]
  alarm_description   = "Anonymous public-job sitemap 4xx volume exceeded the prelaunch boundary. Runbook: ${local.observability_runbook_url}"
  dimensions = {
    ApiId = aws_apigatewayv2_api.gateway[0].id
    Stage = aws_apigatewayv2_stage.gateway[0].name
    Route = aws_apigatewayv2_route.public_job_sitemap[0].route_key
  }
}

resource "aws_cloudwatch_metric_alarm" "public_job_sitemap_route_5xx" {
  count               = local.public_job_route_enabled ? 1 : 0
  alarm_name          = "${var.name}-${var.environment}-public-job-sitemap-route-5xx"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "5xx"
  namespace           = "AWS/ApiGateway"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.operational_alerts.arn]
  ok_actions          = [aws_sns_topic.operational_alerts.arn]
  alarm_description   = "Anonymous public-job sitemap emitted an integration 5xx. Runbook: ${local.observability_runbook_url}"
  dimensions = {
    ApiId = aws_apigatewayv2_api.gateway[0].id
    Stage = aws_apigatewayv2_stage.gateway[0].name
    Route = aws_apigatewayv2_route.public_job_sitemap[0].route_key
  }
}

resource "aws_lambda_alias" "gateway" {
  count            = var.deploy_gateway_lambda ? 1 : 0
  name             = var.environment
  description      = "Reviewed immutable ${var.environment} gateway release"
  function_name    = aws_lambda_function.gateway[0].function_name
  function_version = aws_lambda_function.gateway[0].version
}

resource "aws_apigatewayv2_authorizer" "gateway" {
  count            = var.deploy_gateway_lambda ? 1 : 0
  api_id           = aws_apigatewayv2_api.gateway[0].id
  name             = "${var.name}-${var.environment}-auth0"
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]

  jwt_configuration {
    audience = [var.oidc_audience]
    issuer   = var.oidc_issuer
  }
}

resource "aws_lambda_permission" "gateway_api" {
  count         = var.deploy_gateway_lambda ? 1 : 0
  statement_id  = "AllowExactHttpApiStage"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.gateway[0].function_name
  qualifier     = aws_lambda_alias.gateway[0].name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.gateway[0].execution_arn}/${aws_apigatewayv2_stage.gateway[0].name}/*"
}

resource "aws_cloudwatch_metric_alarm" "gateway_lambda_errors" {
  count               = var.deploy_gateway_lambda ? 1 : 0
  alarm_name          = "${var.name}-${var.environment}-gateway-lambda-errors"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "Errors"
  namespace           = "AWS/Lambda"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.operational_alerts.arn]
  ok_actions          = [aws_sns_topic.operational_alerts.arn]
  alarm_description   = "The dark/released gateway Lambda emitted an error. Runbook: ${local.observability_runbook_url}"
  dimensions = {
    FunctionName = aws_lambda_function.gateway[0].function_name
  }
}

resource "aws_cloudwatch_metric_alarm" "gateway_lambda_throttles" {
  count               = var.deploy_gateway_lambda ? 1 : 0
  alarm_name          = "${var.name}-${var.environment}-gateway-lambda-throttles"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "Throttles"
  namespace           = "AWS/Lambda"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.operational_alerts.arn]
  ok_actions          = [aws_sns_topic.operational_alerts.arn]
  alarm_description   = "The gateway Lambda reached its RDS-protecting concurrency ceiling. Runbook: ${local.observability_runbook_url}"
  dimensions = {
    FunctionName = aws_lambda_function.gateway[0].function_name
  }
}

resource "aws_cloudwatch_metric_alarm" "gateway_lambda_duration" {
  count               = var.deploy_gateway_lambda ? 1 : 0
  alarm_name          = "${var.name}-${var.environment}-gateway-lambda-duration"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 2
  metric_name         = "Duration"
  namespace           = "AWS/Lambda"
  period              = 60
  extended_statistic  = "p95"
  threshold           = 10000
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.operational_alerts.arn]
  ok_actions          = [aws_sns_topic.operational_alerts.arn]
  alarm_description   = "Gateway Lambda p95 duration exceeded ten seconds. Runbook: ${local.observability_runbook_url}"
  dimensions = {
    FunctionName = aws_lambda_function.gateway[0].function_name
  }
}

resource "aws_iam_role" "outbox_starter" {
  count                = var.deploy_serverless_outbox ? 1 : 0
  name                 = "${var.name}-${var.environment}-outbox-starter"
  assume_role_policy   = data.aws_iam_policy_document.gateway_lambda_assume[0].json
  permissions_boundary = data.aws_iam_policy.workload_boundary.arn
}

resource "aws_iam_role" "outbox_reconciler" {
  count                = var.deploy_serverless_outbox ? 1 : 0
  name                 = "${var.name}-${var.environment}-outbox-reconciler"
  assume_role_policy   = data.aws_iam_policy_document.gateway_lambda_assume[0].json
  permissions_boundary = data.aws_iam_policy.workload_boundary.arn
}

data "aws_iam_policy_document" "outbox_starter" {
  count = var.deploy_serverless_outbox ? 1 : 0

  statement {
    sid       = "WriteOwnedLogs"
    effect    = "Allow"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.application.arn}:*"]
  }

  statement {
    sid    = "ManageVpcInterfaces"
    effect = "Allow"
    actions = [
      "ec2:AssignPrivateIpAddresses",
      "ec2:CreateNetworkInterface",
      "ec2:DeleteNetworkInterface",
      "ec2:DescribeNetworkInterfaces",
      "ec2:DescribeSubnets",
      "ec2:UnassignPrivateIpAddresses"
    ]
    resources = ["*"]
  }

  statement {
    sid       = "ReadDatabaseSecret"
    effect    = "Allow"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_secretsmanager_secret.database_url.arn]
  }

  statement {
    sid       = "DecryptOwnedData"
    effect    = "Allow"
    actions   = ["kms:Decrypt"]
    resources = [local.platform_kms_key_arn]
  }

  statement {
    sid    = "ConsumeOutboxNudges"
    effect = "Allow"
    actions = [
      "sqs:ChangeMessageVisibility",
      "sqs:DeleteMessage",
      "sqs:GetQueueAttributes",
      "sqs:ReceiveMessage"
    ]
    resources = [aws_sqs_queue.events.arn]
  }

  statement {
    sid       = "StartExactDurableWorkflowVersion"
    effect    = "Allow"
    actions   = ["lambda:InvokeFunction"]
    resources = [local.profile_readiness_durable_version_arn]
  }
}

data "aws_iam_policy_document" "outbox_reconciler" {
  count = var.deploy_serverless_outbox ? 1 : 0

  statement {
    sid       = "WriteOwnedLogs"
    effect    = "Allow"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.application.arn}:*"]
  }

  statement {
    sid    = "ManageVpcInterfaces"
    effect = "Allow"
    actions = [
      "ec2:AssignPrivateIpAddresses",
      "ec2:CreateNetworkInterface",
      "ec2:DeleteNetworkInterface",
      "ec2:DescribeNetworkInterfaces",
      "ec2:DescribeSubnets",
      "ec2:UnassignPrivateIpAddresses"
    ]
    resources = ["*"]
  }

  statement {
    sid       = "ReadDatabaseSecret"
    effect    = "Allow"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_secretsmanager_secret.database_url.arn]
  }

  statement {
    sid       = "DecryptOwnedData"
    effect    = "Allow"
    actions   = ["kms:Decrypt"]
    resources = [local.platform_kms_key_arn]
  }

  statement {
    sid       = "SendIdentifierOnlyOutboxNudges"
    effect    = "Allow"
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.events.arn]
  }

  statement {
    sid    = "EncryptIdentifierOnlyOutboxNudges"
    effect = "Allow"
    actions = [
      "kms:Decrypt",
      "kms:GenerateDataKey"
    ]
    resources = [local.platform_kms_key_arn]
  }
}

resource "aws_iam_role_policy" "outbox_starter" {
  count  = var.deploy_serverless_outbox ? 1 : 0
  name   = "outbox-starter-runtime"
  role   = aws_iam_role.outbox_starter[0].id
  policy = data.aws_iam_policy_document.outbox_starter[0].json
}

resource "aws_iam_role_policy" "outbox_reconciler" {
  count  = var.deploy_serverless_outbox ? 1 : 0
  name   = "outbox-reconciler-runtime"
  role   = aws_iam_role.outbox_reconciler[0].id
  policy = data.aws_iam_policy_document.outbox_reconciler[0].json
}

data "aws_iam_policy_document" "outbox_sqs_endpoint" {
  count = local.native_resume_reconciliation_configured || local.preparation_configured || var.deploy_serverless_outbox || local.document_complete_dark_enabled || var.deploy_ingestion_runtime || local.d2_community_deployed ? 1 : 0
  dynamic "statement" {
    for_each = local.native_resume_reconciliation_releases
    content {
      sid       = "ResumeExecutionNotice${statement.key}"
      effect    = "Allow"
      actions   = ["sqs:SendMessage"]
      resources = [statement.value.queue_arn]
      principals {
        type        = "*"
        identifiers = ["*"]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:PrincipalArn"
        values   = ["arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/${var.name}-${var.environment}-resume-observer-r${statement.key}"]
      }
    }
  }
  dynamic "statement" {
    for_each = local.preparation_queue_access
    content {
      sid       = "PreparationQueue${statement.key}"
      effect    = "Allow"
      actions   = statement.value.actions
      resources = statement.value.resources
      principals {
        type        = "*"
        identifiers = ["*"]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:PrincipalArn"
        values   = [statement.value.role]
      }
    }
  }


  dynamic "statement" {
    for_each = var.deploy_serverless_outbox ? [1] : []
    content {
      sid    = "ExactOutboxRolesOnly"
      effect = "Allow"
      actions = [
        "sqs:ChangeMessageVisibility",
        "sqs:DeleteMessage",
        "sqs:GetQueueAttributes",
        "sqs:ReceiveMessage",
        "sqs:SendMessage"
      ]
      resources = [aws_sqs_queue.events.arn]
      principals {
        type        = "*"
        identifiers = ["*"]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:PrincipalArn"
        values = compact([
          aws_iam_role.outbox_starter[0].arn,
          aws_iam_role.outbox_reconciler[0].arn,
          var.deploy_gateway_lambda ? aws_iam_role.gateway_lambda[0].arn : ""
        ])
      }
    }
  }

  dynamic "statement" {
    for_each = local.document_complete_dark_enabled ? [1] : []
    content {
      sid       = "ExactDocumentProcessorQueueOnly"
      effect    = "Allow"
      actions   = ["sqs:ChangeMessageVisibility", "sqs:DeleteMessage", "sqs:GetQueueAttributes", "sqs:ReceiveMessage"]
      resources = [local.document_scan_results_queue_arn]
      principals {
        type        = "AWS"
        identifiers = [local.document_processor_role_arn]
      }
    }
  }

  dynamic "statement" {
    for_each = var.deploy_ingestion_runtime ? [1] : []
    content {
      sid       = "ExactIngestionCoordinatorQueueWrites"
      effect    = "Allow"
      actions   = ["sqs:SendMessage"]
      resources = [aws_sqs_queue.ingestion_dispatch[0].arn]
      principals {
        type        = "AWS"
        identifiers = [aws_iam_role.ingestion_runtime["coordinator"].arn]
      }
    }
  }

  dynamic "statement" {
    for_each = var.deploy_ingestion_runtime ? [1] : []
    content {
      sid    = "ExactIngestionStarterQueueReads"
      effect = "Allow"
      actions = [
        "sqs:ChangeMessageVisibility",
        "sqs:DeleteMessage",
        "sqs:GetQueueAttributes",
        "sqs:ReceiveMessage"
      ]
      resources = [aws_sqs_queue.ingestion_dispatch[0].arn]
      principals {
        type        = "AWS"
        identifiers = [aws_iam_role.ingestion_runtime["starter"].arn]
      }
    }
  }

  dynamic "statement" {
    for_each = local.d2_community_deployed ? [1] : []
    content {
      sid    = "ExactD2TrustSignalRolesOnly"
      effect = "Allow"
      actions = [
        "sqs:ChangeMessageVisibility",
        "sqs:DeleteMessage",
        "sqs:GetQueueAttributes",
        "sqs:ReceiveMessage",
        "sqs:SendMessage"
      ]
      resources = [aws_sqs_queue.d2_trust_signal[0].arn]
      principals {
        type        = "*"
        identifiers = ["*"]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:PrincipalArn"
        values = [
          aws_iam_role.d2_community_scheduled[0].arn,
          aws_iam_role.d2_trust_signal[0].arn
        ]
      }
    }
  }
}

resource "aws_vpc_endpoint" "sqs" {
  count               = var.private_service_endpoints_enabled && ((local.native_resume_reconciliation_configured || local.preparation_configured || var.deploy_serverless_outbox || local.document_complete_dark_enabled || var.deploy_ingestion_runtime || local.d2_community_deployed) && var.persistent_data_plane_enabled) ? 1 : 0
  vpc_id              = aws_vpc.this.id
  service_name        = "com.amazonaws.${data.aws_region.current.region}.sqs"
  vpc_endpoint_type   = "Interface"
  private_dns_enabled = true
  subnet_ids          = [aws_subnet.private[0].id]
  security_group_ids  = [aws_security_group.secrets_endpoint[0].id]
  policy              = data.aws_iam_policy_document.outbox_sqs_endpoint[0].json

  depends_on = [
    aws_iam_role.document_processor,
    aws_sqs_queue.document_scan_results
  ]
}

data "aws_iam_policy_document" "outbox_lambda_endpoint" {
  count = local.material_task_rpc_configured || local.preparation_configured || local.native_resume_rpc_configured || var.deploy_serverless_outbox || local.document_complete_dark_enabled || var.deploy_ingestion_runtime ? 1 : 0
  dynamic "statement" {
    for_each = var.native_material_task_access
    content {
      sid       = "MaterialOwnerRpc${statement.key}"
      effect    = "Allow"
      actions   = ["lambda:InvokeFunction"]
      resources = [statement.value.owner_function_arn]
      principals {
        type        = "*"
        identifiers = ["*"]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:PrincipalArn"
        values   = [local.material_task_roles[statement.key]]
      }
    }
  }
  dynamic "statement" {
    for_each = local.preparation_rpc
    content {
      sid       = "PreparationRpc${statement.key}"
      effect    = "Allow"
      actions   = statement.value.actions
      resources = statement.value.resources
      principals {
        type        = "*"
        identifiers = ["*"]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:PrincipalArn"
        values   = [statement.value.role]
      }
    }
  }


  dynamic "statement" {
    for_each = var.native_resume_dispatch_revisions
    content {
      sid       = "OriginalResumeExecutionMetadata${statement.value}"
      effect    = "Allow"
      actions   = ["lambda:GetDurableExecution"]
      resources = ["arn:aws:lambda:us-east-2:${data.aws_caller_identity.current.account_id}:function:${var.name}-${var.environment}-resume-durable-r${statement.value}:*/durable-execution/*"]
      principals {
        type        = "AWS"
        identifiers = ["*"]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:PrincipalArn"
        values   = ["arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/${var.name}-${var.environment}-resume-observer-r${statement.value}"]
      }
    }
  }

  dynamic "statement" {
    for_each = var.native_resume_task_rpc_bindings
    content {
      sid       = "OriginalResumeTaskRpc${statement.key}"
      effect    = "Allow"
      actions   = ["lambda:InvokeFunction"]
      resources = [statement.value.owner_function_arn, statement.value.source_function_arn]
      principals {
        type        = "*"
        identifiers = ["*"]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:PrincipalArn"
        values   = ["arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/${var.name}-${var.environment}-native-resume-r${statement.key}-task"]
      }
    }
  }
  dynamic "statement" {
    for_each = var.native_resume_dispatch_revisions
    content {
      sid       = "OriginalResumeDispatch${statement.value}"
      effect    = "Allow"
      actions   = ["lambda:InvokeFunction"]
      resources = ["arn:aws:lambda:us-east-2:${data.aws_caller_identity.current.account_id}:function:${var.name}-${var.environment}-resume-durable-r${statement.value}:*"]
      principals {
        type        = "*"
        identifiers = ["*"]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:PrincipalArn"
        values   = ["arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/${var.name}-${var.environment}-resume-dispatch-r${statement.value}"]
      }
    }
  }

  dynamic "statement" {
    for_each = var.deploy_serverless_outbox ? [1] : []
    content {
      sid       = "StarterInvokesExactDurableVersionOnly"
      effect    = "Allow"
      actions   = ["lambda:InvokeFunction"]
      resources = [local.profile_readiness_durable_version_arn]
      principals {
        type        = "*"
        identifiers = ["*"]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:PrincipalArn"
        values   = [aws_iam_role.outbox_starter[0].arn]
      }
    }
  }

  dynamic "statement" {
    for_each = local.document_complete_dark_enabled ? [1] : []
    content {
      sid       = "CoordinatorInvokesExactParserVersionOnly"
      effect    = "Allow"
      actions   = ["lambda:InvokeFunction"]
      resources = [var.document_parser_invocation_qualified_arn]
      principals {
        type        = "AWS"
        identifiers = [local.document_processor_role_arn]
      }
    }
  }

  dynamic "statement" {
    for_each = var.deploy_ingestion_runtime ? [1] : []
    content {
      sid       = "IngestionStarterInvokesDurableVersionsOnly"
      effect    = "Allow"
      actions   = ["lambda:InvokeFunction"]
      resources = ["${local.ingestion_durable_arn}:*"]
      principals {
        type        = "AWS"
        identifiers = [aws_iam_role.ingestion_runtime["starter"].arn]
      }
    }
  }

  dynamic "statement" {
    for_each = local.document_tailoring_invoke_enabled ? [1] : []
    content {
      sid       = "GatewayInvokesExactDocumentProcessorAlias"
      effect    = "Allow"
      actions   = ["lambda:InvokeFunction"]
      resources = [local.document_processor_alias_arn]
      principals {
        type        = "AWS"
        identifiers = [aws_iam_role.gateway_lambda[0].arn]
      }
    }
  }

  dynamic "statement" {
    for_each = var.deploy_ingestion_runtime ? [1] : []
    content {
      sid       = "IngestionCoordinatorReadsDurableMetadataOnly"
      effect    = "Allow"
      actions   = ["lambda:GetDurableExecution"]
      resources = ["${local.ingestion_durable_arn}:*/durable-execution/*"]
      principals {
        type        = "AWS"
        identifiers = [aws_iam_role.ingestion_runtime["coordinator"].arn]
      }
    }
  }
}

resource "aws_vpc_endpoint" "lambda" {
  count               = var.private_service_endpoints_enabled && ((local.material_task_rpc_configured || local.preparation_configured || local.native_resume_rpc_configured || var.deploy_serverless_outbox || local.document_complete_dark_enabled || var.deploy_ingestion_runtime) && var.persistent_data_plane_enabled) ? 1 : 0
  vpc_id              = aws_vpc.this.id
  service_name        = "com.amazonaws.${data.aws_region.current.region}.lambda"
  vpc_endpoint_type   = "Interface"
  private_dns_enabled = true
  subnet_ids          = [aws_subnet.private[0].id]
  security_group_ids  = [aws_security_group.secrets_endpoint[0].id]
  policy              = data.aws_iam_policy_document.outbox_lambda_endpoint[0].json

  depends_on = [
    aws_iam_role.document_processor,
    aws_lambda_function.document_parser
  ]
}

data "aws_iam_policy_document" "document_sts_endpoint" {
  count = local.document_complete_dark_enabled ? 1 : 0

  dynamic "statement" {
    for_each = var.native_resume_task_rpc_bindings
    content {
      sid       = "OriginalResumeTaskIdentity${statement.key}"
      effect    = "Allow"
      actions   = ["sts:GetCallerIdentity"]
      resources = ["*"]
      principals {
        type        = "*"
        identifiers = ["*"]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:PrincipalArn"
        values   = ["arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/${var.name}-${var.environment}-native-resume-r${statement.key}-task"]
      }
    }
  }

  dynamic "statement" {
    for_each = local.material_task_roles
    content {
      sid       = "OriginalMaterialTaskIdentity${statement.key}"
      effect    = "Allow"
      actions   = ["sts:GetCallerIdentity"]
      resources = ["*"]
      principals {
        type        = "*"
        identifiers = ["*"]
      }
      condition {
        test     = "ArnEquals"
        variable = "aws:PrincipalArn"
        values   = [statement.value]
      }
    }
  }

  statement {
    sid       = "CoordinatorAssumesExactDocumentObjectRoleOnly"
    effect    = "Allow"
    actions   = ["sts:AssumeRole"]
    resources = [local.document_parser_object_access_role_arn]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "ArnEquals"
      variable = "aws:PrincipalArn"
      values   = [local.document_processor_role_arn]
    }
  }
}

resource "aws_vpc_endpoint" "sts" {
  count               = var.private_service_endpoints_enabled && (local.document_complete_dark_enabled && var.persistent_data_plane_enabled) ? 1 : 0
  vpc_id              = aws_vpc.this.id
  service_name        = "com.amazonaws.${data.aws_region.current.region}.sts"
  vpc_endpoint_type   = "Interface"
  private_dns_enabled = true
  subnet_ids          = [aws_subnet.private[0].id]
  security_group_ids  = [aws_security_group.secrets_endpoint[0].id]
  policy              = data.aws_iam_policy_document.document_sts_endpoint[0].json

  depends_on = [
    aws_iam_role.document_processor,
    aws_iam_role.document_parser_object_access
  ]
}

resource "aws_lambda_function" "outbox_starter" {
  count                          = var.deploy_serverless_outbox ? 1 : 0
  function_name                  = "${var.name}-${var.environment}-outbox-starter"
  description                    = "Disabled dark SQS boundary for deterministic durable-workflow starts"
  role                           = aws_iam_role.outbox_starter[0].arn
  runtime                        = "nodejs24.x"
  architectures                  = ["x86_64"]
  handler                        = "index.starter"
  memory_size                    = 512
  timeout                        = 20
  reserved_concurrent_executions = 1
  publish                        = true
  s3_bucket                      = aws_s3_bucket.artifacts.bucket
  s3_key                         = var.workflow_ingress_artifact_s3_key
  s3_object_version              = var.workflow_ingress_artifact_s3_object_version
  source_code_hash               = var.workflow_ingress_artifact_base64sha256
  layers                         = [var.workflow_ingress_lambda_extension_layer_arn]
  kms_key_arn                    = aws_kms_key.platform.arn

  environment {
    variables = {
      NODE_ENV             = "production"
      RELEASE_SHA          = var.workflow_ingress_artifact_sha256
      DATABASE_SECRET_ID   = aws_secretsmanager_secret.database_url.arn
      DURABLE_FUNCTION_ARN = local.profile_readiness_durable_version_arn
    }
  }

  vpc_config {
    subnet_ids         = aws_subnet.private[*].id
    security_group_ids = [aws_security_group.application.id]
  }

  tracing_config { mode = "Active" }

  logging_config {
    log_format            = "JSON"
    application_log_level = "INFO"
    system_log_level      = "WARN"
    log_group             = aws_cloudwatch_log_group.application.name
  }

  depends_on = [
    aws_iam_role_policy.outbox_starter,
    aws_vpc_endpoint.secretsmanager,
    aws_vpc_endpoint.lambda
  ]
}

resource "aws_lambda_alias" "outbox_starter" {
  count            = var.deploy_serverless_outbox ? 1 : 0
  name             = var.environment
  description      = "Reviewed immutable ${var.environment} outbox-starter release"
  function_name    = aws_lambda_function.outbox_starter[0].function_name
  function_version = aws_lambda_function.outbox_starter[0].version
}

resource "aws_lambda_function" "outbox_reconciler" {
  count                          = var.deploy_serverless_outbox ? 1 : 0
  function_name                  = "${var.name}-${var.environment}-outbox-reconciler"
  description                    = "Disabled dark bounded reconciler for missing SQS outbox nudges"
  role                           = aws_iam_role.outbox_reconciler[0].arn
  runtime                        = "nodejs24.x"
  architectures                  = ["x86_64"]
  handler                        = "index.reconcile"
  memory_size                    = 512
  timeout                        = 30
  reserved_concurrent_executions = 1
  publish                        = true
  s3_bucket                      = aws_s3_bucket.artifacts.bucket
  s3_key                         = var.workflow_ingress_artifact_s3_key
  s3_object_version              = var.workflow_ingress_artifact_s3_object_version
  source_code_hash               = var.workflow_ingress_artifact_base64sha256
  layers                         = [var.workflow_ingress_lambda_extension_layer_arn]
  kms_key_arn                    = aws_kms_key.platform.arn

  environment {
    variables = {
      NODE_ENV           = "production"
      RELEASE_SHA        = var.workflow_ingress_artifact_sha256
      DATABASE_SECRET_ID = aws_secretsmanager_secret.database_url.arn
      OUTBOX_QUEUE_URL   = aws_sqs_queue.events.url
    }
  }

  vpc_config {
    subnet_ids         = aws_subnet.private[*].id
    security_group_ids = [aws_security_group.application.id]
  }

  tracing_config { mode = "Active" }

  logging_config {
    log_format            = "JSON"
    application_log_level = "INFO"
    system_log_level      = "WARN"
    log_group             = aws_cloudwatch_log_group.application.name
  }

  depends_on = [
    aws_iam_role_policy.outbox_reconciler,
    aws_vpc_endpoint.secretsmanager,
    aws_vpc_endpoint.sqs
  ]
}

resource "aws_lambda_alias" "outbox_reconciler" {
  count            = var.deploy_serverless_outbox ? 1 : 0
  name             = var.environment
  description      = "Reviewed immutable ${var.environment} outbox-reconciler release"
  function_name    = aws_lambda_function.outbox_reconciler[0].function_name
  function_version = aws_lambda_function.outbox_reconciler[0].version
}

resource "aws_lambda_event_source_mapping" "outbox_starter" {
  count                              = var.deploy_serverless_outbox ? 1 : 0
  event_source_arn                   = aws_sqs_queue.events.arn
  function_name                      = aws_lambda_alias.outbox_starter[0].arn
  enabled                            = var.serverless_runtime_enabled && !var.outbox_starts_paused
  batch_size                         = 5
  maximum_batching_window_in_seconds = 0
  function_response_types            = ["ReportBatchItemFailures"]

  depends_on = [aws_iam_role_policy.outbox_starter]
}

resource "aws_cloudwatch_event_rule" "outbox_reconciler" {
  count               = var.deploy_serverless_outbox ? 1 : 0
  name                = "${var.name}-${var.environment}-outbox-reconciler"
  description         = "Disabled until the reviewed Lambda durable cutover"
  schedule_expression = "rate(1 minute)"
  state               = var.serverless_runtime_enabled ? "ENABLED" : "DISABLED"
}

resource "aws_cloudwatch_event_target" "outbox_reconciler" {
  count     = var.deploy_serverless_outbox ? 1 : 0
  rule      = aws_cloudwatch_event_rule.outbox_reconciler[0].name
  target_id = "outbox-reconciler"
  arn       = aws_lambda_alias.outbox_reconciler[0].arn
}

resource "aws_lambda_permission" "outbox_reconciler_schedule" {
  count         = var.deploy_serverless_outbox ? 1 : 0
  statement_id  = "AllowExactReconcilerSchedule"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.outbox_reconciler[0].function_name
  qualifier     = aws_lambda_alias.outbox_reconciler[0].name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.outbox_reconciler[0].arn
}

resource "aws_cloudwatch_metric_alarm" "outbox_starter_errors" {
  count               = var.deploy_serverless_outbox ? 1 : 0
  alarm_name          = "${var.name}-${var.environment}-outbox-starter-errors"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "Errors"
  namespace           = "AWS/Lambda"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.operational_alerts.arn]
  ok_actions          = [aws_sns_topic.operational_alerts.arn]
  alarm_description   = "The outbox starter Lambda emitted an invocation error. Runbook: ${local.observability_runbook_url}"
  dimensions          = { FunctionName = aws_lambda_function.outbox_starter[0].function_name }
}

resource "aws_cloudwatch_metric_alarm" "outbox_starter_throttles" {
  count               = var.deploy_serverless_outbox ? 1 : 0
  alarm_name          = "${var.name}-${var.environment}-outbox-starter-throttles"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "Throttles"
  namespace           = "AWS/Lambda"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.operational_alerts.arn]
  ok_actions          = [aws_sns_topic.operational_alerts.arn]
  alarm_description   = "The outbox starter reached its one-connection concurrency ceiling. Runbook: ${local.observability_runbook_url}"
  dimensions          = { FunctionName = aws_lambda_function.outbox_starter[0].function_name }
}

resource "aws_cloudwatch_metric_alarm" "outbox_reconciler_errors" {
  count               = var.deploy_serverless_outbox ? 1 : 0
  alarm_name          = "${var.name}-${var.environment}-outbox-reconciler-errors"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "Errors"
  namespace           = "AWS/Lambda"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.operational_alerts.arn]
  ok_actions          = [aws_sns_topic.operational_alerts.arn]
  alarm_description   = "The scheduled outbox reconciler Lambda emitted an error. Runbook: ${local.observability_runbook_url}"
  dimensions          = { FunctionName = aws_lambda_function.outbox_reconciler[0].function_name }
}
