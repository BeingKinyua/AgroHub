import "server-only";
import { Resend } from "resend";
import { buildInvitationEmail } from "./invitation-template";

function requiredServerValue(name: string, value: string | undefined): string {
  if (!value?.trim() || value.includes("your_")) {
    throw new Error(`Missing required server-only environment variable: ${name}`);
  }
  return value.trim();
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
  const { error } = await resend.emails.send({
    from,
    to: input.email,
    subject: email.subject,
    html: email.html,
  });

  if (error) throw new Error("Invitation email delivery failed.");
}
