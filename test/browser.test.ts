import { describe, expect, it } from 'vitest';
import { browserCookie, isSameBrowser } from '../src/browser';
import { handle } from '../src/index';
import { BROWSER, CHALLENGE, ENV, RETURN, STATE, deps } from './helpers';

// Each service's authorize and callback, run together: without the cookie
// from the first, every sign-in would be refused by the second.
const SERVICES = {
	google: { env: ENV, host: 'accounts.google.com' },
	pinterest: {
		env: {
			...ENV,
			PINTEREST_APP_ID: '1',
			PINTEREST_APP_SECRET: 's',
			PINTEREST_REDIRECT_URI: 'https://connect.trewe.me/pinterest/callback',
		},
		host: 'www.pinterest.com',
	},
};

describe.each( Object.entries( SERVICES ) )( 'a %s sign-in', ( service, { env, host } ) => {
	it( 'finishes with the cookie its confirm page set, and deletes it', async () => {
		const base = `https://connect.trewe.me/${ service }`;
		const query = new URLSearchParams( { return: RETURN, state: STATE, code_challenge: CHALLENGE } );
		const page = await handle( new Request( `${ base }/authorize?${ query }` ), env, deps() );
		const cookie = ( page.headers.get( 'Set-Cookie' ) ?? '' ).split( ';' )[ 0 ];
		const link = ( await page.text() ).match( /class="button" href="([^"]+)"/ ) as RegExpMatchArray;
		const next = new URL( link[ 1 ].replace( /&amp;/g, '&' ) );
		expect( next.host ).toBe( host );

		const callback = new URLSearchParams( { code: 'c', state: next.searchParams.get( 'state' ) as string } );
		const back = ( headers: Record< string, string > ) =>
			handle( new Request( `${ base }/callback?${ callback }`, { headers } ), env, deps() );
		expect( ( await back( {} ) ).status ).toBe( 400 );
		const done = await back( { Cookie: cookie } );
		expect( done.status ).toBe( 302 );
		expect( done.headers.get( 'Set-Cookie' ) ).toContain( `${ cookie.split( '=' )[ 0 ] }=; Path=/; Max-Age=0` );
	} );
} );

describe( 'on a local http relay', () => {
	it( 'sets a cookie browsers keep without https', () => {
		const url = new URL( 'http://localhost:8787/google/authorize' );
		const cookie = browserCookie( BROWSER, url );
		expect( cookie ).toMatch( /^trewe-/ );
		expect( cookie ).not.toContain( 'Secure' );
		expect( isSameBrowser( BROWSER, url, cookie.split( ';' )[ 0 ] ) ).toBe( true );
	} );
} );
