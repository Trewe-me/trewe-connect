/**
 * The relay's only HTML: the confirm page before Google, and error pages.
 * No scripts, no external resources.
 */

export const PAGE_HEADERS: Record< string, string > = {
	'Content-Type': 'text/html; charset=utf-8',
	'Content-Security-Policy':
		"default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
	'Cache-Control': 'no-store',
	'Referrer-Policy': 'no-referrer',
	'X-Content-Type-Options': 'nosniff',
};

export const SOURCE_URL = 'https://github.com/Trewe-me/trewe-connect';
export const PRIVACY_URL = 'https://trewe.me/privacy';
export const TERMS_URL = 'https://trewe.me/terms';

export const COPY = {
	invalidTitle: 'This connect link isn’t valid',
	expiredTitle: 'This link has expired',
	elsewhereTitle: 'This sign-in didn’t start in this browser',
	elsewhere:
		'Don’t continue if someone sent you this link. To connect your store, go to its wp-admin and click Connect. If you just did that, allow cookies for connect.trewe.me and try again.',
	startAgain: 'Go back to your store’s wp-admin and click Connect again.',
};

/** What the confirm page says about the service being connected. */
export interface Service {
	name: string;
	product: string;
	reads: string;
	next: string;
}

export const GOOGLE: Service = {
	name: 'Google',
	product: 'Google Search Console',
	reads: 'AI SEO Storefront will read this store’s Search Console data: clicks, searches and pages. It can’t change anything in Search Console.',
	next: 'Next, Google asks you to choose an account and allow access.',
};

export const PINTEREST: Service = {
	name: 'Pinterest',
	product: 'Pinterest',
	reads: 'AI SEO Storefront will read your Pinterest account’s numbers, pins and boards. It can’t change anything on Pinterest.',
	next: 'Next, Pinterest asks you to allow access.',
};

export const PINTEREST_CLAIM: Service = {
	...PINTEREST,
	reads: 'AI SEO Storefront will read your Pinterest account’s numbers, pins and boards, and claim this store’s website for your account. Pinterest’s permission for that also covers other changes to your account, which AI SEO Storefront doesn’t make.',
};

const ENTITIES: Record< string, string > = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&#39;',
};

function escapeHtml( text: string ): string {
	return text.replace( /[&<>"']/g, ( c ) => ENTITIES[ c ] );
}

function layout( title: string, body: string, service: string ): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${ escapeHtml( title ) }</title>
<style>
body { margin: 0; background: #f6f7f9; color: #1b1f29; font: 15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
main { max-width: 460px; margin: 48px auto; padding: 28px; background: #fff; border: 1px solid #dfe3ea; border-radius: 10px; display: flex; flex-direction: column; gap: 14px; }
.brand { font-size: 13px; font-weight: 600; color: #0F348A; }
h1 { margin: 0; font-size: 21px; line-height: 1.3; overflow-wrap: anywhere; }
p { margin: 0; color: #3d4350; }
.host { font-family: ui-monospace, Menlo, Consolas, monospace; background: #eef1f6; padding: 1px 6px; border-radius: 4px; color: #1b1f29; overflow-wrap: anywhere; }
.actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 4px; }
.button { display: inline-block; padding: 9px 16px; border-radius: 6px; border: 1px solid #4A4ED7; font-weight: 600; text-decoration: none; background: #4A4ED7; color: #fff; }
.button:hover { border-color: #3A3CB1; background: #3A3CB1; }
.button.ghost { background: #fff; color: #4A4ED7; }
.button.ghost:hover { color: #3A3CB1; }
.button:focus-visible { outline: 2px solid #4A4ED7; outline-offset: 2px; }
footer { margin-top: 8px; padding-top: 12px; border-top: 1px solid #eceff4; font-size: 12.5px; color: #5d6472; }
p a, footer a { color: #4A4ED7; }
p a:hover, footer a:hover { color: #3A3CB1; }
@media (max-width: 500px) { main { margin: 16px; } }
</style>
</head>
<body>
<main>
<div class="brand">AI SEO Storefront by Trewe</div>
${ body }
<footer>connect.trewe.me passes sign-in tokens between your store and ${ service }, and stores nothing. <a href="${ SOURCE_URL }">Source code</a> · <a href="${ PRIVACY_URL }">Privacy</a> · <a href="${ TERMS_URL }">Terms</a></footer>
</main>
</body>
</html>`;
}

export function confirmPage(
	host: string,
	continueUrl: string,
	cancelUrl: string,
	service: Service = GOOGLE
): string {
	return layout(
		`Connect to ${ service.product }`,
		`<h1>Connect <span class="host">${ escapeHtml( host ) }</span> to ${ service.product }?</h1>
<p>${ service.reads }</p>
<p>${ service.next }</p>
<p>By continuing, you agree to Trewe’s <a href="${ TERMS_URL }">terms</a>.</p>
<div class="actions"><a class="button" href="${ escapeHtml( continueUrl ) }">Continue to ${ service.name }</a><a class="button ghost" href="${ escapeHtml( cancelUrl ) }">Cancel</a></div>`,
		service.name
	);
}

export function errorPage( title: string, message: string, service = GOOGLE.name ): string {
	return layout(
		title,
		`<h1>${ escapeHtml( title ) }</h1>
<p>${ escapeHtml( message ) }</p>`,
		service
	);
}

export function htmlResponse(
	html: string,
	status = 200,
	headers: Record< string, string > = {}
): Response {
	return new Response( html, { status, headers: { ...PAGE_HEADERS, ...headers } } );
}
