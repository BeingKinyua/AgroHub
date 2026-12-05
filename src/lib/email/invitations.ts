import "server-only";
import { Resend } from "resend";
import { buildInvitationEmail } from "./invitation-template";

function requiredServerValue(name: string, value: string | undefined): string {
  if (!value?.trim() || value.includes("your_")) {
    throw new Error(`Missing required server-only environment variable: ${name}`);
  }
  return value.trim();
}

function readErrorField(error: unknown, field: string): unknown {
  if (typeof error !== "object" || error === null) return undefined;
  return field in error ? (error as Record<string, unknown>)[field] : undefined;
}

function safeString(value: unknown, maxLength = 500): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  return value
    .replace(/[\\w.+-]+@[\\w.-]+\\.[A-Za-z]{2,}/g, "[redacted-email]")
    .replace(/Bearer\\s+\\S+/gi, "Bearer [redacted]")
    .slice(0, maxLength);
}

export class InvitationEmailDeliveryError extends Error {
  readonly provider = "resend";
  readonly providerCode?: string;
  readonly httpStatus?: number;
  readonly providerMessage?: string;

  constructor(error: unknown) {
    const name = safeString(readErrorField(error, "name"), 100) ?? "ResendError";
    const message = safeString(readErrorField(error, "message")) ?? "Resend rejected the invitation email.";
    super("Invitation email delivery failed.");
    this.name = "InvitationEmailDeliveryError";
    this.providerCode = safeString(readErrorField(error, "code"), 100);
    const status = readErrorField(error, "statusCode") ?? readErrorField(error, "status");
    this.httpStatus = typeof status === "number" && Number.isInteger(status) ? status : undefined;
    this.providerMessage = message;
    Object.defineProperty(this, "cause", { value: { name, message }, configurable: true });
  }

  toDiagnostic() {
    return {
      provider: this.provider,
      providerErrorName: safeString(readErrorField(this.cause, "name"), 100),
      providerCode: this.providerCode,
      providerHttpStatus: this.httpStatus,
      providerMessage: this.providerMessage,
    };
  }
}

export async function sendInvitationEmail(input: {
  email: string;
  fullName: string;
  actionLink: string;
}) {
  const apiKey = requiredServerValue("RESEND_API_KEY", process.env.RESEND_API_KEY);
  const from = requiredServerValue("RESEND_FROM_EMAIL", process.env.RESEND_FROM_EMAIL);
  const resend = new Resend(apiKey);
  const email = buildInvitationEmail(input.fullName, input.actionLink);

  let result: Awaited<ReturnType<typeof resend.emails.send>>;
  try {
    result = await resend.emails.send({
      from,
      to: input.email,
      subject: email.subject,
      html: email.html,
    });
  } catch (error) {
    throw new InvitationEmailDeliveryError(error);
  }

  if (result.error) throw new InvitationEmailDeliveryError(result.error);
  return { id: result.data?.id };
}
