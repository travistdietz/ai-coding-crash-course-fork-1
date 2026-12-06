import {
  and,
  asc,
  count,
  countDistinct,
  desc,
  eq,
  gte,
  inArray,
  lte,
  sql,
  type SQL,
} from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { db } from "~/db";
import {
  courseRatings,
  courses,
  CourseStatus,
  enrollments,
  lessonProgress,
  LessonProgressStatus,
  lessons,
  modules,
  purchases,
  quizAttempts,
  quizzes,
} from "~/db/schema";
import { MAX_RATING, MIN_RATING } from "~/lib/ratings";
import { toCourseRatingSummary } from "~/services/courseRatingService";
import { type AnalyticsRange } from "~/lib/analytics";

// ─── Analytics Service ───
// Instructor analytics. `getInstructorDashboard` is the composing entry point:
// it resolves the scope (eligible courses, ownership, date window) and later
// calls the independent metric functions below, each of which can also be
// called on its own with the same scope (instructor, optional course, window).
// Two are tied to one view: lesson drop-off needs a single course, and the
// per-course summaries cover all courses, so each takes only what it uses.
// Windows are inclusive at both ends; money is in USD cents; rates and quiz
// scores are fractions in [0, 1], rounded to 3 decimals (0.1%).
// Uses positional parameters (project convention).

export type AnalyticsBucket = "day" | "week";

/** An inclusive [start, end] window of ISO timestamps, plus its trend bucket size. */
export type AnalyticsWindow = {
  start: string;
  end: string;
  bucket: AnalyticsBucket;
};

/** Per-range rules. `days` counts whole UTC days including today; `null` means since the earliest eligible course. */
const RANGE_RULES: Record<
  AnalyticsRange,
  { days: number | null; bucket: AnalyticsBucket }
> = {
  "7d": { days: 7, bucket: "day" },
  "30d": { days: 30, bucket: "day" },
  "90d": { days: 90, bucket: "week" },
  all: { days: null, bucket: "week" },
};

const DAY_MS = 24 * 60 * 60 * 1000;

const ELIGIBLE_STATUSES = [CourseStatus.Published, CourseStatus.Archived];

export class AnalyticsCourseNotFoundError extends Error {
  constructor() {
    super("Course not found");
    this.name = "AnalyticsCourseNotFoundError";
  }
}

/**
 * Resolves the instructor's analytics scope. Throws AnalyticsCourseNotFoundError
 * when `courseId` is not one of the instructor's published or archived courses.
 * `isEmpty` is true when the instructor has no eligible courses.
 */
export function getInstructorDashboard(
  instructorId: number,
  courseId: number | null,
  range: AnalyticsRange,
  now: Date = new Date()
) {
  const eligibleCourses = db
    .select({
      id: courses.id,
      title: courses.title,
      createdAt: courses.createdAt,
    })
    .from(courses)
    .where(
      and(
        eq(courses.instructorId, instructorId),
        inArray(courses.status, ELIGIBLE_STATUSES)
      )
    )
    .orderBy(asc(courses.title))
    .all();

  if (courseId !== null && !eligibleCourses.some((c) => c.id === courseId)) {
    throw new AnalyticsCourseNotFoundError();
  }

  const window = resolveWindow(range, now, eligibleCourses);

  return {
    isEmpty: eligibleCourses.length === 0,
    courses: eligibleCourses.map(({ id, title }) => ({ id, title })),
    selectedCourseId: courseId,
    range,
    window,
    businessHealth: {
      revenue: getRevenueSummary(instructorId, courseId, window),
      newEnrollments: getNewEnrollmentCount(instructorId, courseId, window),
      totalActiveStudents: getTotalActiveStudents(instructorId, courseId),
      revenueByCountry: getRevenueByCountry(instructorId, courseId, window),
      enrollmentTrend: getEnrollmentTrend(instructorId, courseId, window),
    },
    teachingQuality: {
      completionRate: getCompletionRate(instructorId, courseId),
      ratings: getRatingSummary(instructorId, courseId),
      quizzes: getQuizStats(instructorId, courseId, window),
      lessonDropOff:
        courseId === null ? null : getLessonDropOff(instructorId, courseId),
      courseSummaries:
        courseId === null ? getCourseSummaries(instructorId, window) : null,
    },
  };
}

/**
 * Windows are aligned to whole UTC days: "last N days" is the N calendar days
 * ending today, so it starts at midnight UTC N−1 days ago and ends at `now`.
 * "all" starts at midnight UTC on the earliest eligible course's creation day.
 */
function resolveWindow(
  range: AnalyticsRange,
  now: Date,
  eligibleCourses: { createdAt: string }[]
): AnalyticsWindow {
  const { days, bucket } = RANGE_RULES[range];
  const end = now.toISOString();

  if (days === null) {
    // With no eligible courses the dashboard renders its empty state, so the
    // window only needs to be well-formed.
    const earliest = eligibleCourses.reduce(
      (min, c) => (c.createdAt < min ? c.createdAt : min),
      end
    );
    return { start: startOfUtcDay(new Date(earliest)).toISOString(), end, bucket };
  }

  const today = startOfUtcDay(now);
  const start = new Date(today.getTime() - (days - 1) * DAY_MS).toISOString();
  return { start, end, bucket };
}

// ─── Business health metrics ───

/** Ids of the instructor's eligible courses, narrowed to `courseId` when given. */
function scopedCourseIds(instructorId: number, courseId: number | null) {
  return db
    .select({ id: courses.id })
    .from(courses)
    .where(
      and(
        eq(courses.instructorId, instructorId),
        inArray(courses.status, ELIGIBLE_STATUSES),
        courseId === null ? undefined : eq(courses.id, courseId)
      )
    );
}

/** Rows whose course is in scope and whose timestamp falls inside the window. */
function inScope(
  courseIdColumn: SQLiteColumn,
  timestampColumn: SQLiteColumn,
  instructorId: number,
  courseId: number | null,
  window: AnalyticsWindow
): SQL | undefined {
  return and(
    inArray(courseIdColumn, scopedCourseIds(instructorId, courseId)),
    gte(timestampColumn, window.start),
    lte(timestampColumn, window.end)
  );
}

/** Average of an integer cents column, rounded to the nearest cent. */
const averageCents = sql<number | null>`cast(round(avg(${purchases.amountPaid})) as integer)`;

/**
 * Revenue from purchases in the window. A team bulk purchase is a single
 * purchase row, so it counts once at its full amount; coupon redemptions are
 * not purchases. `averagePrice` is null when there are no sales.
 */
export function getRevenueSummary(
  instructorId: number,
  courseId: number | null,
  window: AnalyticsWindow
) {
  return db
    .select({
      total: sql<number>`coalesce(sum(${purchases.amountPaid}), 0)`,
      saleCount: count(),
      averagePrice: averageCents,
    })
    .from(purchases)
    .where(inScope(purchases.courseId, purchases.createdAt, instructorId, courseId, window))
    .get()!;
}

/** Enrollments in the window, including coupon redemptions. */
export function getNewEnrollmentCount(
  instructorId: number,
  courseId: number | null,
  window: AnalyticsWindow
): number {
  return db
    .select({ value: count() })
    .from(enrollments)
    .where(inScope(enrollments.courseId, enrollments.enrolledAt, instructorId, courseId, window))
    .get()!.value;
}

/** Distinct students enrolled in the scoped courses, all time. */
export function getTotalActiveStudents(
  instructorId: number,
  courseId: number | null
): number {
  return db
    .select({ value: countDistinct(enrollments.userId) })
    .from(enrollments)
    .where(inArray(enrollments.courseId, scopedCourseIds(instructorId, courseId)))
    .get()!.value;
}

/** Purchases in the window grouped by country (null → "Unknown"), highest revenue first. */
export function getRevenueByCountry(
  instructorId: number,
  courseId: number | null,
  window: AnalyticsWindow
) {
  const country = sql<string>`coalesce(${purchases.country}, 'Unknown')`;
  const revenue = sql<number>`sum(${purchases.amountPaid})`;

  return db
    .select({
      country,
      purchaseCount: count(),
      revenue,
      // Never null here: every group has at least one purchase.
      averagePrice: sql<number>`${averageCents}`,
    })
    .from(purchases)
    .where(inScope(purchases.courseId, purchases.createdAt, instructorId, courseId, window))
    .groupBy(country)
    .orderBy(desc(revenue), asc(country))
    .all();
}

/**
 * New enrollments per UTC day or ISO week (keyed by its Monday, YYYY-MM-DD),
 * with one entry for every bucket the window touches and zeros for gaps.
 */
export function getEnrollmentTrend(
  instructorId: number,
  courseId: number | null,
  window: AnalyticsWindow
) {
  // SQLite's 'weekday 0' moves forward to Sunday (or stays on one); six days
  // back from there is the Monday that starts the ISO week.
  const bucketStart =
    window.bucket === "day"
      ? sql<string>`date(${enrollments.enrolledAt})`
      : sql<string>`date(${enrollments.enrolledAt}, 'weekday 0', '-6 days')`;

  const rows = db
    .select({ bucketStart, count: count() })
    .from(enrollments)
    .where(inScope(enrollments.courseId, enrollments.enrolledAt, instructorId, courseId, window))
    .groupBy(bucketStart)
    .all();
  const counts = new Map(rows.map((r) => [r.bucketStart, r.count]));

  return bucketStartsIn(window).map((start) => ({
    bucketStart: start,
    count: counts.get(start) ?? 0,
  }));
}

/** Every bucket start (YYYY-MM-DD, UTC) from the window's start through its end. */
function bucketStartsIn(window: AnalyticsWindow): string[] {
  const stepDays = window.bucket === "day" ? 1 : 7;
  const first = startOfBucket(new Date(window.start), window.bucket);
  const last = startOfBucket(new Date(window.end), window.bucket).getTime();

  const starts: string[] = [];
  for (let t = first.getTime(); t <= last; t += stepDays * DAY_MS) {
    starts.push(new Date(t).toISOString().slice(0, 10));
  }
  return starts;
}

function startOfUtcDay(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  );
}

function startOfBucket(date: Date, bucket: AnalyticsBucket): Date {
  const day = startOfUtcDay(date);
  if (bucket === "week") {
    const daysSinceMonday = (day.getUTCDay() + 6) % 7;
    day.setUTCDate(day.getUTCDate() - daysSinceMonday);
  }
  return day;
}

// ─── Teaching quality metrics ───

/** A SQL fraction rounded to 0.1%, matching how the dashboard displays it. */
function roundedFraction(expression: SQL) {
  return sql<number | null>`round(${expression}, 3)`;
}

/** Completed enrollments ÷ all enrollments, all time. `rate` is null with no enrollments. */
export function getCompletionRate(
  instructorId: number,
  courseId: number | null
) {
  return db
    .select({
      completed: sql<number>`count(${enrollments.completedAt})`,
      total: count(),
      rate: roundedFraction(sql`avg(${enrollments.completedAt} is not null)`),
    })
    .from(enrollments)
    .where(inArray(enrollments.courseId, scopedCourseIds(instructorId, courseId)))
    .get()!;
}

/**
 * Average stars (1dp) and the count for every star value, all time. The
 * average is null and every count is zero when there are no ratings.
 */
export function getRatingSummary(
  instructorId: number,
  courseId: number | null
) {
  const inScope = inArray(
    courseRatings.courseId,
    scopedCourseIds(instructorId, courseId)
  );

  const overall = db
    .select({
      average: sql<number | null>`avg(${courseRatings.rating})`,
      count: count(),
    })
    .from(courseRatings)
    .where(inScope)
    .get()!;

  const rows = db
    .select({ stars: courseRatings.rating, count: count() })
    .from(courseRatings)
    .where(inScope)
    .groupBy(courseRatings.rating)
    .all();
  const counts = new Map(rows.map((r) => [r.stars, r.count]));

  const distribution = [];
  for (let stars = MIN_RATING; stars <= MAX_RATING; stars++) {
    distribution.push({ stars, count: counts.get(stars) ?? 0 });
  }

  return {
    ...toCourseRatingSummary(overall.average, overall.count),
    distribution,
  };
}

/**
 * One row per quiz in the scoped courses, in course then curriculum order,
 * with attempts in the window. Every attempt counts, including retries.
 * `averageScore` and `passRate` are null for quizzes with no attempts.
 */
export function getQuizStats(
  instructorId: number,
  courseId: number | null,
  window: AnalyticsWindow
) {
  return db
    .select({
      quizId: quizzes.id,
      quizTitle: quizzes.title,
      courseId: courses.id,
      courseTitle: courses.title,
      attemptCount: count(quizAttempts.id),
      averageScore: roundedFraction(sql`avg(${quizAttempts.score})`),
      passRate: roundedFraction(sql`avg(${quizAttempts.passed})`),
    })
    .from(quizzes)
    .innerJoin(lessons, eq(lessons.id, quizzes.lessonId))
    .innerJoin(modules, eq(modules.id, lessons.moduleId))
    .innerJoin(courses, eq(courses.id, modules.courseId))
    .leftJoin(
      quizAttempts,
      and(
        eq(quizAttempts.quizId, quizzes.id),
        gte(quizAttempts.attemptedAt, window.start),
        lte(quizAttempts.attemptedAt, window.end)
      )
    )
    .where(inArray(courses.id, scopedCourseIds(instructorId, courseId)))
    .groupBy(quizzes.id)
    .orderBy(
      asc(courses.title),
      asc(courses.id),
      asc(modules.position),
      asc(lessons.position),
      asc(quizzes.id)
    )
    .all();
}

/**
 * Every lesson of one course in curriculum order (module position, then lesson
 * position), with how many of the course's enrolled students completed it, all
 * time. Completions by students not enrolled in the course are ignored.
 * `completionRate` is null when nobody is enrolled. A course outside the
 * instructor's eligible courses has no lessons and no students.
 */
export function getLessonDropOff(instructorId: number, courseId: number) {
  // Scoping to the one course also drops it when it is not eligible.
  const enrolledUserIds = db
    .select({ userId: enrollments.userId })
    .from(enrollments)
    .where(inArray(enrollments.courseId, scopedCourseIds(instructorId, courseId)));
  const enrolledStudents = getTotalActiveStudents(instructorId, courseId);

  const completedStudents = countDistinct(lessonProgress.userId);

  const rows = db
    .select({
      lessonId: lessons.id,
      lessonTitle: lessons.title,
      moduleTitle: modules.title,
      completedStudents,
      completionRate: roundedFraction(
        sql`cast(${completedStudents} as real) / nullif(${enrolledStudents}, 0)`
      ),
    })
    .from(lessons)
    .innerJoin(modules, eq(modules.id, lessons.moduleId))
    .leftJoin(
      lessonProgress,
      and(
        eq(lessonProgress.lessonId, lessons.id),
        eq(lessonProgress.status, LessonProgressStatus.Completed),
        inArray(lessonProgress.userId, enrolledUserIds)
      )
    )
    .where(inArray(modules.courseId, scopedCourseIds(instructorId, courseId)))
    .groupBy(lessons.id)
    .orderBy(asc(modules.position), asc(lessons.position), asc(lessons.id))
    .all();

  return { enrolledStudents, lessons: rows };
}

/**
 * One row per eligible course, by title, to compare courses side by side.
 * Revenue follows the window (a team bulk purchase is one purchase row, so it
 * counts once); students, completion rate and average rating are all time.
 * `completionRate` and `averageRating` (1dp) are null with nothing to average.
 */
export function getCourseSummaries(
  instructorId: number,
  window: AnalyticsWindow
) {
  const students = db
    .select({ value: countDistinct(enrollments.userId) })
    .from(enrollments)
    .where(eq(enrollments.courseId, courses.id));
  const completionRate = db
    .select({ value: sql`avg(${enrollments.completedAt} is not null)` })
    .from(enrollments)
    .where(eq(enrollments.courseId, courses.id));
  const revenue = db
    .select({ value: sql`coalesce(sum(${purchases.amountPaid}), 0)` })
    .from(purchases)
    .where(
      and(
        eq(purchases.courseId, courses.id),
        gte(purchases.createdAt, window.start),
        lte(purchases.createdAt, window.end)
      )
    );
  const averageRating = db
    .select({ value: sql`avg(${courseRatings.rating})` })
    .from(courseRatings)
    .where(eq(courseRatings.courseId, courses.id));

  return db
    .select({
      courseId: courses.id,
      courseTitle: courses.title,
      students: sql<number>`(${students})`,
      revenue: sql<number>`(${revenue})`,
      completionRate: roundedFraction(sql`(${completionRate})`),
      averageRating: sql<number | null>`round((${averageRating}), 1)`,
    })
    .from(courses)
    .where(inArray(courses.id, scopedCourseIds(instructorId, null)))
    .orderBy(asc(courses.title), asc(courses.id))
    .all();
}
