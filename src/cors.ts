/**
 * The methods a browser is told it may send here from another origin.
 *
 * Every request from the window carries an Authorization header, so the
 * browser asks first (a preflight), and it then refuses any method this
 * list leaves out, before a byte of the request is sent. The list said GET
 * and POST while the window had grown thirty-odd DELETE, PATCH and PUT
 * calls: opened in a browser, deleting a row, removing an app or discarding
 * a conversation failed with "Failed to fetch" and nothing in any log,
 * because the request never left the page.
 *
 * Listing a method here grants nothing. This is not the boundary: a page
 * that does not hold the token is answered 401 whatever its method, and a
 * page can already send a POST. The boundary is the token (CLAUDE.md, "Auth
 * applies on loopback too").
 *
 * `cors.test.ts` reads the window's sources and fails when a request there
 * uses a method that is not here.
 */
export const ALLOWED_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;
