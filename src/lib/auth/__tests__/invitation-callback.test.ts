import assert from "node:assert/strict";
import test from "node:test";
import { getInvitationCallbackUrl } from "../invitation-callback";

const keys = ["APP_URL", "VERCEL_ENV", "VERCEL_URL", "VERCEL_PROJECT_PRODUCTION_URL", "NODE_ENV"] as const;

function withEnvironment(values: Partial<Record<(typeof keys)[number], string>>, run: () => void) {
  const env = process.env as Record<string, string | undefined>;
  const previous = Object.fromEntries(keys.map((key) => [key, env[key]]));
  for (const key of keys) {
    const value = values[key];
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  try {
    run();
  } finally {
    for (const key of keys) {
      const value = previous[key];
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
  }
}

test("uses the local application origin during development", () => {
  withEnvironment({ APP_URL: "http://localhost:3000", NODE_ENV: "development" }, () => {
    assert.equal(
      getInvitationCallbackUrl(),
      "http://localhost:3000/auth/callback?next=%2Fcomplete-invitation",
    );
  });
});

test("uses the Vercel deployment hostname when APP_URL is not set", () => {
  withEnvironment({ VERCEL_ENV: "preview", VERCEL_URL: "agrohub-preview.vercel.app", NODE_ENV: "production" }, () => {
    assert.equal(
      getInvitationCallbackUrl(),
      "https://agrohub-preview.vercel.app/auth/callback?next=%2Fcomplete-invitation",
    );
  });
});

test("prefers the production Vercel hostname for production deployments", () => {
  withEnvironment({
    VERCEL_ENV: "production",
    VERCEL_URL: "agrohub-deployment.vercel.app",
    VERCEL_PROJECT_PRODUCTION_URL: "agrohub.vercel.app",
    NODE_ENV: "production",
  }, () => {
    assert.equal(
      getInvitationCallbackUrl(),
      "https://agrohub.vercel.app/auth/callback?next=%2Fcomplete-invitation",
    );
  });
});

test("rejects loopback callback origins in production", () => {
  withEnvironment({ APP_URL: "http://localhost:3000", NODE_ENV: "production" }, () => {
    assert.throws(() => getInvitationCallbackUrl(), /public HTTPS application URL/);
  });
});
