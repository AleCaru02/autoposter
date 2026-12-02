import { z } from "zod";

export const GBP_PERFORMANCE_METRICS = [
  "BUSINESS_IMPRESSIONS_DESKTOP_SEARCH",
  "BUSINESS_IMPRESSIONS_MOBILE_SEARCH",
  "BUSINESS_IMPRESSIONS_DESKTOP_MAPS",
  "BUSINESS_IMPRESSIONS_MOBILE_MAPS",
  "WEBSITE_CLICKS",
  "CALL_CLICKS",
  "BUSINESS_DIRECTION_REQUESTS",
] as const;

const dayMs = 86_400_000;
const dateKey = (date: Date) => date.toISOString().slice(0, 10);

const datedValue = z.object({
  date: z.object({ year: z.number().int().min(2000).max(9999), month: z.number().int().min(1).max(12), day: z.number().int().min(1).max(31) }),
  // Google omits the value for a date it explicitly reports as zero.
  value: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().safe()).optional(),
});
const performanceSchema = z.object({
  multiDailyMetricTimeSeries: z.array(z.object({
    dailyMetricTimeSeries: z.array(z.object({
      dailyMetric: z.string(),
      dailySubEntityType: z.unknown(),
      timeSeries: z.object({ datedValues: z.array(datedValue).default([]) }),
    })).default([]),
  })).default([]),
});

export function gbpPerformanceRange(now = new Date(), days = 30) {
  const end = new Date(Date.parse(dateKey(now)) - 2 * dayMs);
  const start = new Date(end.getTime() - (days - 1) * dayMs);
  return { startDate: dateKey(start), endDate: dateKey(end) };
}

export function gbpPerformanceUrl(location: string, range: ReturnType<typeof gbpPerformanceRange>, metrics: readonly string[] = GBP_PERFORMANCE_METRICS) {
  const id = location.replace(/^locations\//, "");
  if (!/^\d+$/.test(id)) throw new Error("GBP_LOCATION_MISSING");
  const url = new URL(`https://businessprofileperformance.googleapis.com/v1/locations/${id}:fetchMultiDailyMetricsTimeSeries`);
  for (const metric of metrics) url.searchParams.append("dailyMetrics", metric);
  for (const [prefix, date] of [["startDate", range.startDate], ["endDate", range.endDate]] as const) {
    const [year, month, day] = date.split("-");
    url.searchParams.set(`dailyRange.${prefix}.year`, String(Number(year)));
    url.searchParams.set(`dailyRange.${prefix}.month`, String(Number(month)));
    url.searchParams.set(`dailyRange.${prefix}.day`, String(Number(day)));
  }
  return url;
}

export function summarizeGbpPerformance(payload: unknown, range: ReturnType<typeof gbpPerformanceRange>) {
  const groups = performanceSchema.parse(payload).multiDailyMetricTimeSeries;
  const observed = new Map<string, Map<string, number>>(GBP_PERFORMANCE_METRICS.map(key => [key, new Map()]));
  for (const { dailyMetricTimeSeries } of groups) {
    for (const series of dailyMetricTimeSeries) {
      const values = observed.get(series.dailyMetric);
      if (!values || series.dailySubEntityType) continue;
      for (const { date: { year, month, day }, value } of series.timeSeries.datedValues) {
        const date = new Date(Date.UTC(year, month - 1, day));
        if (date.getUTCDate() !== day) continue;
        const key = dateKey(date);
        if (key >= range.startDate && key <= range.endDate) values.set(key, value ?? 0);
      }
    }
  }
  return {
    ...range,
    metrics: GBP_PERFORMANCE_METRICS.map(key => {
      const values = observed.get(key)!;
      return { key, days: values.size, total: values.size ? [...values.values()].reduce((sum, value) => sum + value, 0) : null };
    }),
  };
}
