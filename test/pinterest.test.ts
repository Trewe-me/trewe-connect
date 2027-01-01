import { describe, expect, it } from 'vitest';
import { handle } from '../src/index';
import { signTicket } from '../src/ticket';
import type { Deps, Env } from '../src/types';
import { BROWSER, CHALLENGE, COOKIE, ENV as GOOGLE_ENV, NOW_MS, RETURN, STATE, VERIFIER, deps } from './helpers';

const ENV: Env = {
	...GOOGLE_ENV,
	PINTEREST_APP_ID: '1234567',
	PINTEREST_APP_SECRET: 'pin-secret',
	PINTEREST_REDIRECT_URI: 'https://connect.trewe.me/pinterest/callback',
};
const BASE = 'https://connect.trewe.me/pinterest';
const TOKENS = {
	access_token: 'pina_access',
	refresh_token: 'pinr_refresh',
	response_type: 'authorization_code',
	token_type: 'bearer',
	expires_in: 2592000,
	refresh_token_expires_in: 5184000,
	scope: 'user_accounts:read pins:read boards:read',
};

type Call = { url: string; init: RequestInit };
function pinterest( status: number, body: unknown, calls: Call[] = [] ): Deps[ 'fetch' ] {
	return async ( url, init ) => {
		calls.push( { url, init } );
		return new Response( typeof body === 'string' ? body : JSON.stringify( body ), { status } );
	};
}

const get = ( path: string, params: Record< string, string >, nowMs = NOW_MS, cookie = '' ) =>
	handle(
		new Request( `${ BASE }/${ path }?${ new URLSearchParams( params ) }`, { headers: { Cookie: cookie } } ),
		ENV,
		deps( undefined, nowMs )
	);
const token = ( body: unknown, fetchImpl?: Deps[ 'fetch' ], nowMs = NOW_MS ) =>
	handle(
		new Request( `${ BASE }/token`, { method: 'POST', body: JSON.stringify( body ) } ),
		ENV,
		deps( fetchImpl, nowMs )
	);
const authorize = ( extra: Record< string, string > = {} ) =>
	get( 'authorize', { return: RETURN, state: STATE, code_challenge: CHALLENGE, ...extra } );

/** The links on the confirm page: Continue, then Cancel. */
function links( html: string ): URL[] {
	return [ ...html.matchAll( /class="button[^"]*" href="([^"]+)"/g ) ].map(
		( m ) => new URL( m[ 1 ].replace( /&amp;/g, '&' ) )
	);
}

/** Open the confirm page: the ticket it sends Pinterest, and its cookie. */
async function start( extra: Record< string, string > = {} ) {
	const res = await authorize( extra );
	const cookie = ( res.headers.get( 'Set-Cookie' ) as string ).split( ';' )[ 0 ];
	const [ next ] = links( await res.text() );
	return { state: next.searchParams.get( 'state' ) as string, cookie };
}

/** Go through authorize and callback, and return what the store gets. */
async function comeBack(
	params: Record< string, string > = { code: 'pin-code' },
	extra: Record< string, string > = {}
): Promise< URL > {
	const { state, cookie } = await start( extra );
	const res = await get( 'callback', { ...params, state }, NOW_MS, cookie );
	expect( res.status ).toBe( 302 );
	expect( res.headers.get( 'Cache-Control' ) ).toBe( 'no-store' );
	expect( res.headers.get( 'Referrer-Policy' ) ).toBe( 'no-referrer' );
	return new URL( res.headers.get( 'Location' ) as string );
}
const sealedCode = async () => ( await comeBack() ).searchParams.get( 'trewe_pinterest_code' ) as string;

describe( 'GET /pinterest/authorize', () => {
	it( 'names the store and Pinterest, and asks for reading only', async () => {
		const html = await ( await authorize() ).text();
		expect( html ).toContain( 'saltwarp.shop</span> to Pinterest?' );
		expect( html ).toContain( 'It can’t change anything on Pinterest.' );
		expect( html ).not.toContain( 'Google' );
		const [ next, cancel ] = links( html );
		expect( next.origin + next.pathname ).toBe( 'https://www.pinterest.com/oauth/' );
		const { state, ...rest } = Object.fromEntries( next.searchParams );
		expect( rest ).toEqual( {
			client_id: '1234567',
			redirect_uri: ENV.PINTEREST_REDIRECT_URI,
			response_type: 'code',
			scope: 'user_accounts:read,pins:read,boards:read',
		} );
		expect( state ).toContain( '.' );
		expect( cancel.searchParams.get( 'trewe_pinterest_error' ) ).toBe( 'access_denied' );
		expect( cancel.searchParams.get( 'trewe_pinterest_state' ) ).toBe( STATE );
	} );

	it( 'asks for one more permission to claim the site, and says so', async () => {
		const html = await ( await authorize( { claim: '1' } ) ).text();
		expect( links( html )[ 0 ].searchParams.get( 'scope' ) ).toBe(
			'user_accounts:read,pins:read,boards:read,user_accounts:write'
		);
		expect( html ).toContain( 'claim this store’s website' );
		expect( html ).not.toContain( 'can’t change anything' );
	} );

	it( 'refuses a bad return address, state or challenge', async () => {
		const bads: Record< string, string >[] = [
			{ return: 'https://evil.example/' },
			{ state: 'short' },
			{ code_challenge: 'x' },
		];
		for ( const bad of bads ) {
			expect( ( await authorize( bad ) ).status ).toBe( 400 );
		}
	} );
} );

describe( 'GET /pinterest/callback', () => {
	it( "gives the store a sealed code, never Pinterest's own", async () => {
		const to = await comeBack();
		expect( [ ...to.searchParams.keys() ].sort() ).toEqual( [
			'page',
			'trewe_pinterest_code',
			'trewe_pinterest_state',
		] );
		expect( to.href ).not.toContain( 'pin-code' );
		expect( to.searchParams.get( 'trewe_pinterest_state' ) ).toBe( STATE );
	} );

	it( 'says the merchant refused when there is no code', async () => {
		const to = await comeBack( {} );
		expect( to.searchParams.get( 'trewe_pinterest_error' ) ).toBe( 'access_denied' );
		expect( to.searchParams.has( 'trewe_pinterest_code' ) ).toBe( false );
	} );

	it( 'refuses an expired ticket and one made for Google', async () => {
		const { state, cookie } = await start();
		const late = await get( 'callback', { code: 'c', state }, NOW_MS + 601_000, cookie );
		expect( late.status ).toBe( 400 );
		expect( await late.text() ).toContain( 'This link has expired' );
		const google = await signTicket(
			{ r: RETURN, s: STATE, c: CHALLENGE, b: BROWSER, e: NOW_MS / 1000 + 600 },
			ENV.TICKET_KEY
		);
		const mixed = await get( 'callback', { code: 'c', state: google }, NOW_MS, COOKIE );
		expect( mixed.status ).toBe( 400 );
	} );

	it( 'refuses a browser that did not see the confirm page', async () => {
		const mine = await start();
		const theirs = await start();
		for ( const cookie of [ '', theirs.cookie ] ) {
			const res = await get( 'callback', { code: 'c', state: mine.state }, NOW_MS, cookie );
			expect( res.status ).toBe( 400 );
			expect( res.headers.get( 'Location' ) ).toBeNull();
		}
	} );

	it( 'sets a cookie only this host can read, for 10 minutes', async () => {
		expect( ( await authorize() ).headers.get( 'Set-Cookie' ) ).toMatch(
			/^__Host-trewe-[\w-]{12}=[\w-]{43}; Path=\/; Max-Age=600; HttpOnly; SameSite=Lax; Secure$/
		);
	} );

	it( "passes on Pinterest's error, and a code too long to be one", async () => {
		const error = async ( params: Record< string, string > ) =>
			( await comeBack( params ) ).searchParams.get( 'trewe_pinterest_error' );
		expect( await error( { error: 'invalid_scope' } ) ).toBe( 'invalid_scope' );
		expect( await error( { error: '<b>x</b>' } ) ).toBe( 'access_denied' );
		expect( await error( { code: 'c'.repeat( 2049 ) } ) ).toBe( 'server_error' );
	} );

	it( "drops the relay's parameters someone planted in the return address", async () => {
		const planted = { return: `${ RETURN }&trewe_pinterest_code=evil&trewe_pinterest_error=evil` };
		const [ , cancel ] = links( await ( await authorize( planted ) ).text() );
		expect( cancel.href ).not.toContain( 'evil' );
		expect( ( await comeBack( undefined, planted ) ).href ).not.toContain( 'evil' );
	} );
} );

describe( 'POST /pinterest/token', () => {
	it( "opens the code for the store's verifier and returns only the allowed fields", async () => {
		const calls: Call[] = [];
		const res = await token(
			{ grant: 'code', code: await sealedCode(), code_verifier: VERIFIER },
			pinterest( 200, TOKENS, calls )
		);
		expect( res.status ).toBe( 200 );
		expect( await res.json() ).toEqual( {
			access_token: 'pina_access',
			refresh_token: 'pinr_refresh',
			expires_in: 2592000,
			refresh_token_expires_in: 5184000,
			scope: TOKENS.scope,
		} );
		expect( calls[ 0 ].url ).toBe( 'https://api.pinterest.com/v5/oauth/token' );
		expect( ( calls[ 0 ].init.headers as Record< string, string > ).Authorization ).toBe(
			`Basic ${ btoa( '1234567:pin-secret' ) }`
		);
		expect( Object.fromEntries( new URLSearchParams( String( calls[ 0 ].init.body ) ) ) ).toEqual( {
			grant_type: 'authorization_code',
			code: 'pin-code',
			redirect_uri: ENV.PINTEREST_REDIRECT_URI,
		} );
	} );

	// Pinterest has no PKCE and no nonce, so a code copied from a store's
	// access log must be useless to anyone without that store's verifier.
	it( 'refuses a stolen, changed, raw or old code without calling Pinterest', async () => {
		const code = await sealedCode();
		const changed = ( code[ 0 ] === 'A' ? 'B' : 'A' ) + code.slice( 1 );
		for ( const body of [
			{ grant: 'code', code, code_verifier: 'x'.repeat( 43 ) },
			{ grant: 'code', code: changed, code_verifier: VERIFIER },
			{ grant: 'code', code: 'pin-code', code_verifier: VERIFIER },
			{ grant: 'code', code: '', code_verifier: VERIFIER },
			{ grant: 'code', code },
			{ grant: 'refresh' },
			{},
			null,
		] ) {
			const res = await token( body );
			expect( res.status ).toBe( 400 );
			expect( await res.json() ).toEqual( { error: 'invalid_request' } );
		}
		expect(
			( await token( { grant: 'code', code, code_verifier: VERIFIER }, undefined, NOW_MS + 601_000 ) ).status
		).toBe( 400 );
	} );

	it( 'passes on the new refresh token when refreshing', async () => {
		const calls: Call[] = [];
		const res = await token( { grant: 'refresh', refresh_token: 'pinr_old' }, pinterest( 200, TOKENS, calls ) );
		expect( ( ( await res.json() ) as Record< string, unknown > ).refresh_token ).toBe( 'pinr_refresh' );
		expect( String( calls[ 0 ].init.body ) ).toBe( 'grant_type=refresh_token&refresh_token=pinr_old' );
	} );

	it( "gives a refusal's number, and nothing Pinterest wrote", async () => {
		const res = await token(
			{ grant: 'refresh', refresh_token: 'r' },
			pinterest( 401, { code: 2, message: 'Authentication failed for pinr_secret' } )
		);
		expect( res.status ).toBe( 400 );
		expect( await res.json() ).toEqual( { error: 'refused', code: 2 } );
	} );

	it( 'tells busy and broken apart from refused', async () => {
		const ask = { grant: 'refresh', refresh_token: 'r' };
		const busy = await token( ask, pinterest( 429, { code: 8 } ) );
		expect( [ busy.status, await busy.json() ] ).toEqual( [ 429, { error: 'rate_limited' } ] );
		expect( ( await token( ask, pinterest( 429, '<html>' ) ) ).status ).toBe( 429 );
		expect( await ( await token( ask, pinterest( 403, '<html>' ) ) ).json() ).toEqual( { error: 'refused' } );
		for ( const broken of [ pinterest( 503, {} ), pinterest( 200, '<html>' ), pinterest( 200, {} ), undefined ] ) {
			const res = await token( ask, broken );
			expect( [ res.status, await res.json() ] ).toEqual( [ 502, { error: 'upstream' } ] );
		}
	} );
} );

describe( 'without the Pinterest app', () => {
	it( 'turns off /pinterest/ and leaves /google/ working', async () => {
		for ( const missing of [ 'PINTEREST_APP_ID', 'PINTEREST_APP_SECRET', 'PINTEREST_REDIRECT_URI' ] ) {
			const env = { ...ENV, [ missing ]: '' };
			expect( ( await handle( new Request( `${ BASE }/authorize` ), env, deps() ) ).status ).toBe( 503 );
			const res = await handle( new Request( `${ BASE }/token`, { method: 'POST' } ), env, deps() );
			expect( await res.json() ).toEqual( { error: 'not_configured' } );
		}
		const google = `https://connect.trewe.me/google/authorize?${ new URLSearchParams( {
			return: RETURN,
			state: STATE,
			code_challenge: CHALLENGE,
		} ) }`;
		expect( ( await handle( new Request( google ), GOOGLE_ENV, deps() ) ).status ).toBe( 200 );
	} );

	it( 'rate-limits authorize and token', async () => {
		const env = { ...ENV, RATE_LIMITER: { limit: async () => ( { success: false } ) } };
		for ( const path of [ 'authorize', 'token' ] ) {
			expect( ( await handle( new Request( `${ BASE }/${ path }` ), env, deps() ) ).status ).toBe( 429 );
		}
	} );
} );
