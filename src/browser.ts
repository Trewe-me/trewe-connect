/**
 * Ties a sign-in to the browser that saw the confirm page.
 *
 * A signed ticket only proves the relay made it. Someone could take the
 * Continue link off a confirm page for their own site and send it to a
 * merchant, who would see only Google's or Pinterest's page. So the confirm
 * page also sets a random cookie, the ticket names it, and the callback
 * refuses a browser without it. Gone after 10 minutes, or once used.
 */
import { encodeBytes } from './base64url';
import { TICKET_LIFETIME_SECONDS } from './ticket';

export function newBrowserKey(): string {
	return encodeBytes( crypto.getRandomValues( new Uint8Array( 32 ) ) );
}

/** One cookie per sign-in, so two tabs don't undo each other. */
function cookieName( key: string, secure: boolean ): string {
	return `${ secure ? '__Host-' : '' }trewe-${ key.slice( 0, 12 ) }`;
}

// Only `wrangler dev` is http, and not every browser keeps Secure cookies there.
const isSecure = ( url: URL ) => url.protocol === 'https:';

export function browserCookie( key: string, url: URL, maxAge = TICKET_LIFETIME_SECONDS ): string {
	const secure = isSecure( url );
	return `${ cookieName( key, secure ) }=${ maxAge > 0 ? key : '' }; Path=/; Max-Age=${ maxAge }; HttpOnly; SameSite=Lax${ secure ? '; Secure' : '' }`;
}

/** Whether this browser has the cookie the ticket names. */
export function isSameBrowser( key: string, url: URL, cookies: string | null ): boolean {
	const wanted = `${ cookieName( key, isSecure( url ) ) }=${ key }`;
	return ( cookies ?? '' ).split( ';' ).some( ( cookie ) => cookie.trim() === wanted );
}
