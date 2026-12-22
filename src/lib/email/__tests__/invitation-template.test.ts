import assert from "node:assert/strict";
import { buildInvitationEmail } from "../invitation-template";

const email = buildInvitationEmail("<Amina & Co>", "https://auth.example.test/verify?token=a&next=%2Fhome");
assert.equal(email.subject, "You're invited to Agro-Deliveries BOS");
assert.match(email.html, /Hello &lt;Amina &amp; Co&gt;/);
assert.match(email.html, /token=a&amp;next=%2Fhome/);
assert.doesNotMatch(email.html, /Hello <Amina/);
