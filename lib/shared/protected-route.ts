import type { ProtectedAccessMode } from "./access.ts";

export const PAGE_ACCESS_SOURCE = "filesystem/protected-routes.json";

export type ProtectedRoute = {
  id: string;
  auth?: ProtectedAccessMode;
  key?: "pageId" | "path";
  pageId?: string;
  path: string;
  mode: "exact" | "prefix";
  token: string;
};

export function protectedRouteReturnPath(value: unknown): string {
  const path = String(value ?? "").trim();
  if (!path.startsWith("/") || path.startsWith("//") || /[\\\t\r\n]/.test(path)) return "/";
  return path;
}
