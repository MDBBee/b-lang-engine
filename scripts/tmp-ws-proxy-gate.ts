/**
 * Proves the wsproxy gate in `core/database/index.ts` without a database.
 *
 * Importing the module runs the gate; `drizzle()` opens no connection until a query, so
 * this says what the driver *would* do. Run each case in its own process — `neonConfig`
 * is module-level global state.
 */
import { neonConfig } from '@neondatabase/serverless';

await import('../src/core/database/index.js');

console.log(
  JSON.stringify({
    NODE_ENV: process.env.NODE_ENV ?? '(unset)',
    DATABASE_WS_PROXY: process.env.DATABASE_WS_PROXY ?? '(unset)',
    wsProxy: neonConfig.wsProxy ?? '(default)',
    useSecureWebSocket: neonConfig.useSecureWebSocket,
    pipelineConnect: neonConfig.pipelineConnect,
  }),
);
