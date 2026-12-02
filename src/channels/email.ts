// SPDX-License-Identifier: AGPL-3.0-only

import { createHash } from "node:crypto";
import nodemailer from "nodemailer";
import type { SendMailOptions } from "nodemailer";
import { z } from "zod";
import type { ActionLinks } from "../api/notification-actions.js";
import type { DeliveryChannel } from "../engine/delivery.js";
import { invalidDestination, text } from "./http.js";

const address = z.email();
type Sender = (message: SendMailOptions) => Promise<{ accepted: unknown[]; messageId?: string }>;

export function connectSmtp(connection: string): Sender {
  const url = URL.parse(connection);
  if (!url || !["smtp:", "smtps:"].includes(url.protocol) || !url.hostname) {
    throw new Error("ROTABELL_SMTP_URL must use smtp:// or smtps://");
  }
  const secure = url.protocol === "smtps:";
  const transport = nodemailer.createTransport({
    host: url.hostname, port: url.port ? Number(url.port) : secure ? 465 : 587, secure, requireTLS: !secure,
    auth: url.username ? { user: decodeURIComponent(url.username), pass: decodeURIComponent(url.password) } : undefined,
    connectionTimeout: 8_000, greetingTimeout: 8_000, socketTimeout: 8_000,
    disableFileAccess: true, disableUrlAccess: true,
  });
  return (message) => transport.sendMail(message);
}

export function emailChannel(from: string, sendMail: Sender, actions?: ActionLinks): DeliveryChannel {
  if (!address.safeParse(from).success) throw new Error("ROTABELL_SMTP_FROM must be an email address");
  return {
    replaySafe: false,
    async send(message) {
      if (!address.safeParse(message.destination).success) return invalidDestination;
      const links = actions?.links(message);
      const subject = text(message).replace(/[\r\n]+/g, " ");
      const plain = links ? `${subject}\n\nAcknowledge: ${links.acknowledge}\nResolve: ${links.resolve}` : subject;
      const key = createHash("sha256").update(message.idempotencyKey).digest("hex");
      try {
        const result = await sendMail({ from, to: message.destination, subject, text: plain,
          messageId: `<rotabell-${key}@${from.split("@").at(-1)}>` });
        return result.accepted.length ? { status: "sent", receiptId: result.messageId }
          : { status: "permanent", errorCode: "recipient_rejected" };
      } catch (error) {
        const { responseCode } = error as { responseCode?: number };
        if (responseCode && responseCode >= 400 && responseCode < 600) {
          return { status: responseCode < 500 ? "retryable" : "permanent", errorCode: `smtp_${responseCode}` };
        }
        return { status: "uncertain", errorCode: "smtp_connection_error" };
      }
    },
  };
}
