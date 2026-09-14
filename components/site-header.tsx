import { SiteHeaderClient } from "@/components/site-header-client"
import { getCurrentUser } from "@/lib/auth/session"

/**
 * The public header.
 *
 * A Server Component purely so the signed-in state is known before anything is
 * sent: the visitor is read from the session on the server and the header
 * renders once, already correct. Checking on the client would show "Log in" to
 * a signed-in visitor and swap it after hydration.
 *
 * The consequence is that every page rendering this header is rendered per
 * request rather than prerendered. That is the trade for a correct first paint;
 * the alternative is a header that is briefly wrong for exactly the people who
 * are signed in.
 */
export async function SiteHeader() {
  const user = await getCurrentUser()

  return <SiteHeaderClient signedIn={user !== null} />
}
