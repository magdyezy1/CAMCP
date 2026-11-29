/**
 * Google read-backs that share one request (R2.5 M5, package r25-m5-readbacks, L2-11): the state queries of one resource type, which
 * differ only in the fields they select and the resource names they ask for, become one GAQL query over all the names (an IN list), and
 * each item gets back only its own row. The query shape is Google's documented one
 * (https://developers.google.com/google-ads/api/docs/query/overview: SELECT ... FROM <resource> WHERE <resource>.resource_name IN (...)).
 */
import type {VerificationBatch} from './reviewed-family.js';
import type {CompiledRequest, JsonObject} from './types.js';

/** `SELECT <fields> FROM <resource> WHERE <resource>.resource_name IN (<names>)` and what follows the list (a status filter of an asset link). */
const shape = /^SELECT (.+?) FROM ([a-z_]+) WHERE ([a-z_]+)\.resource_name IN \(([^)]*)\)(.*)$/s;
const parsed = (read: CompiledRequest) => {
  const query = (read.body as JsonObject | undefined)?.query,
    m = typeof query === 'string' ? shape.exec(query) : null;
  return m && m[2] === m[3]
    ? {
        fields: m[1]!.split(', '),
        resource: m[2]!,
        names: [...m[4]!.matchAll(/'([^']+)'/g)].map(x => x[1]!),
        suffix: m[5]!,
      }
    : undefined;
};
const camel = (resource: string) => resource.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());

/**
 * The batch of one Google state read for the resource `name`, or undefined for a read this shape does not cover (it is then read alone, as
 * before). Reads share a request when they are of one path, one resource and one trailing filter.
 */
export function googleBatch(read: CompiledRequest, name: string): VerificationBatch | undefined {
  const own = parsed(read);
  if (!own || read.method !== 'POST' || !own.fields.includes(own.resource + '.resource_name')) return undefined;
  const key = ['google', read.path, own.resource, own.suffix].join('\0');
  return {
    key,
    merge(reads) {
      const all = reads.map(r => parsed(r)!),
        fields = [...new Set(all.flatMap(p => p.fields))],
        names = [...new Set(all.flatMap(p => p.names))],
        first = reads[0]!;
      return {
        ...first,
        body: {
          ...(first.body as JsonObject),
          query:
            'SELECT ' +
            fields.join(', ') +
            ' FROM ' +
            own.resource +
            ' WHERE ' +
            own.resource +
            '.resource_name IN (' +
            names.map(n => "'" + n + "'").join(', ') +
            ')' +
            own.suffix,
        },
        // The shared read may find fewer rows than names: each item is judged on its own answer, never on this one.
        googleState: {resource: own.resource, names, allowMissing: true},
      };
    },
    find(data) {
      const rows: JsonObject[] = Array.isArray(data.results) ? data.results : [];
      return {
        ...data,
        results: rows.filter(row => {
          const value = row?.[own.resource] ?? row?.[camel(own.resource)];
          return (value?.resourceName ?? value?.resource_name) === name;
        }),
      };
    },
  };
}
