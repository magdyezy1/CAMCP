function renderReportReconciliation(out) {
  const labels = {
    spend: uiText('Spend'),
    impressions: uiText('Impressions'),
    clicks: uiText('Clicks'),
    conversions: uiText('Conversions'),
    conversion_value: uiText('Conversion value'),
  };
  const value = v => (v === null || v === undefined ? esc(uiText('Unknown')) : `<bdi dir="ltr">${esc(v)}</bdi>`);
  const withinTolerance = out.matched && out.differences.some(d => d.difference !== null && Number(d.difference) !== 0);
  const retained = out.comparison_kind === 'retained_reports' && out.context_compatible === true;
  const declared = out.comparison_kind === 'declared_reference' && out.context_compatible === true;
  return `<section class="panel"><h2>${esc(uiText('Reconciliation'))}</h2><p class="notice">${esc(declared ? uiText('Declared reference settings align. The file provenance, entities, filters and attribution rules have not been independently verified.') : retained ? uiText('Retained report settings align. These are saved measurement declarations, not independent verification of provider attribution or an external export.') : uiText('Numerical agreement only. The reference account, dates, currency, timezone and attribution have not been checked.'))}</p><p><strong>${esc(out.matched ? (withinTolerance ? uiText('Compared totals agree within tolerance') : uiText('Compared totals match')) : uiText('Review differences or missing values'))}</strong></p><div class="data-scroll"><table class="review-table"><caption>${esc(uiText('Exact differences: current report minus reference'))}</caption><thead><tr><th scope="col">${esc(uiText('Metric'))}</th><th scope="col">${esc(uiText('Current report'))}</th><th scope="col">${esc(uiText('Reference'))}</th><th scope="col">${esc(uiText('Difference'))}</th><th scope="col">${esc(uiText('Tolerance'))}</th><th scope="col">${esc(uiText('Result'))}</th></tr></thead><tbody>${out.differences.map(d => `<tr><th scope="row">${esc(labels[d.metric] ?? d.metric)}</th><td>${value(d.actual)}</td><td>${value(d.reference)}</td><td>${value(d.difference)}</td><td>${value(d.tolerance ?? out.reference?.tolerance?.[d.metric] ?? '0')}</td><td>${esc(d.matched === null ? uiText('Unknown') : d.matched ? (d.difference !== null && Number(d.difference) !== 0 ? uiText('Within tolerance') : uiText('Matches')) : uiText('Differs'))}</td></tr>`).join('')}</tbody></table></div>${recordDetails(out, uiText('Comparison sources and definitions'))}</section>`;
}
/** DEC-01: frozen recommendations show their as-of time, and are flagged expired at display time after 48 hours. */
function reportRecommendationAsOf(row) {
  const r = row.recommendation ?? {},
    asOf = typeof r.as_of === 'number' ? r.as_of : row.captured_at,
    validUntil =
      typeof r.valid_until === 'number'
        ? r.valid_until
        : typeof row.captured_at === 'number'
          ? row.captured_at + 48 * 3600000
          : null;
  if (typeof asOf !== 'number') return '';
  const expired = validUntil !== null && Date.now() > validUntil;
  return `<small class="recommendation-as-of">${esc(uiText('As of {date}', {date: date(asOf)}))}${expired ? ` · <strong>${esc(uiText('Expired — refresh before acting'))}</strong>` : ''}</small>`;
}
// Source warnings and report explanations are shown as the server wrote them; provider diagnostics and user content
// keep their original text.
function uiSourceWarning(value) {
  return String(value ?? '');
}
function uiReportExplanation(value) {
  return String(value ?? '');
}
function uiRecommendationReason(recommendation) {
  const message = recommendation.reason_localization;
  if (
    recommendation.decision === 'needs_target' &&
    message?.key === 'target_required' &&
    typeof message.kpi === 'string' &&
    typeof message.currency === 'string'
  )
    return uiText('Set a {kpi} target in {currency} for this objective or campaign.', {
      kpi: message.kpi,
      currency: message.currency,
    });
  return uiReportExplanation(recommendation.reason);
}
const reportAnalysisLabels = {
  data_quality: 'Data quality',
  budget_pacing: 'Budget pacing',
  search_waste: 'Search waste',
  possible_creative_fatigue: 'Possible creative fatigue',
  cpa_above_target: 'CPA above target',
  spend_anomaly: 'Spend anomaly',
  bounded_budget_proposal: 'Bounded budget proposal',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};
function uiAnalysisLabel(value) {
  return Object.hasOwn(reportAnalysisLabels, value)
    ? uiText(reportAnalysisLabels[value])
    : String(value ?? '').replaceAll('_', ' ');
}
function reportTargetContext(objective, context = {}) {
  const flag = (key, label) =>
    `<label>${label}<select data-target-context="${objective}:${key}">${[
      ['', uiText('Not supplied')],
      ['true', uiText('Yes')],
      ['false', uiText('No')],
    ]
      .map(
        ([value, text]) =>
          `<option value="${value}" ${String(context[key] ?? '') === value ? 'selected' : ''}>${text}</option>`,
      )
      .join('')}</select></label>`;
  return `<details><summary>${esc(uiText('Business context and constraints'))}</summary><div class="target-fields"><label>${esc(uiText('Context note'))}<textarea maxlength="1000" data-target-context="${objective}:note">${esc(context.note ?? '')}</textarea></label><label>${esc(uiText('Seasonal event or promotion'))}<input maxlength="1000" data-target-context="${objective}:seasonal_event" value="${esc(context.seasonal_event ?? '')}"></label>${flag('recent_change', uiText('Recent campaign or business change?'))}${flag('tracking_verified', uiText('Tracking verified?'))}${flag('capacity_available', uiText('Capacity available for growth?'))}${flag('budget_available', uiText('Budget available for growth?'))}<label>${esc(uiText('Current daily budget'))}<input type="number" min="0" step="any" data-target-context="${objective}:current_daily_budget" value="${context.current_daily_budget ?? ''}"></label><label>${esc(uiText('Maximum daily budget'))}<input type="number" min="0" step="any" data-target-context="${objective}:maximum_daily_budget" value="${context.maximum_daily_budget ?? ''}"></label><label>${esc(uiText('Secondary KPI'))}<select data-target-secondary="${objective}:kpi"><option value="">${esc(uiText('None supplied'))}</option>${['roas', 'cpa', 'ctr', 'conversion_rate', 'cpc'].map(k => `<option value="${k}" ${context.secondary_kpi?.kpi === k ? 'selected' : ''}>${k.toUpperCase()}</option>`).join('')}</select></label><label>${esc(uiText('Secondary target'))}<input type="number" min="0.000001" step="any" data-target-secondary="${objective}:target" value="${context.secondary_kpi?.target ?? ''}"></label><label>${esc(uiText('Secondary direction'))}<select data-target-secondary="${objective}:direction"><option value="higher" ${context.secondary_kpi?.direction === 'higher' ? 'selected' : ''}>${esc(uiText('Higher is better'))}</option><option value="lower" ${context.secondary_kpi?.direction === 'lower' ? 'selected' : ''}>${esc(uiText('Lower is better'))}</option></select></label></div><p class="form-note">${esc(uiText('Context is supplied by you. AMCP does not infer seasonal effects or causal impact.'))}</p></details>`;
}
function readTargetContext(objective) {
  const out = {};
  for (const el of document.querySelectorAll('[data-target-context]')) {
    const [id, key] = el.dataset.targetContext.split(':');
    if (id !== objective || el.value === '') continue;
    out[key] = ['current_daily_budget', 'maximum_daily_budget'].includes(key)
      ? Number(el.value)
      : ['recent_change', 'tracking_verified', 'capacity_available', 'budget_available'].includes(key)
        ? el.value === 'true'
        : el.value;
  }
  const s = {};
  for (const el of document.querySelectorAll('[data-target-secondary]')) {
    const [id, key] = el.dataset.targetSecondary.split(':');
    if (id === objective) s[key] = key === 'target' ? Number(el.value) : el.value;
  }
  if (s.kpi) out.secondary_kpi = s;
  return out;
}
/** Separate native result totals. */
function reportResultObjective(result) {
  return result.objective === 'unknown' ? uiText('Unknown') : result.objective;
}
function reportObjectiveResults(row) {
  return html`${(row.results_by_objective ?? []).map(
    result =>
      html`<p><bdi data-native>${reportResultObjective(result)}</bdi> · ${uiText(result.result_definition)}: ${result.value === null ? '—' : uiNumber(result.value)}</p>`,
  )}${(row.other_results ?? []).map(
    result =>
      html`<p>${uiText('Other results, from campaigns with no activity in this window')}: <bdi data-native>${reportResultObjective(result)}</bdi> · ${uiText(result.result_definition)}: ${uiNumber(result.value)}</p>`,
  )}`;
}
function reportQualityDetails(source, report) {
  const q = source.quality;
  // RPT-05: a failed source records no quality metadata. "Legacy" is kept for snapshots from before source contracts.
  if (!q)
    return `<p class="form-note">${esc(
      source.error
        ? uiText('No quality metadata — source failed.')
        : report?.config?.source_contract_version
          ? uiText('Measurement-quality metadata was not recorded for this source.')
          : uiText('Legacy snapshot: measurement-quality metadata was not recorded.'),
    )}</p>`;
  const labels = [
    q.sampled ? uiText('Sampled') : '',
    q.thresholded ? uiText('Thresholded') : '',
    q.data_loss ? uiText('Aggregation loss') : '',
    q.truncated ? uiText('Truncated by GA4') : '',
    q.restricted_metrics?.length ? uiText('Restricted: {metrics}', {metrics: q.restricted_metrics.join(', ')}) : '',
    q.metric_rounding ? uiText('Provider values rounded to nine decimal places') : '',
    q.reporting_window_declared_complete === false ? uiText('Reporting window declared incomplete') : '',
    q.open_window ? uiText('Includes an in-progress day') : '',
    q.scope_limitations?.includes('ga4_unattributed_sessions')
      ? uiText('Scope limit: sessions without a GA4 campaign ID')
      : '',
    q.scope_limitations?.includes('search_console_top_rows') ? uiText('Scope limit: Search Console top rows only') : '',
    q.omitted_as_zero?.length
      ? uiText('Counted as 0 where the platform omitted the value: {metrics}', {metrics: q.omitted_as_zero.join(', ')})
      : '',
  ].filter(Boolean);
  return `<p class="form-note">${esc(labels.join(' · ') || uiText('No additional source-quality flags recorded.'))}</p><details${reportSourceIsCompact(source) ? ` data-report-lineage="${esc(source.source_ref)}"` : ''}><summary>${esc(uiText('Quality and source evidence'))}</summary>${reportSourceIsCompact(source) ? '<div data-report-details-body></div>' : `<pre>${esc(JSON.stringify({quality: q, lineage: source.lineage, query_fingerprint: source.query_fingerprint}, null, 2))}</pre>`}</details>`;
}
/** A v4 source of a compact answer: its lineage is not in the answer (include.lineage returns it), so its evidence loads when it is opened. */
const reportSourceIsCompact = source =>
  source.lineage === undefined && source.projection !== undefined && source.source_ref !== undefined;
function refreshRecentReports(report) {
  overviewState.history = [
    {...report, rows: undefined},
    ...overviewState.history.filter(r => r.id !== report.id),
  ].slice(0, 50);
  const section = document.querySelector('.report-history');
  if (!section) return;
  section.innerHTML = renderOverviewHistory(
    overviewState.history,
    typeof session !== 'undefined' && session.workspaceRole === 'viewer',
  );
  bindOverviewHistory();
}
/** The platform's own word for a reporting level (Ad squad, Line item, Creative), from the server's level table. */
function reportLevelName(platformId, levelId) {
  const platform = (overviewState.bootstrap?.platforms ?? []).find(p => p.id === platformId),
    label = (platform?.entity_levels ?? platform?.reporting_v4?.levels ?? []).find(
      level => level.id === levelId,
    )?.label;
  return label ? uiText(label) : pretty(levelId);
}
/**
 * " · Reporting level: Ad": the level a summary card covers, so cards of one account's levels are never alike, and
 * " · Rolled up from selected ads" when its totals are rolled up from selected children, never a native total (F-L5-11).
 */
function reportCardLevel(r, g) {
  const id = g.entity_level ?? (r.config?.contract_version === 'overview-config-v4' ? 'campaign' : null);
  return (
    (id ? ' · ' + uiText('Reporting level: {level}', {level: reportLevelName(g.platform, id)}) : '') +
    (g.aggregation?.label ? ' · ' + uiText(g.aggregation.label) : '')
  );
}
/** A decimal for display only, a line's height or a bar's length: the exact text stays the data (F-L5-26). */
function reportDisplayNumber(value) {
  const number = typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value) ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? number : NaN;
}
/**
 * What a total or ratio was calculated from: a sum's known units, or the units that have every value a ratio needs, and
 * whether the units are the provider's own rows (`native_measurements`) or the report's. Reads the coverage of this build
 * ({known_rows, total_rows, basis}) and of earlier ones ({known, total}) here and nowhere else; earlier builds called
 * every unit a native measurement, so only a count with this build's `total_rows` is believed.
 */
function reportCoverageCounts(coverage) {
  if (!coverage || typeof coverage !== 'object') return null;
  const known = coverage.known_rows ?? coverage.known_pairs ?? coverage.known,
    total = coverage.total_rows ?? coverage.total;
  return Number.isInteger(known) && Number.isInteger(total)
    ? {known, total, measurements: coverage.total_rows !== undefined && coverage.basis === 'native_measurements'}
    : null;
}
/** "2 of 3 rows" (or "measurements") for a figure calculated from some of its units; nothing for one calculated from all, or unavailable. */
function reportCoverageLabel(coverage) {
  const counts = coverage?.unavailable_reason ? null : reportCoverageCounts(coverage);
  if (!counts || counts.known >= counts.total) return '';
  return counts.measurements
    ? uiText('{known} of {count} measurements', {known: uiNumber(counts.known), count: uiNumber(counts.total)})
    : uiPlural(counts.total, '{known} of {count} row', '{known} of {count} rows', {known: uiNumber(counts.known)});
}
/** One figure of a summary card, with the rows it was calculated from when that is fewer than all of them. */
function reportSummaryFigure(g, key, label) {
  const coverage = reportCoverageLabel(g.metrics_coverage?.[key]);
  return html`<span>${label}<strong>${metricFormat(key, g.metrics?.[key], g.currency)}</strong>${coverage ? html`<small class="report-coverage">${coverage}</small>` : ''}</span>`;
}
/** Why a figure is unavailable although its rows are known (src/report-summary.ts). */
function reportUnavailableNote(reason, labels) {
  const metrics = uiList(labels);
  switch (reason) {
    case 'unknown_currency':
      return uiText('{metrics} are not added: the rows are in different or unknown currencies.', {metrics});
    case 'non_additive_inputs':
      return uiText('{metrics} cannot be calculated from several rows.', {metrics});
    case 'calculation_limit':
      return uiText('{metrics} are not calculated: they exceed what one report may calculate.', {metrics});
    default:
      return '';
  }
}
/**
 * Says what the "n of m rows" labels of a card mean, so its figures reconcile: a sum leaves out the rows with no value
 * (never counting them as 0), and a ratio divides only the rows that have everything it needs, so it need not equal
 * one total divided by another.
 */
function reportSummaryCoverageNotes(g, figures) {
  const sums = [],
    ratios = [],
    unavailable = new Map();
  for (const [key, label] of figures) {
    const coverage = g.metrics_coverage?.[key];
    if (coverage?.unavailable_reason)
      unavailable.set(coverage.unavailable_reason, [...(unavailable.get(coverage.unavailable_reason) ?? []), label]);
    else if (reportCoverageLabel(coverage)) (coverage.known_pairs !== undefined ? ratios : sums).push(label);
  }
  const notes = [
    sums.length
      ? uiText('Some rows have no value for {metrics}. They are left out of the total and never counted as 0.', {
          metrics: uiList(sums),
        })
      : '',
    ratios.length
      ? uiText(
          'Ratios ({metrics}) use only the rows that have every value they need, so they can differ from one total divided by another.',
          {metrics: uiList(ratios)},
        )
      : '',
    ...[...unavailable].map(([reason, labels]) => reportUnavailableNote(reason, labels)),
  ].filter(Boolean);
  return html`${notes.map(note => html`<p class="report-card-footer">${note}</p>`)}`;
}
/**
 * A percentage from the server's exact decimal text, cut and never rounded: whole percent, with more digits only where
 * the cut would read as 0 or as exactly 100 although the figure is not. A figure that differs from 100 never reads as
 * 100. Null for anything that is not a non-negative decimal.
 */
function reportPercent(value) {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(String(value ?? '').trim());
  if (!match) return null;
  const whole = match[1].replace(/^0+(?=\d)/, ''),
    fraction = (match[2] ?? '').replace(/0+$/, ''),
    hides = digits => !/[1-9]/.test(fraction.slice(0, digits)) && fraction !== '' && (whole === '0' || whole === '100');
  let digits = 0;
  while (digits < fraction.length && hides(digits)) digits++;
  return uiDecimal(whole + (digits ? '.' + fraction.slice(0, digits) : ''), {maximumFractionDigits: digits}) + '%';
}
/** The reason a cross-level pair cannot be compared (the server's closed set, src/report-level-reconciliation.ts). */
function reportLevelCheckReason(code) {
  switch (code) {
    case 'derived_parent_population':
      return uiText('the parent rows are rolled up from the selected child rows');
    case 'different_or_unavailable_windows':
      return uiText('the levels cover different or unavailable date windows');
    case 'different_status_populations':
      return uiText('the levels include different statuses');
    case 'different_objective_populations':
      return uiText('an objective filter hides rows at one of the levels');
    case 'unknown_currency':
      return uiText('the currency is unknown');
    case 'missing_metric':
      return uiText('a level has no value for it');
    case 'level_failed':
      return uiText('a level could not be collected');
    default:
      return String(code ?? '').replaceAll('_', ' ');
  }
}
/**
 * One source's cross-level check in words (V2-RPT-06, D4). For each pair of levels: why metrics cannot be compared, how
 * far one level covers the other, which metrics are only partly known, and which agree. The percentage is the server's
 * decimal, cut and never rounded; a gap it rounds to exactly 100 is said to differ, never to cover everything.
 */
function reportLevelCheckLines(source, b) {
  const platformId = source.source?.platform,
    groups = new Map(),
    lower = text => text.toLocaleLowerCase(uiLocale),
    metric = item => uiText(b.metrics?.[item.metric]?.label ?? pretty(item.metric));
  for (const item of Array.isArray(source.cross_level) ? source.cross_level : []) {
    const key = JSON.stringify([
      item.currency ?? null,
      item.timezone ?? null,
      item.baseline?.level,
      item.comparison?.level,
    ]);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const lines = [];
  for (const group of groups.values()) {
    const baseline = reportLevelName(platformId, group[0].baseline?.level),
      comparison = reportLevelName(platformId, group[0].comparison?.level),
      state = name => group.filter(item => item.state === name),
      unavailable = new Map();
    for (const item of state('unavailable'))
      unavailable.set(item.unavailable_reason, [...(unavailable.get(item.unavailable_reason) ?? []), item]);
    for (const [reason, items] of unavailable)
      lines.push({
        text: uiText('{metrics} cannot be compared between {baseline} and {comparison} rows: {reason}.', {
          metrics: uiList(items.map(metric)),
          baseline,
          comparison,
          reason: reportLevelCheckReason(reason),
        }),
      });
    for (const item of state('gap')) {
      const exactHundred = /^100(?:\.0+)?$/.test(String(item.coverage_percent ?? '')),
        percent = exactHundred ? null : reportPercent(item.coverage_percent),
        values = {comparison, baseline: lower(baseline), metric: lower(metric(item)), percent};
      lines.push(
        percent === null
          ? {text: uiText('{comparison} rows and {baseline} rows differ on {metric}.', values)}
          : {
              text: String(item.delta).startsWith('-')
                ? uiText('{comparison} rows cover {percent} of {baseline} {metric}.', values)
                : uiText('{comparison} rows add up to {percent} of {baseline} {metric}.', values),
              exact: item.coverage_percent + '%',
            },
      );
    }
    if (state('partial').length)
      lines.push({
        text: uiText(
          '{metrics} could not be fully compared between {baseline} and {comparison} rows: some values are unknown, or a level was not fully collected.',
          {metrics: uiList(state('partial').map(metric)), baseline, comparison},
        ),
      });
    if (state('agree').length)
      lines.push({
        text: uiText('Levels agree on {metrics} ({baseline} and {comparison}).', {
          metrics: uiList(state('agree').map(item => lower(metric(item)))),
          baseline,
          comparison,
        }),
      });
  }
  return lines;
}
/** The cross-level check of each multi-level source, under the summary: do the levels agree, and where they do not, why. */
function renderReportLevelCheck(r) {
  const b = overviewState.bootstrap ?? {},
    blocks = (r.sources ?? [])
      .map(source => {
        const lines = reportLevelCheckLines(source, b),
          platform = (b.platforms ?? []).find(p => p.id === source.source?.platform);
        return lines.length
          ? html`<div class="report-level-check"><strong><bdi>${(platform?.name ?? source.source?.platform) + ' · ' + source.source?.account_id}</bdi></strong><ul>${lines.map(line => html`<li${line.exact ? html` title="${line.exact}"` : ''}>${line.text}</li>`)}</ul></div>`
          : '';
      })
      .filter(Boolean);
  return blocks.length
    ? html`<section class="report-level-checks" aria-label="${uiText('Level check')}">${blocks}</section>`
    : '';
}
