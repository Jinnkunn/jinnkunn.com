// Staging asks every visitor to sign in. This is the cookie a visitor has
// after that, made the way NextAuth makes it.

import { encode } from "next-auth/jwt";

const SECRET = "fixture-staging-session-secret";

/** The session cookie of the GitHub user `login`. */
export async function sessionCookie(login, maxAge = 60) {
  const token = await encode({ token: { login }, secret: SECRET, maxAge });
  return `__Secure-next-auth.session-token=${encodeURIComponent(token)}`;
}

/** Makes the site of `env` the staging site, and returns the cookie of its owner. */
export function signInToStaging(env, owner = "site-owner") {
  Object.assign(env, { STAGING_GATE: "1", NEXTAUTH_SECRET: SECRET, SITE_ADMIN_GITHUB_USERS: owner });
  return sessionCookie(owner);
}
