import {bad, fingerprint, noSecrets, obj, pointer, validate} from './workspace-core.js';
import type {JsonObject} from './types.js';
import {presentationStyle} from './report-packs.js';
import {MirrorError} from './errors.js';
import {violationSet} from './violation-set.js';

/** Templates are deterministic substitution, never executable code or an authorization grant. */
export function expandTemplate(value: any, variables: JsonObject): any {
  if (typeof value === 'string')
    return value.replace(/\{\{([A-Za-z0-9_.-]+)\}\}/g, (_, key) => {
      const found = pointer(variables, '/' + key.split('.').join('/'));
      if (typeof found !== 'string' && typeof found !== 'number') bad('Template variables must be scalar.');
      return String(found);
    });
  if (Array.isArray(value)) return value.map(v => expandTemplate(v, variables));
  return obj(value)
    ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expandTemplate(v, variables)]))
    : value;
}
/**
 * Appends a playbook's UTM parameters to a landing page (CMP-06). Existing query text and the fragment are kept byte
 * for byte; a parameter the URL already sets to the same value is kept once, and one it sets to a different value is
 * refused rather than silently rewritten. The playbook preview and recipe compilation share this, so both show the
 * same URL.
 */
export function tagLandingPage(destination: string, parameters: Record<string, string>) {
  const url = new URL(destination),
    added: string[] = [],
    applied: Record<string, string> = {};
  for (const [key, value] of Object.entries(parameters)) {
    if (value === '') continue;
    const present = url.searchParams.getAll(key);
    if (present.some(v => v !== value))
      throw new MirrorError(
        'PLAYBOOK_UTM_CONFLICT',
        'The landing page already sets a tracking parameter to a different value than the client playbook. Remove that parameter from the URL, or turn off playbook rules for this plan.',
        {parameter: key, url_value: present.find(v => v !== value), playbook_value: value},
      );
    applied[key] = value;
    if (!present.length) added.push(encodeURIComponent(key) + '=' + encodeURIComponent(value));
  }
  const [base, ...hash] = destination.split('#'),
    separator = !added.length ? '' : !base!.includes('?') ? '?' : /[?&]$/.test(base!) ? '' : '&';
  return {
    result: base + separator + added.join('&') + (hash.length ? '#' + hash.join('#') : ''),
    parameters: applied,
  };
}
/**
 * The paths of the declarations a playbook names under its defaults, in the order of its defaults (R2.5 field3 fix round, the lead's reviews S2-2
 * and S3-5): `defaults.common.<input>` and `defaults.recipes.<recipe>.<input>`. `declarations` is src/recipe-context.ts recipeDeclarations.
 */
export function playbookDeclarations(p: JsonObject, declarations: (recipeId?: string) => string[]): string[] {
  const shared = declarations();
  return [
    ...Object.keys(obj(p.defaults?.common) ? p.defaults.common : {})
      .filter(key => shared.includes(key))
      .map(key => 'defaults.common.' + key),
    ...Object.entries(obj(p.defaults?.recipes) ? p.defaults.recipes : {}).flatMap(([recipe, own]) =>
      Object.keys(obj(own) ? own : {})
        .filter(key => declarations(recipe).includes(key))
        .map(key => 'defaults.recipes.' + recipe + '.' + key),
    ),
  ];
}
/** A playbook's defaults as stored, without the declarations it names (the lead's review S3-5). */
function defaultsWithoutDeclarations(defaults: JsonObject, declarations: (recipeId?: string) => string[]): JsonObject {
  const shared = declarations();
  return {
    ...defaults,
    ...(obj(defaults.common)
      ? {common: Object.fromEntries(Object.entries(defaults.common).filter(([key]) => !shared.includes(key)))}
      : {}),
    ...(obj(defaults.recipes)
      ? {
          recipes: Object.fromEntries(
            Object.entries(defaults.recipes).map(([recipe, own]) => [
              recipe,
              obj(own)
                ? Object.fromEntries(Object.entries(own).filter(([key]) => !declarations(recipe).includes(key)))
                : own,
            ]),
          ),
        }
      : {}),
  };
} /**
 * `declarations` says which inputs of a recipe are declarations (src/recipe-context.ts recipeDeclarations, which this module may not import:
 * it would make the recipe catalog a dependency of the playbooks). When it is given, a playbook that names one under its defaults is refused.
 */
export function validatePlaybook(p: JsonObject, declarations?: (recipeId?: string) => string[]) {
  noSecrets(p);
  if (p.report_presentation !== undefined) presentationStyle(p.report_presentation);
  // r25-violations-waves-3d: every broken rule at once; a rule that reads a field waits for that field's shape.
  const set = violationSet('INVALID_PROFILE', [], true),
    shaped: Record<string, boolean> = {};
  for (const key of ['utm', 'defaults', 'templates', 'variables', 'conversion_mappings'])
    shaped[key] = set.rule(key, () => {
      if (p[key] !== undefined && !obj(p[key])) bad(key + ' must be a named object.', 'INVALID_PROFILE');
    });
  set.rule('naming', () => {
    if (p.naming !== undefined && typeof p.naming !== 'string' && !obj(p.naming))
      bad('Use a naming template or named templates.', 'INVALID_PROFILE');
  });
  if (shaped.utm)
    for (const [key, value] of Object.entries(p.utm ?? {}))
      set.rule('utm.' + key, () => {
        if (
          !['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'utm_id'].includes(key) ||
          typeof value !== 'string' ||
          value.length > 2048
        )
          bad('Use supported UTM names and string templates up to 2,048 characters.', 'INVALID_PROFILE');
      });
  if (shaped.templates) {
    // The count is a size limit: past it the checks stop.
    if (
      !set.rule('templates', () => {
        if (Object.keys(p.templates ?? {}).length > 50)
          bad('Keep at most 50 named campaign templates.', 'INVALID_PROFILE');
      })
    )
      set.done();
    for (const [name, steps] of Object.entries(p.templates ?? {}))
      set.rule('templates.' + name, () => {
        if (!Array.isArray(steps) || !steps.length || steps.length > 50 || steps.some(s => !obj(s)))
          bad('Each template needs 1–50 explicit campaign steps.', 'INVALID_PROFILE');
      });
  }
  const recipesOk =
      !shaped.defaults ||
      set.rule('defaults.recipes', () => {
        if (
          p.defaults?.recipes !== undefined &&
          (!obj(p.defaults.recipes) || Object.values(p.defaults.recipes).some(v => !obj(v)))
        )
          bad('Recipe defaults are objects keyed by recipe ID.', 'INVALID_PROFILE');
      }),
    // Shared defaults apply to every recipe that takes the field (CMP-06).
    commonOk =
      !shaped.defaults ||
      set.rule('defaults.common', () => {
        if (p.defaults?.common !== undefined && !obj(p.defaults.common))
          bad('Shared defaults (defaults.common) are a named object.', 'INVALID_PROFILE');
      });
  // A declaration is the person's own statement in each brief, never a default (R2.5 field3 fix round, the lead's review S2-2): a playbook that
  // names one under its defaults is refused when it is saved, so an administrator learns it then. Only the names of the fields are reported.
  if (declarations && shaped.defaults && recipesOk && commonOk)
    set.rule('defaults', () => {
      const fields = playbookDeclarations(p, declarations);
      if (fields.length)
        bad(
          'A client playbook cannot supply a declaration; each brief states it. The details name the fields.',
          'INVALID_PROFILE',
          {
            fields,
          },
        );
    });
  set.done();
}
/**
 * A saved playbook's preview, or a draft's. With `declarations` (src/recipe-context.ts recipeDeclarations), a playbook that names declarations under its
 * defaults, saved before they were refused, lists none of them as a default: the preview says they are ignored and which (the lead's review S3-5).
 */
export function previewPlaybook(
  profile: JsonObject,
  input: JsonObject,
  declarations?: (recipeId?: string) => string[],
): JsonObject {
  validate(input, ['variables', 'destination_url', 'template']);
  if (input.variables !== undefined && !obj(input.variables)) bad('Preview variables must be a named object.');
  const variables = {...(profile.variables ?? {}), ...(input.variables ?? {}), profile};
  noSecrets(variables);
  const resolved = expandTemplate({naming: profile.naming ?? '', utm: profile.utm ?? {}}, variables);
  let destination: string | null = null;
  if (input.destination_url) {
    let url: URL;
    try {
      url = new URL(input.destination_url);
    } catch {
      return bad('Use an absolute HTTPS landing page URL.');
    }
    if (url.protocol !== 'https:' || url.username || url.password)
      bad('Use an HTTPS landing page without embedded credentials.');
    // The same tagging recipe plans apply (CMP-06), so this preview and a recipe preview show the same URL.
    destination = tagLandingPage(
      input.destination_url,
      Object.fromEntries(Object.entries(resolved.utm).map(([key, value]) => [key, String(value)])),
    ).result;
  }
  const steps = input.template ? profile.templates?.[input.template] : undefined;
  if (input.template && !steps) bad('Choose a saved template from this profile.');
  const ignored = declarations ? playbookDeclarations(profile, declarations) : [];
  return {
    version: 1,
    profile: {id: profile.id ?? null, revision: profile.revision ?? null, name: profile.name},
    ...resolved,
    destination_url: destination,
    ...(steps ? {steps: expandTemplate(steps, variables)} : {}),
    bindings: profile.bindings ?? [],
    defaults: ignored.length ? defaultsWithoutDeclarations(profile.defaults, declarations!) : (profile.defaults ?? {}),
    ...(ignored.length
      ? {
          ignored_declarations: ignored,
          declarations_note:
            'Declarations in a playbook are ignored: each brief states them. The fields are listed in ignored_declarations.',
        }
      : {}),
    conversion_mappings: profile.conversion_mappings ?? {},
    report_presentation:
      profile.report_presentation === undefined ? null : presentationStyle(profile.report_presentation),
    fingerprint: fingerprint({profile, variables, template: input.template ?? null, destination_url: destination}),
    network_requests: 0,
    meaning:
      'Preview only. Defaults are copied into a new draft; existing plans and schedules keep their recorded profile revision. Account bindings do not grant access.',
  };
}
