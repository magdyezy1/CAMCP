// r25-auto-finish: the check that no other client's data is in an answer, for a synthetic ID of three to five digits.
//
// A bare /333/ over a whole stringified answer also matches the 333 inside a 13-digit timestamp, a request or review ID, or a hash that the answer holds, so
// such a check fails on about one run in a hundred. These patterns match the ID as a whole token instead: not inside a longer number, a word, a hex hash or
// a decimal, and in every form the code writes an ID in ("333", accounts/333, act_333, fingerprint-333, ?accountId=333, "account 333.").

const escape = text => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** An ID, or any of several, as a whole token. */
export const wholeId = (...ids) =>
  new RegExp('(?<![0-9A-Za-z.])(?:' + ids.map(escape).join('|') + ')(?![0-9A-Za-z]|\\.[0-9])');

/** The words a leak would carry (`rest`, as the check had them) or any of `ids` as whole tokens. */
export const leakPattern = (rest, ...ids) => new RegExp(rest.source + '|' + wholeId(...ids).source, rest.flags);
