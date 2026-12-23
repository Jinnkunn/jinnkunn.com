import type { Metadata } from "next";
import { SpecialStatePage } from "@/components/special-state-page";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { StatusNotice } from "@/components/ui/status-notice";
import { protectedRouteReturnPath } from "@/lib/shared/protected-route";

export const metadata: Metadata = {
  title: "Protected",
  description: "Password required",
  robots: { index: false, follow: false },
  // Otherwise the layout names the home page as the address of this one.
  alternates: null,
};

export const dynamic = "force-dynamic";

export default async function AuthPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; rid?: string; error?: string }>;
}) {
  const sp = await searchParams;
  const nextPath = protectedRouteReturnPath(sp.next);
  const rid = String(sp.rid ?? "").trim();
  const error = String(sp.error ?? "").trim();

  return (
    <SpecialStatePage
      tone="locked"
      badge="Protected"
      title="Password required"
      description="This page is access-restricted. Enter the password to continue."
      actions={
        <>
          <Button type="submit" form="state-auth-form">
            Unlock
          </Button>
          <Button href="/" variant="ghost">
            Home
          </Button>
        </>
      }
    >
      {error ? (
        <StatusNotice tone="danger">
          {error === "unavailable"
            ? "Password verification is temporarily unavailable. Please try again."
            : "Incorrect password. Please try again."}
        </StatusNotice>
      ) : null}

      <form id="state-auth-form" method="post" action="/api/site-auth" className="page-state-form">
        <input type="hidden" name="next" value={nextPath} />
        <input type="hidden" name="rid" value={rid} />
        <label htmlFor="password" className="page-state-form__label">
          Password
        </label>
        <Field
          id="password"
          name="password"
          type="password"
          required
          autoFocus
          autoComplete="current-password"
          size="sm"
          density="compact"
          mono
          placeholder="Enter password"
        />
      </form>
    </SpecialStatePage>
  );
}
