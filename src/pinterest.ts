/**
 * The /pinterest/ endpoints: the same flow as /google/, for a service with no
 * PKCE and no ID token.
 *
 * Without those, a one-time code copied from a store's access log could be
 * exchanged by anyone. So the store never gets Pinterest's code. It gets the
 * code sealed (encrypted) together with its own challenge, and only the
 * relay can open that, for a caller that has the matching verifier.
 */
import { browserCookie, isSameBrowser, newBrowserKey } from './browser';
import { decodeBytes, encodeBytes } from './base64url';
import { COPY, PINTEREST, PINTEREST_CLAIM, confirmPage, errorPage, htmlResponse } from './pages';
import { addParams, parseReturnUrl } from './return-url';
import { TICKET_LIFETIME_SECONDS, challengeFor, readTicket, signTicket } from './ticket';
import { CHALLENGE, STATE } from './authorize';
import { OAUTH_ERROR } from './callback';
import { VERIFIER, invalid, json, readBody, upstream } from './token';
import type { Deps, Env } from './types';

export const PINTEREST_AUTH_URL = 'https://www.pinterest.com/oauth/';
export const PINTEREST_TOKEN_URL = 'https://api.pinterest.com/v5/oauth/token';
export const PINTEREST_SCOPES = 'user_accounts:read,pins:read,boards:read';
/** Asked for only when the merchant clicks Claim my site. */
export const PINTEREST_CLAIM_SCOPE = 'user_accounts:write';

const PREFIX = 'trewe_pinterest_';
const MAX_SEALED = 4096;
const MAX_TOKEN = 2048;

/** A ticket for one service can't be used for the other. */
const ticketKey = ( env: Env ) => `${ env.TICKET_KEY }:pinterest`;

async function sealKey( env: Env ): Promise< CryptoKey > {
	const bytes = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode( `${ env.TICKET_KEY }:pinterest-code` )
	);
	return crypto.subtle.importKey( 'raw', bytes, 'AES-GCM', false, [ 'encrypt', 'decrypt' ] );
}

interface Sealed {
	/** Pinterest's one-time code. */
	code: string;
	/** The challenge of the store that started the flow. */
	c: string;
	/** Expiry, Unix seconds. */
	e: number;
}

export async function seal( payload: Sealed, env: Env ): Promise< string > {
	const iv = crypto.getRandomValues( new Uint8Array( 12 ) );
	const sealed = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: 'AES-GCM', iv },
			await sealKey( env ),
			new TextEncoder().encode( JSON.stringify( payload ) )
		)
	);
	const out = new Uint8Array( iv.length + sealed.length );
	out.set( iv );
	out.set( sealed, iv.length );
	return encodeBytes( out );
}

async function open( text: string, env: Env ): Promise< Sealed | null > {
	const bytes = decodeBytes( text );
	if ( ! bytes || bytes.length <= 12 ) {
		return null;
	}
	try {
		const plain = await crypto.subtle.decrypt(
			{ name: 'AES-GCM', iv: bytes.slice( 0, 12 ) },
			await sealKey( env ),
			bytes.slice( 12 )
		);
		// Only this relay can have made it, so its shape is known.
		return JSON.parse( new TextDecoder().decode( plain ) ) as Sealed;
	} catch {
		return null;
	}
}

/** GET /pinterest/authorize?return&state&code_challenge[&claim=1] */
export async function handlePinterestAuthorize(
	url: URL,
	env: Env,
	deps: Deps
): Promise< Response > {
	const ret = parseReturnUrl( url.searchParams.get( 'return' ) );
	const state = url.searchParams.get( 'state' ) ?? '';
	const challenge = url.searchParams.get( 'code_challenge' ) ?? '';
	if ( ! ret || ! STATE.test( state ) || ! CHALLENGE.test( challenge ) ) {
		return htmlResponse( errorPage( COPY.invalidTitle, COPY.startAgain, PINTEREST.name ), 400 );
	}
	const claim = url.searchParams.get( 'claim' ) === '1';

	const browser = newBrowserKey();
	const ticket = await signTicket(
		{
			r: ret.href,
			s: state,
			c: challenge,
			b: browser,
			e: Math.floor( deps.now() / 1000 ) + TICKET_LIFETIME_SECONDS,
		},
		ticketKey( env )
	);

	const pinterest = new URL( PINTEREST_AUTH_URL );
	pinterest.search = new URLSearchParams( {
		client_id: env.PINTEREST_APP_ID ?? '',
		redirect_uri: env.PINTEREST_REDIRECT_URI ?? '',
		response_type: 'code',
		scope: claim ? `${ PINTEREST_SCOPES },${ PINTEREST_CLAIM_SCOPE }` : PINTEREST_SCOPES,
		state: ticket,
	} ).toString();

	const cancel = addParams(
		ret,
		{ [ `${ PREFIX }error` ]: 'access_denied', [ `${ PREFIX }state` ]: state },
		PREFIX
	);
	return htmlResponse(
		confirmPage( ret.host, pinterest.href, cancel, claim ? PINTEREST_CLAIM : PINTEREST ),
		200,
		{ 'Set-Cookie': browserCookie( browser, url ) }
	);
}

/**
 * GET /pinterest/callback?code&state. Pinterest doesn't document what it sends
 * when someone refuses, so no code and no error counts as that.
 */
export async function handlePinterestCallback(
	url: URL,
	cookies: string | null,
	env: Env,
	deps: Deps
): Promise< Response > {
	const payload = await readTicket( url.searchParams.get( 'state' ) ?? '', ticketKey( env ) );
	const ret = payload ? parseReturnUrl( payload.r ) : null;
	if ( ! payload || ! ret || payload.e < Math.floor( deps.now() / 1000 ) ) {
		return htmlResponse( errorPage( COPY.expiredTitle, COPY.startAgain, PINTEREST.name ), 400 );
	}

	if ( ! isSameBrowser( payload.b, url, cookies ) ) {
		return htmlResponse( errorPage( COPY.elsewhereTitle, COPY.elsewhere, PINTEREST.name ), 400 );
	}

	const code = url.searchParams.get( 'code' );
	const params: Record< string, string > = { [ `${ PREFIX }state` ]: payload.s };
	if ( code && code.length <= MAX_TOKEN ) {
		params[ `${ PREFIX }code` ] = await seal( { code, c: payload.c, e: payload.e }, env );
	} else {
		const error = url.searchParams.get( 'error' ) ?? '';
		params[ `${ PREFIX }error` ] = code
			? 'server_error'
			: OAUTH_ERROR.test( error )
				? error
				: 'access_denied';
	}
	return new Response( null, {
		status: 302,
		headers: {
			Location: addParams( ret, params, PREFIX ),
			'Cache-Control': 'no-store',
			'Referrer-Policy': 'no-referrer',
			'Set-Cookie': browserCookie( payload.b, url, 0 ),
		},
	} );
}

/** What to send Pinterest for the store's request, or null to refuse it. */
async function grantFor(
	data: unknown,
	env: Env,
	deps: Deps
): Promise< Record< string, string > | null > {
	if ( typeof data !== 'object' || data === null ) {
		return null;
	}
	const o = data as Record< string, unknown >;
	const isText = ( value: unknown, max: number ): value is string =>
		typeof value === 'string' && value.length > 0 && value.length <= max;

	if ( o.grant === 'refresh' && isText( o.refresh_token, MAX_TOKEN ) ) {
		return { grant_type: 'refresh_token', refresh_token: o.refresh_token };
	}
	if (
		o.grant !== 'code' ||
		! isText( o.code, MAX_SEALED ) ||
		typeof o.code_verifier !== 'string' ||
		! VERIFIER.test( o.code_verifier )
	) {
		return null;
	}
	const sealed = await open( o.code, env );
	if (
		! sealed ||
		sealed.e < Math.floor( deps.now() / 1000 ) ||
		sealed.c !== ( await challengeFor( o.code_verifier ) )
	) {
		return null;
	}
	return {
		grant_type: 'authorization_code',
		code: sealed.code,
		redirect_uri: env.PINTEREST_REDIRECT_URI ?? '',
	};
}

/** POST /pinterest/token: swap a sealed code or a refresh token for tokens. */
export async function handlePinterestToken(
	request: Request,
	env: Env,
	deps: Deps
): Promise< Response > {
	if ( request.method !== 'POST' ) {
		return json( { error: 'invalid_request' }, 405 );
	}
	const grant = await grantFor( await readBody( request ), env, deps );
	if ( ! grant ) {
		return invalid();
	}

	let res: Response;
	try {
		res = await deps.fetch( PINTEREST_TOKEN_URL, {
			method: 'POST',
			headers: {
				Authorization: `Basic ${ btoa( `${ env.PINTEREST_APP_ID }:${ env.PINTEREST_APP_SECRET }` ) }`,
				'Content-Type': 'application/x-www-form-urlencoded',
			},
			body: new URLSearchParams( grant ).toString(),
		} );
	} catch {
		return upstream();
	}
	// A busy or refusing gateway may not answer in JSON.
	const parsed: unknown = await res.json().catch( () => null );
	const body = ( typeof parsed === 'object' && parsed !== null ? parsed : {} ) as Record< string, unknown >;
	if ( res.status === 429 ) {
		return json( { error: 'rate_limited' }, 429 );
	}
	if ( [ 400, 401, 403 ].includes( res.status ) ) {
		// Pinterest doesn't document which code means a dead token and which
		// a problem with our app, so the store gets the number.
		return json(
			typeof body.code === 'number'
				? { error: 'refused', code: body.code }
				: { error: 'refused' },
			400
		);
	}
	if ( ! res.ok || typeof body.access_token !== 'string' ) {
		return upstream();
	}

	// Refreshing gives a new refresh token too, so both grants pass it on.
	const out: Record< string, unknown > = {
		access_token: body.access_token,
		scope: typeof body.scope === 'string' ? body.scope : '',
	};
	if ( typeof body.refresh_token === 'string' ) {
		out.refresh_token = body.refresh_token;
	}
	for ( const name of [ 'expires_in', 'refresh_token_expires_in' ] ) {
		if ( typeof body[ name ] === 'number' ) {
			out[ name ] = body[ name ];
		}
	}
	return json( out );
}
