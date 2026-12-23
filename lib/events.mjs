/** Evento do cluster no formato da tela, igual para a API antiga e a nova. */
export const eventView = (e) => ({
  type: e.type, reason: e.reason, message: e.message ?? e.note ?? '', count: e.series?.count ?? e.count ?? 1,
  last: e.series?.lastObservedTime ?? e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp,
  first: e.firstTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp,
  kind: e.involvedObject?.kind, gv: e.involvedObject?.apiVersion || undefined, name: e.involvedObject?.name, ns: e.involvedObject?.namespace ?? '',
  source: e.source?.component || e.reportingComponent || '',
});
export const byLast = (a, b) => String(b.last).localeCompare(String(a.last));
