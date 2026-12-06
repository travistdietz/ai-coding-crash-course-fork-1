import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import type {
  AnalyticsBucket,
  getInstructorDashboard,
} from "~/services/analyticsService";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "~/components/ui/chart";
import { formatUsd } from "~/lib/utils";

// Only types come from analyticsService: a runtime import would pull the
// database driver into the browser bundle.

type Dashboard = ReturnType<typeof getInstructorDashboard>;
type BusinessHealth = Dashboard["businessHealth"];

const trendChartConfig = {
  count: { label: "Enrollments", color: "var(--chart-1)" },
} satisfies ChartConfig;

export function BusinessHealthSection({
  businessHealth,
  bucket,
}: {
  businessHealth: BusinessHealth;
  bucket: AnalyticsBucket;
}) {
  const { revenue, newEnrollments, totalActiveStudents, revenueByCountry, enrollmentTrend } =
    businessHealth;

  return (
    <section>
      <h2 className="mb-4 text-xl font-semibold">Business health</h2>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Revenue" value={formatUsd(revenue.total)} />
        <StatTile label="New enrollments" value={newEnrollments.toLocaleString("en-US")} />
        <StatTile
          label="Total active students"
          value={totalActiveStudents.toLocaleString("en-US")}
          note="All time"
        />
        <StatTile
          label="Average sale price"
          value={revenue.averagePrice === null ? "—" : formatUsd(revenue.averagePrice)}
          note={revenue.averagePrice === null ? "No sales in this range" : undefined}
        />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Enrollment trend</CardTitle>
            <CardDescription>
              New enrollments per {bucket}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ChartContainer config={trendChartConfig} className="h-64 w-full">
              <BarChart data={enrollmentTrend} accessibilityLayer>
                <CartesianGrid vertical={false} />
                <XAxis
                  dataKey="bucketStart"
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={formatBucketDate}
                  minTickGap={16}
                />
                <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={32} />
                <ChartTooltip
                  content={
                    <ChartTooltipContent
                      labelFormatter={(value) =>
                        bucket === "day"
                          ? formatBucketDate(String(value))
                          : `Week of ${formatBucketDate(String(value))}`
                      }
                    />
                  }
                />
                <Bar dataKey="count" fill="var(--color-count)" radius={2} />
              </BarChart>
            </ChartContainer>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Revenue by country</CardTitle>
            <CardDescription>Purchases in this range</CardDescription>
          </CardHeader>
          <CardContent>
            {revenueByCountry.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                No sales in this range.
              </p>
            ) : (
              <table className="w-full text-sm">
                <thead className="text-left text-muted-foreground">
                  <tr className="border-b">
                    <th className="py-2 font-medium">Country</th>
                    <th className="py-2 text-right font-medium">Purchases</th>
                    <th className="py-2 text-right font-medium">Revenue</th>
                    <th className="py-2 text-right font-medium">Avg. price</th>
                  </tr>
                </thead>
                <tbody>
                  {revenueByCountry.map((row) => (
                    <tr key={row.country} className="border-b last:border-0">
                      <td className="py-2">{row.country}</td>
                      <td className="py-2 text-right tabular-nums">{row.purchaseCount}</td>
                      <td className="py-2 text-right tabular-nums">{formatUsd(row.revenue)}</td>
                      <td className="py-2 text-right tabular-nums">
                        {formatUsd(row.averagePrice)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </CardContent>
        </Card>
      </div>
    </section>
  );
}

function StatTile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <Card className="gap-2">
      <CardHeader>
        <CardDescription>{label}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-semibold tabular-nums">{value}</div>
        {note && <p className="mt-1 text-xs text-muted-foreground">{note}</p>}
      </CardContent>
    </Card>
  );
}

/** "2026-06-08" → "Jun 8". Pinned to UTC so server and client render the same text. */
function formatBucketDate(bucketStart: string): string {
  return new Date(`${bucketStart}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}
