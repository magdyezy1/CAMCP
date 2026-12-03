import type {JsonObject} from './types.js';

/** The `check` requirement `tracking: true`: one check from the same read (workspace check, live). */
export function trackingCheck(record: JsonObject): {pass: boolean | null; message: string} {
  const s = (record.summary ?? {}) as JsonObject;
  if (record.verdict === 'no_gaps')
    return {pass: true, message: 'No live entity on a goal that needs tracking lacks it.'};
  if (record.verdict === 'gaps_found')
    return {
      pass: false,
      message:
        String(s.missing) + ' live entities on a goal that needs tracking have none; read tracking_gaps for the list.',
    };
  return {
    pass: null,
    message:
      record.verdict === 'not_applicable'
        ? 'This provider has no tracking pixel or tag to check (it measures through its own attribution), so tracking is not checked.'
        : record.verdict === 'unavailable'
          ? 'This provider’s API names no tracking field, so tracking is not checked.'
          : 'Tracking could not be read completely, so it is not passed.',
  };
}
