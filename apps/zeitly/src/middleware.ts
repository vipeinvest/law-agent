import { NextResponse, type NextRequest } from 'next/server';

/** Exposes the address to server components (for the navigation and the way back after the login) and blocks nothing else. */
export function middleware(req: NextRequest) {
  const res = NextResponse.next({ request: { headers: new Headers({ ...Object.fromEntries(req.headers), 'x-pathname': req.nextUrl.pathname, 'x-search': req.nextUrl.search }) } });
  return res;
}

export const config = { matcher: ['/((?!_next/static|_next/image|icons|sw.js|manifest.webmanifest|favicon.ico).*)'] };
