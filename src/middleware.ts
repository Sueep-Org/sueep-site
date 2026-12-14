import { NextResponse, type NextRequest } from "next/server";
import { verifyErpJwtEdgeWithReason } from "@/lib/erpSessionEdge";
import { erpSessionCookieName } from "@/lib/erpSession";

function isAppSubdomain(host: string): boolean {
  if (host === "app.sueep.com" || host.startsWith("app.sueep.com:")) return true;
  if (process.env.NODE_ENV === "development") {
    if (host === "app.localhost:3000" || host.startsWith("app.localhost:")) return true;
  }
  return false;
}

function hasStaticExtension(pathname: string): boolean {
  const base = pathname.split("/").pop() || "";
  return /\.(ico|png|jpg|jpeg|gif|webp|svg|txt|xml|json|js|css|map|woff2?|ttf|html)$/i.test(base);
}

function isPublicAppPath(pathname: string): boolean {
  return (
    // Janitor clock-in links, reached from a phone without an ERP login
    pathname.startsWith("/clock/") ||
    // COI request links sent to GCs and property managers
    pathname.startsWith("/coi-request/") ||
    // Property managers' private turnover calendar links
    pathname.startsWith("/pm/") ||
    // Confirm / Can't make it page from schedule invites (no login, the link is the key).
    pathname.startsWith("/schedule-response/") ||
    // Subs' change order requests on turnovers, from the same invite link token.
    pathname.startsWith("/co-request/") ||
    // Property managers approving or denying those change orders, from their email.
    pathname.startsWith("/co-approve/")
  );
}

/** Browser URL path → internal app route (same as rewrite target). */
function logicalErpPath(pathname: string, host: string): string {
  if (!isAppSubdomain(host)) return pathname;
  if (pathname.startsWith("/_next") || pathname.startsWith("/api/")) return pathname;
  if (hasStaticExtension(pathname)) return pathname;
  if (isPublicAppPath(pathname)) return pathname;
  if (pathname === "/" || pathname === "") return "/erp";
  if (pathname === "/login") return "/erp/login";
  if (!pathname.startsWith("/erp")) return `/erp${pathname}`;
  return pathname;
}

function rewriteUrlIfNeeded(request: NextRequest): URL | null {
  const host = request.headers.get("host") || "";
  const pathname = request.nextUrl.pathname;
  if (!isAppSubdomain(host)) return null;
  if (pathname.startsWith("/_next") || pathname.startsWith("/api/")) return null;
  if (hasStaticExtension(pathname)) return null;
  const logical = logicalErpPath(pathname, host);
  if (logical === pathname) return null;
  const u = request.nextUrl.clone();
  u.pathname = logical;
  return u;
}

export async function middleware(request: NextRequest) {
  const host = request.headers.get("host") || "";
  const pathname = request.nextUrl.pathname;
  const logical = logicalErpPath(pathname, host);

  const allowLoginApi = pathname === "/api/erp/auth/login" && request.method === "POST";
  // DocuSeal webhook — called by DocuSeal's servers, no ERP session cookie
  const allowDocusealWebhook = pathname === "/api/erp/webhooks/docuseal" && request.method === "POST";

  const needsErpAuth =
    (logical.startsWith("/erp") && !logical.startsWith("/erp/login")) ||
    (pathname.startsWith("/api/erp/") && !allowLoginApi && !allowDocusealWebhook);

  if (needsErpAuth) {
    const token = request.cookies.get(erpSessionCookieName)?.value;
    const secret = process.env.ERP_SESSION_SECRET || "";
    const verification = token ? await verifyErpJwtEdgeWithReason(token, secret) : null;
    const session = verification?.session ?? null;
    if (!session) {
      if (pathname.startsWith("/api/erp/")) {
        const apiFamily = pathname.split("/")[3] || "unknown";
        const reason = token ? verification?.rejectionReason : "cookie_missing";
        console.warn(
          "[ERP auth] request rejected",
          JSON.stringify({
            event: "erp_auth_rejected",
            stage: "middleware_session_validation",
            reason,
            method: request.method,
            apiFamily,
          }),
        );
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }
      const loginPath = isAppSubdomain(host) ? "/login" : "/erp/login";
      return NextResponse.redirect(new URL(loginPath, request.url));
    }

    // Attach role/uid headers for server components and API routes
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-erp-role", session.role);
    requestHeaders.set("x-erp-uid", session.uid);
    requestHeaders.set("x-erp-email", session.email);
    if (pathname.startsWith("/api/erp/")) {
      requestHeaders.set("x-erp-request-method", request.method);
      requestHeaders.set("x-erp-api-family", pathname.split("/")[3] || "unknown");
    }

    const rw = rewriteUrlIfNeeded(request);
    const nextOpts = { request: { headers: requestHeaders } };
    if (rw) return NextResponse.rewrite(rw, nextOpts);
    return NextResponse.next(nextOpts);
  }

  const rw = rewriteUrlIfNeeded(request);
  if (rw) {
    return NextResponse.rewrite(rw);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image).*)"],
};
