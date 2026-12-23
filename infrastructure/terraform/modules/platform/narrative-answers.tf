# Narrative answers (ADR-057): short free-text answers drafted by a model for the candidate's own
# browser. Dark by default. The provider key is an operator-populated secret that Terraform never
# holds; the Gateway reads it through the Lambda secrets extension over the private endpoint.
# AI review of shared jobs (ADR-066) uses the same key from the scheduled D2 function. The secret
# follows that switch alone, not the runtime's activation, so a shutdown does not delete the key.
locals {
  openai_api_key_required = var.narrative_answers_enabled || var.d2_community_runtime.ai_review_enabled
}

resource "aws_secretsmanager_secret" "openai_api_key" {
  count                   = local.openai_api_key_required ? 1 : 0
  name                    = "${var.name}/${var.environment}/narrative-answers/openai-api-key"
  description             = "Operator-populated OpenAI API key (plain string) for narrative answers; never committed"
  kms_key_id              = aws_kms_key.platform.arn
  recovery_window_in_days = 7
}
