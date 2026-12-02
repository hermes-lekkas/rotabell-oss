#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
set -euo pipefail

project=${ROTABELL_GCP_PROJECT:?Set ROTABELL_GCP_PROJECT}
account=${ROTABELL_GCP_BILLING_ACCOUNT:?Set ROTABELL_GCP_BILLING_ACCOUNT}
name=${ROTABELL_GCP_BUDGET_NAME:-Rotabell sandbox trial spend}
number=$(gcloud projects describe "$project" --format='value(projectNumber)')
budgets=$(gcloud billing budgets list --project "$project" --billing-account "$account" --format=json)
if python3 -c 'import json,sys; sys.exit(not any(b.get("displayName")==sys.argv[1] for b in json.load(sys.stdin)))' "$name" <<< "$budgets"; then
  printf 'The named budget already exists. Review its project scope and thresholds in Cloud Billing.\n'
  exit 0
fi
gcloud billing budgets create --project "$project" --billing-account "$account" --display-name "$name" \
  --budget-amount=250EUR --calendar-period=month --filter-projects="projects/$number" \
  --credit-types-treatment=exclude-all-credits --threshold-rule=percent=0.2 --threshold-rule=percent=0.6 --threshold-rule=percent=1.0
