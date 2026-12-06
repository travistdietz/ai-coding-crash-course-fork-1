import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "~/db";
import { courses, CourseStatus } from "~/db/schema";

// ─── Analytics Service ───
// Instructor analytics. `getInstructorDashboard` is the composing entry point:
// it resolves the scope (eligible courses, ownership, date window) and later
// calls independent metric functions.
// Uses positional parameters (project convention).

export const ANALYTICS_RANGES = ["7d", "30d", "90d", "all"] as const;
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];
export const DEFAULT_ANALYTICS_RANGE: AnalyticsRange = "30d";

export type AnalyticsBucket = "day" | "week";

/** An inclusive [start, end] window of ISO timestamps, plus its trend bucket size. */
export type AnalyticsWindow = {
  start: string;
  end: string;
  bucket: AnalyticsBucket;
};

/** Per-range rules. `days: null` means the window starts at the earliest eligible course. */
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

/** Parses a `range` search param, falling back to the default for anything invalid. */
export function parseAnalyticsRange(value: string | null): AnalyticsRange {
  return ANALYTICS_RANGES.find((r) => r === value) ?? DEFAULT_ANALYTICS_RANGE;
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

  return {
    isEmpty: eligibleCourses.length === 0,
    courses: eligibleCourses.map(({ id, title }) => ({ id, title })),
    selectedCourseId: courseId,
    range,
    window: resolveWindow(range, now, eligibleCourses),
  };
}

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
    return { start: earliest, end, bucket };
  }

  const start = new Date(now.getTime() - days * DAY_MS).toISOString();
  return { start, end, bucket };
}
