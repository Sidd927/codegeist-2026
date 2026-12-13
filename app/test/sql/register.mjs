// Node module hook: resolve '@forge/sql' to the TiDB-backed shim for the SQL integration test only.
import { register } from 'node:module';

register(
  `data:text/javascript,${encodeURIComponent(`
    export async function resolve(specifier, context, next) {
      if (specifier === '@forge/sql') return { url: ${JSON.stringify(new URL('./forge-sql-shim.mjs', import.meta.url).href)}, shortCircuit: true };
      return next(specifier, context);
    }
  `)}`,
);
