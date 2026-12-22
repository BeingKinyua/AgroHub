function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]!);
}

export function buildInvitationEmail(fullName: string, actionLink: string) {
  const safeName = escapeHtml(fullName);
  const safeLink = escapeHtml(actionLink);
  return {
    subject: "You're invited to Agro-Deliveries BOS",
    html: `<p>Hello ${safeName},</p><p>You have been invited to join the Agro-Deliveries Business Operating System.</p><p><a href="${safeLink}">Accept your invitation and set your password</a></p><p>If you were not expecting this invitation, you can ignore this email.</p>`,
  };
}
