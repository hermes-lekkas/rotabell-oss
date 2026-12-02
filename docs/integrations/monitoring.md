<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Monitoring webhooks

In **Services**, select a service, create a webhook key using the provider's payload format, and copy the URL. Store it as a secret. The status-change payload determines which incidents trigger or resolve.

Grouped Alertmanager and Grafana webhooks use one credit per ten normalized alerts, rounded up, with a minimum of one credit per request. Each key has 120 credits per minute. A batch that would exceed the available credits returns `429` before creating incidents. Keep sender clocks synchronized with Rotabell. A batch with an event timestamp more than five minutes ahead returns `400`.

## Uptime Kuma

1. Create a **Webhook** notification in Uptime Kuma.
2. Paste the Rotabell URL into **Post URL** and choose `POST` and `application/json`. Leave the standard body format selected.
3. Attach that notification to the monitor. Verify it by causing a deliberate state change on a test monitor and checking the incident and its notification log.

Rotabell correlates Down and Up events with the same monitor ID. [Uptime Kuma webhook provider](https://github.com/louislam/uptime-kuma/blob/2.5.12/server/notification-providers/webhook.js)

## Grafana Alerting

1. Create a **Webhook** contact point and set its URL to the Grafana key from Rotabell.
2. Use the default JSON payload and leave resolved notifications enabled.
3. Assign the contact point in your notification policy. Test a firing and a resolved alert and verify connection to the same incident.

Rotabell uses each alert's status and fingerprint within the group. [Grafana webhook documentation](https://grafana.com/docs/grafana/latest/alerting/configure-notifications/manage-contact-points/integrations/webhook-notifier/)

## Prometheus Alertmanager

Create an Alertmanager key and write its full URL to a private file that Alertmanager can read. Add a receiver and route for the alerts you want to page.

```yaml
route:
  receiver: rotabell
  group_by: [alertname, instance]
receivers:
  - name: rotabell
    webhook_configs:
      - url_file: /path/to/rotabell-url
        send_resolved: true
```

Validate the file with `amtool check-config` and reload Alertmanager. Trigger a test rule, then confirm the incident resolves when that rule resolves. Rotabell accepts up to 500 alerts per grouped payload. [Alertmanager webhook configuration](https://prometheus.io/docs/alerting/latest/configuration/#webhook_config)
