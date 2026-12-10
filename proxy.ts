// Runs before every request (Next 16's Proxy, formerly Middleware).
import { NextResponse, type NextRequest } from "next/server";
import { httpsRedirect } from "./src/web/https-redirect.ts";

export function proxy(request: NextRequest) {
  const https = httpsRedirect(request.url, request.headers);
  return https ? NextResponse.redirect(https, 308) : NextResponse.next();
}
