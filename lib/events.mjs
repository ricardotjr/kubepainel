import { apiPath, getJSON } from './cluster.mjs';

/** Evento do cluster no formato da tela, igual para a API antiga e a nova. */
export const eventView = (e) => ({
  type: e.type, reason: e.reason, message: e.message ?? e.note ?? '', count: e.series?.count ?? e.count ?? 1,
  last: e.series?.lastObservedTime ?? e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp,
  first: e.firstTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp,
  kind: e.involvedObject?.kind, gv: e.involvedObject?.apiVersion || undefined, name: e.involvedObject?.name, ns: e.involvedObject?.namespace ?? '',
  source: e.source?.component || e.reportingComponent || '',
});
export const byLast = (a, b) => String(b.last).localeCompare(String(a.last));

/** Eventos de um componente, dos pods dele e dos donos intermediários. related: resposta de relatedPods. */
export async function relatedEvents(ctx, ref, { obj, pods, owners }) {
  const wanted = new Set([`${obj.kind}/${ref.name}`, ...owners, ...pods.map((p) => `Pod/${p.metadata.name}`)]);
  const r = await getJSON(ctx, apiPath({ gv: 'v1', resource: 'events', ns: ref.ns }, wanted.size === 1 ? { fieldSelector: `involvedObject.name=${ref.name}` } : { limit: 5000 }));
  return (r.items ?? []).map(eventView).filter((e) => wanted.has(`${e.kind}/${e.name}`)).sort(byLast);
}
