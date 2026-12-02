<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Generic webhooks from Home Assistant and n8n

Provision a key by posting `{"name":"Automation","provider":"generic"}` to `/api/v1/admin/organizations/{orgId}/services/{serviceId}/integrations` with the admin bearer token. Append the returned `path` to your Rotabell base URL. Store that full URL as a secret in the caller and send `POST` requests with `Content-Type: application/json`.

```json
{
  "eventId": "freezer-offline-2026-12-01T10:00:00Z",
  "dedupKey": "freezer-offline",
  "title": "Freezer sensor is offline",
  "kind": "triggered",
  "occurredAt": "2026-12-01T10:00:00Z"
}
```

For a recovery, send `"kind":"resolved"`, retain the `dedupKey`, and use the recovery's event ID and time. Retries reuse their original event ID and timestamp. Keep sender clocks synchronized. Rotabell returns `400` for event timestamps more than five minutes ahead. A `202` response contains the processing disposition. Each integration key has 120 credits per minute. A generic request uses one credit. A `429` response includes `Retry-After`.

## Home Assistant

Put the webhook URL in `secrets.yaml` under `rotabell_webhook_url`. Have the automation supply `event_id`, `occurred_at`, and `kind` from the state transition.

```yaml
rest_command:
  rotabell_freezer_event:
    url: !secret rotabell_webhook_url
    method: POST
    content_type: application/json
    payload: >-
      {{ {"eventId": event_id, "dedupKey": "freezer-offline",
          "title": "Freezer sensor is offline", "kind": kind,
          "occurredAt": occurred_at} | to_json }}
```

## n8n

Use the HTTP Request node with method `POST`, the webhook URL, and a JSON body. Read the upstream fields so a workflow retry reuses the same event.

| JSON field | n8n expression |
| --- | --- |
| `eventId` | `{{ $json.eventId }}` |
| `dedupKey` | `{{ $json.alertKey }}` |
| `title` | `{{ $json.summary }}` |
| `kind` | `{{ $json.resolved ? "resolved" : "triggered" }}` |
| `occurredAt` | `{{ $json.occurredAt }}` |
