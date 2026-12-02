#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
set -euo pipefail

project=${ROTABELL_GCP_PROJECT:?Set ROTABELL_GCP_PROJECT to the billing-verified project}
account=${ROTABELL_GCP_BILLING_ACCOUNT:?Set ROTABELL_GCP_BILLING_ACCOUNT to the intended billing account}
region=${ROTABELL_GCP_REGION:-europe-west1}
service=${ROTABELL_GCP_SERVICE:-rotabell}
database=${ROTABELL_GCP_DATABASE:-rotabell}
instance=${ROTABELL_GCP_SQL_INSTANCE:-rotabell-postgres}
sql_user=rotabell
repo=rotabell
identity="$service@$project.iam.gserviceaccount.com"
connection="$project:$region:$instance"
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
build=${ROTABELL_GCP_BUILD_TAG:-$(git -C "$root" rev-parse --short HEAD)}
image="$region-docker.pkg.dev/$project/$repo/app:$build"
gcp() { gcloud --quiet --project "$project" "$@"; }

billing=$(gcp billing projects describe "$project" --format='value(billingAccountName,billingEnabled)')
read -r linked enabled <<< "$billing"
[[ "$linked" = "billingAccounts/$account" && "${enabled,,}" = true ]] || {
  printf 'The project is not enabled on the expected billing account.\n' >&2
  exit 1
}
number=$(gcp projects describe "$project" --format='value(projectNumber)')
origin=${ROTABELL_PUBLIC_URL:-https://$service-$number.$region.run.app}
[[ "$origin" =~ ^https://[a-zA-Z0-9.-]+(:[0-9]+)?/?$ ]] || { printf 'ROTABELL_PUBLIC_URL must be an HTTPS origin.\n' >&2; exit 1; }
access=(--no-allow-unauthenticated)
if [[ ${ROTABELL_PUBLIC_INGRESS:-false} = true ]]; then
  for setting in ROTABELL_SIGNUP_SMTP_FROM ROTABELL_POLAR_ORGANIZATION_ID ROTABELL_POLAR_TEAM_MONTH ROTABELL_POLAR_TEAM_YEAR ROTABELL_POLAR_PRO_MONTH ROTABELL_POLAR_PRO_YEAR; do
    [[ -n ${!setting:-} ]] || { printf 'Set %s before opening hosted registration and checkout.\n' "$setting" >&2; exit 1; }
  done
  [[ ${ROTABELL_POLAR_ENVIRONMENT:-sandbox} = production ]] || {
    printf 'Public billing requires the verified Polar production environment.\n' >&2
    exit 1
  }
  for secret in "$service-signup-smtp-url" "$service-polar-access-token" "$service-polar-webhook-secret"; do
    gcp secrets describe "$secret" >/dev/null
  done
  access=(--allow-unauthenticated)
fi

gcp services enable run.googleapis.com sqladmin.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com cloudbuild.googleapis.com logging.googleapis.com
exclusion_name="$service-redact-sensitive-urls"
exclusion_filter="resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"$service\" AND logName=\"projects/$project/logs/run.googleapis.com%2Frequests\" AND (httpRequest.requestUrl =~ \"/api/v1/integrations/[^/]+/events\" OR httpRequest.requestUrl =~ \"/notification-action\")"
if gcp logging sinks describe _Default --format='value(exclusions[].name)' | tr ';' '\n' | grep -Fxq "$exclusion_name"; then
  gcp logging sinks update _Default --update-exclusion="name=$exclusion_name,description=Exclude Cloud Run request logs carrying webhook keys or signed action tokens,filter=$exclusion_filter" >/dev/null
else
  gcp logging sinks update _Default --add-exclusion="name=$exclusion_name,description=Exclude Cloud Run request logs carrying webhook keys or signed action tokens,filter=$exclusion_filter" >/dev/null
fi
if ! gcp iam service-accounts describe "$identity" >/dev/null 2>&1; then
  gcp iam service-accounts create "$service" --display-name='Rotabell application'
fi
gcp projects add-iam-policy-binding "$project" --member="serviceAccount:$identity" --role=roles/cloudsql.client --condition=None >/dev/null
if ! gcp artifacts repositories describe "$repo" --location "$region" >/dev/null 2>&1; then
  gcp artifacts repositories create "$repo" --repository-format=docker --location "$region"
fi
if ! gcp sql instances describe "$instance" >/dev/null 2>&1; then
  gcp sql instances create "$instance" --region "$region" --database-version=POSTGRES_17 --edition=ENTERPRISE \
    --availability-type=zonal --tier=db-f1-micro --storage-size=10 --no-storage-auto-increase --assign-ip
fi
if ! gcp sql databases describe "$database" --instance "$instance" >/dev/null 2>&1; then
  gcp sql databases create "$database" --instance "$instance"
fi

password_secret="$service-db-password"
action_secret="$service-action-signing"
for name in "$password_secret" "$action_secret"; do
  if ! gcp secrets describe "$name" >/dev/null 2>&1; then
    openssl rand -hex 32 | tr -d '\n' | gcp secrets create "$name" --replication-policy=automatic --data-file=-
  fi
done
if [[ -z $(gcp sql users list --instance "$instance" --filter="name=$sql_user" --format='value(name)') ]]; then
  (
    umask 077
    flags=$(mktemp)
    trap 'rm -- "$flags"' EXIT
    gcp secrets versions access latest --secret "$password_secret" \
      | python3 -c 'import json,sys; json.dump({"--password":sys.stdin.read()},sys.stdout)' > "$flags"
    gcp sql users create "$sql_user" --instance "$instance" --flags-file="$flags"
  )
fi

secret_refs=("PGPASSWORD=$password_secret:latest" "ROTABELL_ACTION_SECRET=$action_secret:latest")
for setting in ROTABELL_SIGNUP_SMTP_URL ROTABELL_SMTP_URL ROTABELL_POLAR_ACCESS_TOKEN ROTABELL_POLAR_WEBHOOK_SECRET ROTABELL_TELEGRAM_BOT_TOKEN ROTABELL_VAPID_PRIVATE_KEY ROTABELL_TWILIO_AUTH_TOKEN; do
  suffix=${setting#ROTABELL_}
  name="$service-${suffix,,}"
  name=${name//_/-}
  if gcp secrets describe "$name" >/dev/null 2>&1; then secret_refs+=("$setting=$name:latest"); fi
done
for ref in "${secret_refs[@]}"; do
  name=${ref#*=}
  gcp secrets add-iam-policy-binding "${name%:*}" --member="serviceAccount:$identity" --role=roles/secretmanager.secretAccessor >/dev/null
done
settings=("PGHOST=/cloudsql/$connection" "PGPORT=5432" "PGUSER=$sql_user" "PGDATABASE=$database" "ROTABELL_PUBLIC_URL=$origin"
  "ROTABELL_HOSTED=true" "ROTABELL_TICK_INTERVAL_MS=1000" "ROTABELL_POLAR_ENVIRONMENT=${ROTABELL_POLAR_ENVIRONMENT:-sandbox}")
for setting in ROTABELL_SIGNUP_SMTP_FROM ROTABELL_SMTP_FROM ROTABELL_SIGNUP_EMAILS_PER_HOUR ROTABELL_POLAR_ORGANIZATION_ID ROTABELL_POLAR_TEAM_MONTH ROTABELL_POLAR_TEAM_YEAR ROTABELL_POLAR_PRO_MONTH ROTABELL_POLAR_PRO_YEAR ROTABELL_POLAR_TOPUP_500 ROTABELL_POLAR_TOPUP_2000 ROTABELL_VAPID_SUBJECT ROTABELL_VAPID_PUBLIC_KEY ROTABELL_TWILIO_ACCOUNT_SID ROTABELL_TWILIO_FROM_NUMBER ROTABELL_TWILIO_DAILY_LIMIT ROTABELL_TWILIO_MONTHLY_ALERT_EUR ROTABELL_OPERATOR_ALERT_EMAIL; do
  if [[ -n ${!setting:-} ]]; then settings+=("$setting=${!setting}"); fi
done

gcp builds submit "$root" --region "$region" --tag "$image" --ignore-file "$root/.gcloudignore"
gcp run deploy "$service" --image "$image" --region "$region" --service-account "$identity" --port=3000 \
  --cpu=1 --memory=512Mi --min=1 --max=1 --no-cpu-throttling --execution-environment=gen2 \
  --default-url --ingress=all \
  --set-cloudsql-instances="$connection" --startup-probe='httpGet.path=/healthz,periodSeconds=5,timeoutSeconds=3,failureThreshold=20' \
  --update-env-vars="$(IFS=,; printf '%s' "${settings[*]}")" --update-secrets="$(IFS=,; printf '%s' "${secret_refs[*]}")" "${access[@]}"
