import { Star } from "lucide-react";
import type { getInstructorDashboard } from "~/services/analyticsService";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import { StatTile } from "~/components/stat-tile";
import { formatPercent } from "~/lib/utils";
import { MAX_RATING } from "~/lib/ratings";

// Only types come from analyticsService: a runtime import would pull the
// database driver into the browser bundle.

type TeachingQuality = ReturnType<typeof getInstructorDashboard>["teachingQuality"];

export function TeachingQualitySection({
  teachingQuality,
}: {
  teachingQuality: TeachingQuality;
}) {
  const { completionRate, ratings, quizzes } = teachingQuality;

  return (
    <section>
      <h2 className="mb-4 text-xl font-semibold">Teaching quality</h2>

      <div className="grid gap-4 sm:grid-cols-2">
        <StatTile
          label="Completion rate"
          value={percentOrDash(completionRate.rate)}
          note={
            completionRate.rate === null
              ? "All time · No enrollments yet"
              : `All time · ${completionRate.completed} of ${completionRate.total} enrollments completed`
          }
        />

        <StatTile
          label="Average rating"
          value={ratings.average === null ? "—" : `${ratings.average.toFixed(1)} / ${MAX_RATING}`}
          note={
            ratings.average === null
              ? "All time · No ratings yet"
              : `All time · ${ratings.count} ${ratings.count === 1 ? "rating" : "ratings"}`
          }
        >
          {ratings.count > 0 && (
            <ul className="mt-3 space-y-1" aria-label="Rating distribution">
              {[...ratings.distribution].reverse().map(({ stars, count }) => (
                <li key={stars} className="flex items-center gap-2 text-xs">
                  <span className="flex w-8 shrink-0 items-center gap-0.5 tabular-nums">
                    {stars}
                    <Star className="size-3 fill-current text-amber-500" aria-label="stars" />
                  </span>
                  <span className="h-1.5 flex-1 rounded-full bg-muted">
                    <span
                      className="block h-1.5 rounded-full bg-amber-500"
                      style={{ width: `${(count / ratings.count) * 100}%` }}
                    />
                  </span>
                  <span className="w-6 shrink-0 text-right tabular-nums text-muted-foreground">
                    {count}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </StatTile>
      </div>

      <Card className="mt-4">
        <CardHeader>
          <CardTitle>Quizzes</CardTitle>
          <CardDescription>
            Attempts in this range, including retries. Low scores or pass rates can
            flag a quiz that is too hard; near-perfect ones, too easy.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {quizzes.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              These courses have no quizzes yet.
            </p>
          ) : (
            <table className="w-full text-sm">
              <thead className="text-left text-muted-foreground">
                <tr className="border-b">
                  <th className="py-2 font-medium">Quiz</th>
                  <th className="py-2 font-medium">Course</th>
                  <th className="py-2 text-right font-medium">Attempts</th>
                  <th className="py-2 text-right font-medium">Avg. score</th>
                  <th className="py-2 text-right font-medium">Pass rate</th>
                </tr>
              </thead>
              <tbody>
                {quizzes.map((quiz) => (
                  <tr key={quiz.quizId} className="border-b last:border-0">
                    <td className="py-2">{quiz.quizTitle}</td>
                    <td className="py-2 text-muted-foreground">{quiz.courseTitle}</td>
                    <td className="py-2 text-right tabular-nums">{quiz.attemptCount}</td>
                    <td className="py-2 text-right tabular-nums">
                      {percentOrDash(quiz.averageScore)}
                    </td>
                    <td className="py-2 text-right tabular-nums">
                      {percentOrDash(quiz.passRate)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>
    </section>
  );
}

/** "—" stands in for a rate that has nothing to divide by. */
function percentOrDash(fraction: number | null): string {
  return fraction === null ? "—" : formatPercent(fraction);
}
