import type { Metadata } from "next";
import type { NextRequest } from "next/server";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";

import {
  getSiteAdminSessionIdentity,
  isAllowedAdminSessionIdentity,
} from "@/lib/site-admin-auth";
import { SiteAdminWebConsole } from "./site-admin-web-console";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Site Admin",
  description: "Site Admin dashboard",
  robots: { index: false, follow: false },
};

async function readAuthorizedIdentity() {
  const requestHeaders = await headers();
  const requestCookies = await cookies();
  const req = {
    cookies: { getAll: () => requestCookies.getAll() },
    headers: new Headers({ cookie: requestHeaders.get("cookie") || "" }),
  } as unknown as NextRequest;
  const identity = await getSiteAdminSessionIdentity(req);
  return isAllowedAdminSessionIdentity(identity) ? identity : null;
}

export default async function SiteAdminGatewayPage() {
  const identity = await readAuthorizedIdentity();
  if (!identity) {
    redirect(`/api/auth/signin?callbackUrl=${encodeURIComponent("/site-admin")}`);
  }

  return <SiteAdminWebConsole actor={identity.email || identity.login || identity.actor} />;
}
