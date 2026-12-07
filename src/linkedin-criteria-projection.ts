import {stable} from './security.js';

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * A targetingCriteria in comparable form: only native Boolean groups and facet members are unordered (include.and groups are ANDed, the values of a
 * facet ORed), unknown arrays remain ordered. A leaf (r25-meta-build-frictions): the saved audiences (src/linkedin-audience-templates.ts) and the read-back
 * of a campaign's targetingCriteria (src/linkedin-adapter.ts) compare by the same rule, so a reordered read is no difference and a value LinkedIn did
 * not keep still is.
 */
export function criteriaProjection(v: unknown): unknown {
  if (!isObject(v)) return v;
  const out = structuredClone(v);
  const clause = (x: unknown) => {
    if (!isObject(x) || !isObject(x.or)) return x;
    return {
      ...x,
      or: Object.fromEntries(
        Object.entries(x.or).map(([k, a]) => [
          k,
          Array.isArray(a) && k.startsWith('urn:li:adTargetingFacet:') && a.every(x => typeof x === 'string')
            ? [...a].sort()
            : a,
        ]),
      ),
    };
  };
  if (isObject(out.include) && Array.isArray(out.include.and))
    out.include = {
      ...out.include,
      and: out.include.and.map(clause).sort((a: unknown, b: unknown) => stable(a).localeCompare(stable(b), 'en')),
    };
  if (isObject(out.exclude)) out.exclude = clause(out.exclude);
  return out;
}
