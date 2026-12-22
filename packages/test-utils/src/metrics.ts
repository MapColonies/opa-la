import type { Registry } from 'prom-client';

/**
 * Reads the value of one series from a prom-client registry, as /metrics would expose it.
 * Histogram parts are found by their full name, such as `<name>_count` or `<name>_bucket`.
 * @param registry - The registry the metric is registered on.
 * @param name - The series name.
 * @param labels - Labels the series must have; other labels are ignored.
 * @returns The value, or undefined when no series matches.
 */
export async function metricValue(registry: Registry, name: string, labels: Record<string, string>): Promise<number | undefined> {
  const values = (await registry.getMetricsAsJSON()).flatMap((metric) =>
    metric.values.map((value) => ({ ...value, name: (value as { metricName?: string }).metricName ?? metric.name }))
  );
  return values.find((value) => value.name === name && Object.entries(labels).every(([key, expected]) => value.labels[key] === expected))?.value;
}
