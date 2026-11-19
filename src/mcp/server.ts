/**
 * Entry point for the stdio MCP server.
 *
 * stdout is the protocol channel, so anything written there corrupts the
 * stream. ESM evaluates static imports before any statement in the module
 * body, so this file redirects console output to stderr and only then pulls in
 * the server — otherwise import-time output (dotenv tips, a stray log in a
 * service) would land on stdout before the redirect could take effect.
 */
console.log = console.error;
console.info = console.error;
console.debug = console.error;
console.warn = console.error;

await import("./bank-server.js");
