import { describe, it, expect, beforeEach, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

// Import after mock so the module picks up our test db
import {
  getInstructorDashboard,
  AnalyticsCourseNotFoundError,
  getRevenueSummary,
  getNewEnrollmentCount,
  getTotalActiveStudents,
  getRevenueByCountry,
  getEnrollmentTrend,
  getCompletionRate,
  getRatingSummary,
  getQuizStats,
  getLessonDropOff,
  getCourseSummaries,
  type AnalyticsWindow,
} from "./analyticsService";
import { parseAnalyticsRange, type AnalyticsRange } from "~/lib/analytics";

const NOW = new Date("2026-06-15T12:00:00.000Z");

function createCourse(
  slug: string,
  opts: {
    status?: schema.CourseStatus;
    instructorId?: number;
    createdAt?: string;
  } = {}
) {
  return testDb
    .insert(schema.courses)
    .values({
      title: `Course ${slug}`,
      slug,
      description: "A course",
      salesCopy: "Sales copy.",
      instructorId: opts.instructorId ?? base.instructor.id,
      categoryId: base.category.id,
      status: opts.status ?? schema.CourseStatus.Published,
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    })
    .returning()
    .get();
}

function createInstructor(email: string) {
  return testDb
    .insert(schema.users)
    .values({ name: email, email, role: schema.UserRole.Instructor })
    .returning()
    .get();
}

function createStudent(email: string) {
  return testDb
    .insert(schema.users)
    .values({ name: email, email, role: schema.UserRole.Student })
    .returning()
    .get();
}

function purchase(
  courseId: number,
  amountPaid: number,
  createdAt: string,
  country: string | null = "US",
  userId: number = base.user.id
) {
  return testDb
    .insert(schema.purchases)
    .values({ userId, courseId, amountPaid, country, createdAt })
    .returning()
    .get();
}

function enroll(
  courseId: number,
  enrolledAt: string,
  userId: number = base.user.id
) {
  return testDb
    .insert(schema.enrollments)
    .values({ userId, courseId, enrolledAt })
    .returning()
    .get();
}

/** A team bulk purchase: one purchase row, plus coupons that members redeem into enrollments. */
function teamPurchase(
  courseId: number,
  amountPaid: number,
  createdAt: string,
  redeemedAt: string[]
) {
  const bought = purchase(courseId, amountPaid, createdAt);
  const team = testDb.insert(schema.teams).values({}).returning().get();
  redeemedAt.forEach((at, i) => {
    const member = createStudent(`member${i}@example.com`);
    testDb
      .insert(schema.coupons)
      .values({
        teamId: team.id,
        courseId,
        code: `CODE-${bought.id}-${i}`,
        purchaseId: bought.id,
        redeemedByUserId: member.id,
        redeemedAt: at,
      })
      .run();
    enroll(courseId, at, member.id);
  });
  return bought;
}

function completedEnrollment(courseId: number, userId: number) {
  return testDb
    .insert(schema.enrollments)
    .values({ userId, courseId, enrolledAt: BEFORE_WEEK, completedAt: IN_WEEK })
    .returning()
    .get();
}

function rateCourse(courseId: number, rating: number, userId: number) {
  testDb.insert(schema.courseRatings).values({ userId, courseId, rating }).run();
}

/** A quiz on a new lesson in a new module of `courseId`, placed at `position` in both. */
function createQuiz(courseId: number, title: string, position = 1) {
  const mod = testDb
    .insert(schema.modules)
    .values({ courseId, title: `Module ${title}`, position })
    .returning()
    .get();
  const lesson = testDb
    .insert(schema.lessons)
    .values({ moduleId: mod.id, title: `Lesson ${title}`, position: 1 })
    .returning()
    .get();
  return testDb
    .insert(schema.quizzes)
    .values({ lessonId: lesson.id, title, passingScore: 0.7 })
    .returning()
    .get();
}

function attempt(
  quizId: number,
  score: number,
  attemptedAt: string,
  userId: number = base.user.id
) {
  testDb
    .insert(schema.quizAttempts)
    .values({ userId, quizId, score, passed: score >= 0.7, attemptedAt })
    .run();
}

function createModule(courseId: number, title: string, position: number) {
  return testDb
    .insert(schema.modules)
    .values({ courseId, title, position })
    .returning()
    .get();
}

function createLesson(moduleId: number, title: string, position: number) {
  return testDb
    .insert(schema.lessons)
    .values({ moduleId, title, position })
    .returning()
    .get();
}

function recordLessonProgress(
  lessonId: number,
  userId: number,
  status: schema.LessonProgressStatus = schema.LessonProgressStatus.Completed
) {
  testDb
    .insert(schema.lessonProgress)
    .values({
      lessonId,
      userId,
      status,
      completedAt:
        status === schema.LessonProgressStatus.Completed ? IN_WEEK : null,
    })
    .run();
}

/** A hand-built window, 2026-06-08T12:00Z → 2026-06-15T12:00Z, with mid-day edges for boundary tests. */
const WEEK: AnalyticsWindow = {
  start: "2026-06-08T12:00:00.000Z",
  end: "2026-06-15T12:00:00.000Z",
  bucket: "day",
};
const IN_WEEK = "2026-06-10T09:00:00.000Z";
const BEFORE_WEEK = "2026-06-01T09:00:00.000Z";

function dashboard(
  opts: {
    instructorId?: number;
    courseId?: number | null;
    range?: AnalyticsRange;
  } = {}
) {
  return getInstructorDashboard(
    opts.instructorId ?? base.instructor.id,
    opts.courseId ?? null,
    opts.range ?? "30d",
    NOW
  );
}

describe("analyticsService", () => {
  beforeEach(() => {
    testDb = createTestDb();
    base = seedBaseData(testDb);
  });

  describe("getInstructorDashboard", () => {
    it("lists the instructor's published and archived courses, but not drafts or other instructors' courses", () => {
      const archived = createCourse("archived", {
        status: schema.CourseStatus.Archived,
      });
      createCourse("draft", { status: schema.CourseStatus.Draft });
      const other = createInstructor("other@example.com");
      createCourse("other", { instructorId: other.id });

      const result = dashboard();

      expect(result.isEmpty).toBe(false);
      expect(result.courses.map((c) => c.id).sort()).toEqual(
        [base.course.id, archived.id].sort()
      );
    });

    it("signals the empty state when the instructor has no eligible courses", () => {
      const other = createInstructor("other@example.com");
      createCourse("draft", {
        status: schema.CourseStatus.Draft,
        instructorId: other.id,
      });

      const result = dashboard({ instructorId: other.id });

      expect(result.isEmpty).toBe(true);
    });

    it("does not signal the empty state when the only eligible course is archived", () => {
      const other = createInstructor("other@example.com");
      createCourse("archived", {
        status: schema.CourseStatus.Archived,
        instructorId: other.id,
      });

      const result = dashboard({ instructorId: other.id });

      expect(result.isEmpty).toBe(false);
    });

    describe("course scoping", () => {
      function dashboardFor(courseId: number) {
        return () => dashboard({ courseId });
      }

      it("throws not-found for a nonexistent course", () => {
        expect(dashboardFor(99999)).toThrow(AnalyticsCourseNotFoundError);
      });

      it("throws not-found for another instructor's course", () => {
        const other = createInstructor("other@example.com");
        const theirs = createCourse("theirs", { instructorId: other.id });
        expect(dashboardFor(theirs.id)).toThrow(AnalyticsCourseNotFoundError);
      });

      it("throws not-found for a draft course", () => {
        const draft = createCourse("draft", {
          status: schema.CourseStatus.Draft,
        });
        expect(dashboardFor(draft.id)).toThrow(AnalyticsCourseNotFoundError);
      });

      it("scopes to the requested course when it is eligible", () => {
        const archived = createCourse("archived", {
          status: schema.CourseStatus.Archived,
        });
        const result = dashboardFor(archived.id)();
        expect(result.selectedCourseId).toBe(archived.id);
      });

      it("scopes to all courses when no course is requested", () => {
        const result = dashboard();
        expect(result.selectedCourseId).toBeNull();
      });
    });

    describe("range resolution", () => {
      function windowFor(range: AnalyticsRange) {
        return dashboard({ range }).window;
      }

      it("resolves 7d to the last 7 whole UTC days, including today, in daily buckets", () => {
        expect(windowFor("7d")).toEqual({
          start: "2026-06-09T00:00:00.000Z",
          end: "2026-06-15T12:00:00.000Z",
          bucket: "day",
        });
      });

      it("resolves 30d to the last 30 whole UTC days in daily buckets", () => {
        expect(windowFor("30d")).toEqual({
          start: "2026-05-17T00:00:00.000Z",
          end: "2026-06-15T12:00:00.000Z",
          bucket: "day",
        });
      });

      it("resolves 90d to the last 90 whole UTC days in weekly buckets", () => {
        expect(windowFor("90d")).toEqual({
          start: "2026-03-18T00:00:00.000Z",
          end: "2026-06-15T12:00:00.000Z",
          bucket: "week",
        });
      });

      it("returns exactly one daily bucket per day in the range", () => {
        expect(dashboard({ range: "7d" }).businessHealth.enrollmentTrend).toHaveLength(7);
        expect(dashboard({ range: "30d" }).businessHealth.enrollmentTrend).toHaveLength(30);
      });

      it("resolves all to start at midnight UTC on the earliest eligible course's creation day, in weekly buckets", () => {
        createCourse("old-archived", {
          status: schema.CourseStatus.Archived,
          createdAt: "2025-02-01T09:30:00.000Z",
        });
        createCourse("older-draft", {
          status: schema.CourseStatus.Draft,
          createdAt: "2024-01-01T00:00:00.000Z",
        });
        const other = createInstructor("other@example.com");
        createCourse("other-old", {
          instructorId: other.id,
          createdAt: "2023-01-01T00:00:00.000Z",
        });

        expect(windowFor("all")).toEqual({
          start: "2025-02-01T00:00:00.000Z",
          end: "2026-06-15T12:00:00.000Z",
          bucket: "week",
        });
      });
    });
  });

  describe("business health metrics", () => {
    describe("getRevenueSummary", () => {
      it("sums amounts paid in the window, with the sale count and rounded average", () => {
        purchase(base.course.id, 1000, IN_WEEK);
        purchase(base.course.id, 2001, IN_WEEK);
        purchase(base.course.id, 9999, BEFORE_WEEK);

        expect(getRevenueSummary(base.instructor.id, null, WEEK)).toEqual({
          total: 3001,
          saleCount: 2,
          averagePrice: 1501,
        });
      });

      it("returns zero revenue and a null average when there are no sales", () => {
        expect(getRevenueSummary(base.instructor.id, null, WEEK)).toEqual({
          total: 0,
          saleCount: 0,
          averagePrice: null,
        });
      });

      it("counts a team bulk purchase once at its full amount, and coupon redemptions not at all", () => {
        teamPurchase(base.course.id, 50000, IN_WEEK, [IN_WEEK, IN_WEEK, IN_WEEK]);

        expect(getRevenueSummary(base.instructor.id, null, WEEK)).toEqual({
          total: 50000,
          saleCount: 1,
          averagePrice: 50000,
        });
      });

      it("includes rows exactly at the window's start and end, and excludes those just outside", () => {
        purchase(base.course.id, 1, "2026-06-08T11:59:59.999Z");
        purchase(base.course.id, 10, WEEK.start);
        purchase(base.course.id, 100, WEEK.end);
        purchase(base.course.id, 1000, "2026-06-15T12:00:00.001Z");

        expect(getRevenueSummary(base.instructor.id, null, WEEK).total).toBe(110);
      });

      it("excludes draft courses and other instructors' courses", () => {
        const draft = createCourse("draft", { status: schema.CourseStatus.Draft });
        const other = createInstructor("other@example.com");
        const theirs = createCourse("theirs", { instructorId: other.id });
        purchase(draft.id, 700, IN_WEEK);
        purchase(theirs.id, 800, IN_WEEK);
        purchase(base.course.id, 900, IN_WEEK);

        expect(getRevenueSummary(base.instructor.id, null, WEEK).total).toBe(900);
      });

      it("scopes to a single course when one is given", () => {
        const archived = createCourse("archived", {
          status: schema.CourseStatus.Archived,
        });
        purchase(base.course.id, 900, IN_WEEK);
        purchase(archived.id, 400, IN_WEEK);

        expect(getRevenueSummary(base.instructor.id, archived.id, WEEK).total).toBe(400);
        expect(getRevenueSummary(base.instructor.id, null, WEEK).total).toBe(1300);
      });
    });

    describe("getNewEnrollmentCount", () => {
      it("counts enrollments in the window, including coupon redemptions", () => {
        enroll(base.course.id, IN_WEEK);
        enroll(base.course.id, BEFORE_WEEK, createStudent("old@example.com").id);
        teamPurchase(base.course.id, 50000, IN_WEEK, [IN_WEEK, IN_WEEK]);

        expect(getNewEnrollmentCount(base.instructor.id, null, WEEK)).toBe(3);
      });

      it("includes enrollments exactly at the window's boundaries only", () => {
        enroll(base.course.id, "2026-06-08T11:59:59.999Z", createStudent("a@example.com").id);
        enroll(base.course.id, WEEK.start, createStudent("b@example.com").id);
        enroll(base.course.id, WEEK.end, createStudent("c@example.com").id);
        enroll(base.course.id, "2026-06-15T12:00:00.001Z", createStudent("d@example.com").id);

        expect(getNewEnrollmentCount(base.instructor.id, null, WEEK)).toBe(2);
      });

      it("excludes draft courses and other instructors' courses", () => {
        const draft = createCourse("draft", { status: schema.CourseStatus.Draft });
        const theirs = createCourse("theirs", {
          instructorId: createInstructor("other@example.com").id,
        });
        enroll(draft.id, IN_WEEK);
        enroll(theirs.id, IN_WEEK);

        expect(getNewEnrollmentCount(base.instructor.id, null, WEEK)).toBe(0);
      });

      it("scopes to a single course when one is given", () => {
        const archived = createCourse("archived", {
          status: schema.CourseStatus.Archived,
        });
        enroll(base.course.id, IN_WEEK);
        enroll(archived.id, IN_WEEK);
        enroll(archived.id, IN_WEEK, createStudent("x@example.com").id);

        expect(getNewEnrollmentCount(base.instructor.id, archived.id, WEEK)).toBe(2);
      });
    });

    describe("getTotalActiveStudents", () => {
      it("counts distinct enrolled students across all time", () => {
        const archived = createCourse("archived", {
          status: schema.CourseStatus.Archived,
        });
        const second = createStudent("second@example.com");
        enroll(base.course.id, "2020-01-01T00:00:00.000Z");
        enroll(archived.id, IN_WEEK);
        enroll(archived.id, IN_WEEK, second.id);

        expect(getTotalActiveStudents(base.instructor.id, null)).toBe(2);
        expect(getTotalActiveStudents(base.instructor.id, base.course.id)).toBe(1);
      });

      it("excludes draft courses and other instructors' courses", () => {
        const draft = createCourse("draft", { status: schema.CourseStatus.Draft });
        const theirs = createCourse("theirs", {
          instructorId: createInstructor("other@example.com").id,
        });
        enroll(draft.id, IN_WEEK);
        enroll(theirs.id, IN_WEEK);

        expect(getTotalActiveStudents(base.instructor.id, null)).toBe(0);
      });
    });

    describe("getRevenueByCountry", () => {
      it("groups purchases in the window by country, sorted by revenue descending", () => {
        purchase(base.course.id, 1000, IN_WEEK, "IN");
        purchase(base.course.id, 2000, IN_WEEK, "US");
        purchase(base.course.id, 2001, IN_WEEK, "US");
        purchase(base.course.id, 1500, IN_WEEK, null);
        purchase(base.course.id, 99999, BEFORE_WEEK, "DE");

        expect(getRevenueByCountry(base.instructor.id, null, WEEK)).toEqual([
          { country: "US", purchaseCount: 2, revenue: 4001, averagePrice: 2001 },
          { country: "Unknown", purchaseCount: 1, revenue: 1500, averagePrice: 1500 },
          { country: "IN", purchaseCount: 1, revenue: 1000, averagePrice: 1000 },
        ]);
      });

      it("counts a team bulk purchase once at its full amount", () => {
        teamPurchase(base.course.id, 50000, IN_WEEK, [IN_WEEK, IN_WEEK]);

        expect(getRevenueByCountry(base.instructor.id, null, WEEK)).toEqual([
          { country: "US", purchaseCount: 1, revenue: 50000, averagePrice: 50000 },
        ]);
      });

      it("includes purchases exactly at the window's boundaries only", () => {
        purchase(base.course.id, 1, "2026-06-08T11:59:59.999Z");
        purchase(base.course.id, 10, WEEK.start);
        purchase(base.course.id, 100, WEEK.end);
        purchase(base.course.id, 1000, "2026-06-15T12:00:00.001Z");

        expect(getRevenueByCountry(base.instructor.id, null, WEEK)).toEqual([
          { country: "US", purchaseCount: 2, revenue: 110, averagePrice: 55 },
        ]);
      });

      it("returns no rows when there are no sales, and excludes ineligible courses", () => {
        const draft = createCourse("draft", { status: schema.CourseStatus.Draft });
        const theirs = createCourse("theirs", {
          instructorId: createInstructor("other@example.com").id,
        });
        purchase(draft.id, 700, IN_WEEK);
        purchase(theirs.id, 800, IN_WEEK);

        expect(getRevenueByCountry(base.instructor.id, null, WEEK)).toEqual([]);
      });
    });

    describe("getEnrollmentTrend", () => {
      it("returns one zero-filled entry per UTC day in a daily window", () => {
        enroll(base.course.id, WEEK.start);
        enroll(base.course.id, "2026-06-10T01:00:00.000Z", createStudent("a@example.com").id);
        enroll(base.course.id, "2026-06-10T23:00:00.000Z", createStudent("b@example.com").id);
        teamPurchase(base.course.id, 50000, IN_WEEK, [WEEK.end]);
        enroll(base.course.id, "2026-06-15T12:00:00.001Z", createStudent("late@example.com").id);
        enroll(base.course.id, BEFORE_WEEK, createStudent("c@example.com").id);

        expect(getEnrollmentTrend(base.instructor.id, null, WEEK)).toEqual([
          { bucketStart: "2026-06-08", count: 1 },
          { bucketStart: "2026-06-09", count: 0 },
          { bucketStart: "2026-06-10", count: 2 },
          { bucketStart: "2026-06-11", count: 0 },
          { bucketStart: "2026-06-12", count: 0 },
          { bucketStart: "2026-06-13", count: 0 },
          { bucketStart: "2026-06-14", count: 0 },
          { bucketStart: "2026-06-15", count: 1 },
        ]);
      });

      it("returns one zero-filled entry per ISO week, keyed by its Monday", () => {
        // Wed 2026-05-20 → Mon 2026-06-15 touches the weeks of May 18, 25, Jun 1, 8, 15.
        const window: AnalyticsWindow = {
          start: "2026-05-20T00:00:00.000Z",
          end: "2026-06-15T12:00:00.000Z",
          bucket: "week",
        };
        enroll(base.course.id, "2026-05-24T23:59:59.999Z"); // Sunday → week of May 18
        enroll(base.course.id, "2026-05-25T00:00:00.000Z", createStudent("a@example.com").id); // Monday
        enroll(base.course.id, "2026-06-14T10:00:00.000Z", createStudent("b@example.com").id);
        enroll(base.course.id, "2026-05-19T10:00:00.000Z", createStudent("c@example.com").id); // before start

        expect(getEnrollmentTrend(base.instructor.id, null, window)).toEqual([
          { bucketStart: "2026-05-18", count: 1 },
          { bucketStart: "2026-05-25", count: 1 },
          { bucketStart: "2026-06-01", count: 0 },
          { bucketStart: "2026-06-08", count: 1 },
          { bucketStart: "2026-06-15", count: 0 },
        ]);
      });

      it("excludes draft courses and other instructors' courses", () => {
        const draft = createCourse("draft", { status: schema.CourseStatus.Draft });
        const theirs = createCourse("theirs", {
          instructorId: createInstructor("other@example.com").id,
        });
        enroll(draft.id, IN_WEEK);
        enroll(theirs.id, IN_WEEK);

        const trend = getEnrollmentTrend(base.instructor.id, null, WEEK);
        expect(trend.every((b) => b.count === 0)).toBe(true);
      });
    });

    it("composes every metric into the dashboard's business health", () => {
      purchase(base.course.id, 1000, "2026-06-01T00:00:00.000Z", "IN");
      enroll(base.course.id, "2026-06-01T00:00:00.000Z");

      const { businessHealth } = dashboard({ range: "30d" });

      expect(businessHealth.revenue).toEqual({ total: 1000, saleCount: 1, averagePrice: 1000 });
      expect(businessHealth.newEnrollments).toBe(1);
      expect(businessHealth.totalActiveStudents).toBe(1);
      expect(businessHealth.revenueByCountry).toEqual([
        { country: "IN", purchaseCount: 1, revenue: 1000, averagePrice: 1000 },
      ]);
      expect(businessHealth.enrollmentTrend).toHaveLength(30);
    });

    it("keeps total active students fixed across ranges", () => {
      enroll(base.course.id, "2020-01-01T00:00:00.000Z");

      expect(dashboard({ range: "7d" }).businessHealth.totalActiveStudents).toBe(1);
      expect(dashboard({ range: "all" }).businessHealth.totalActiveStudents).toBe(1);
    });
  });

  describe("teaching quality metrics", () => {
    describe("getCompletionRate", () => {
      it("divides completed enrollments by all enrollments, across all time", () => {
        const archived = createCourse("archived", {
          status: schema.CourseStatus.Archived,
        });
        completedEnrollment(base.course.id, base.user.id);
        enroll(base.course.id, "2020-01-01T00:00:00.000Z", createStudent("a@example.com").id);
        enroll(base.course.id, IN_WEEK, createStudent("b@example.com").id);
        completedEnrollment(archived.id, createStudent("c@example.com").id);

        expect(getCompletionRate(base.instructor.id, null)).toEqual({
          completed: 2,
          total: 4,
          rate: 0.5,
        });
        expect(getCompletionRate(base.instructor.id, base.course.id)).toEqual({
          completed: 1,
          total: 3,
          rate: 0.333,
        });
      });

      it("returns a null rate when there are no enrollments", () => {
        expect(getCompletionRate(base.instructor.id, null)).toEqual({
          completed: 0,
          total: 0,
          rate: null,
        });
      });

      it("excludes draft courses and other instructors' courses", () => {
        const draft = createCourse("draft", { status: schema.CourseStatus.Draft });
        const theirs = createCourse("theirs", {
          instructorId: createInstructor("other@example.com").id,
        });
        completedEnrollment(draft.id, base.user.id);
        completedEnrollment(theirs.id, base.user.id);
        enroll(base.course.id, IN_WEEK);

        expect(getCompletionRate(base.instructor.id, null)).toEqual({
          completed: 0,
          total: 1,
          rate: 0,
        });
      });
    });

    describe("getRatingSummary", () => {
      it("returns the average to one decimal and a full 1–5 distribution with zeros", () => {
        const archived = createCourse("archived", {
          status: schema.CourseStatus.Archived,
        });
        rateCourse(base.course.id, 5, base.user.id);
        rateCourse(base.course.id, 4, createStudent("a@example.com").id);
        rateCourse(archived.id, 4, createStudent("b@example.com").id);

        expect(getRatingSummary(base.instructor.id, null)).toEqual({
          average: 4.3,
          count: 3,
          distribution: [
            { stars: 1, count: 0 },
            { stars: 2, count: 0 },
            { stars: 3, count: 0 },
            { stars: 4, count: 2 },
            { stars: 5, count: 1 },
          ],
        });
        expect(getRatingSummary(base.instructor.id, archived.id)).toMatchObject({
          average: 4,
          count: 1,
        });
      });

      it("returns a null average and zero counts when there are no ratings", () => {
        expect(getRatingSummary(base.instructor.id, null)).toEqual({
          average: null,
          count: 0,
          distribution: [1, 2, 3, 4, 5].map((stars) => ({ stars, count: 0 })),
        });
      });

      it("excludes draft courses and other instructors' courses", () => {
        const draft = createCourse("draft", { status: schema.CourseStatus.Draft });
        const theirs = createCourse("theirs", {
          instructorId: createInstructor("other@example.com").id,
        });
        rateCourse(draft.id, 1, base.user.id);
        rateCourse(theirs.id, 1, base.user.id);
        rateCourse(base.course.id, 3, base.user.id);

        expect(getRatingSummary(base.instructor.id, null)).toMatchObject({
          average: 3,
          count: 1,
        });
      });
    });

    describe("getQuizStats", () => {
      it("reports attempts, average score and pass rate across passing, failing and retried attempts", () => {
        const quiz = createQuiz(base.course.id, "Basics");
        const second = createStudent("second@example.com").id;
        attempt(quiz.id, 0.5, IN_WEEK); // fail, then retry and pass
        attempt(quiz.id, 0.9, IN_WEEK);
        attempt(quiz.id, 1, IN_WEEK, second);
        attempt(quiz.id, 0.2, BEFORE_WEEK, second); // outside the window

        expect(getQuizStats(base.instructor.id, null, WEEK)).toEqual([
          {
            quizId: quiz.id,
            quizTitle: "Basics",
            courseId: base.course.id,
            courseTitle: "Test Course",
            attemptCount: 3,
            averageScore: 0.8,
            passRate: 0.667,
          },
        ]);
      });

      it("lists quizzes with no attempts in the window, with null average and pass rate", () => {
        const quiz = createQuiz(base.course.id, "Unattempted");
        attempt(quiz.id, 1, BEFORE_WEEK);

        expect(getQuizStats(base.instructor.id, null, WEEK)).toEqual([
          expect.objectContaining({
            quizId: quiz.id,
            attemptCount: 0,
            averageScore: null,
            passRate: null,
          }),
        ]);
      });

      it("includes attempts exactly at the window's boundaries only", () => {
        const quiz = createQuiz(base.course.id, "Edges");
        attempt(quiz.id, 0, "2026-06-08T11:59:59.999Z");
        attempt(quiz.id, 1, WEEK.start);
        attempt(quiz.id, 0.5, WEEK.end);
        attempt(quiz.id, 0, "2026-06-15T12:00:00.001Z");

        expect(getQuizStats(base.instructor.id, null, WEEK)[0]).toMatchObject({
          attemptCount: 2,
          averageScore: 0.75,
          passRate: 0.5,
        });
      });

      it("lists every eligible course's quizzes in course and curriculum order, or one course's only", () => {
        const archived = createCourse("archived", {
          status: schema.CourseStatus.Archived,
        });
        const later = createQuiz(base.course.id, "Later", 2);
        const earlier = createQuiz(base.course.id, "Earlier", 1);
        const archivedQuiz = createQuiz(archived.id, "Archived quiz");
        const draft = createCourse("draft", { status: schema.CourseStatus.Draft });
        createQuiz(draft.id, "Draft quiz");
        const theirs = createCourse("theirs", {
          instructorId: createInstructor("other@example.com").id,
        });
        createQuiz(theirs.id, "Their quiz");

        expect(
          getQuizStats(base.instructor.id, null, WEEK).map((q) => q.quizId)
        ).toEqual([archivedQuiz.id, earlier.id, later.id]);
        expect(
          getQuizStats(base.instructor.id, base.course.id, WEEK).map((q) => q.quizId)
        ).toEqual([earlier.id, later.id]);
      });
    });

    it("composes the teaching quality metrics, with only the quiz table following the range", () => {
      const quiz = createQuiz(base.course.id, "Basics");
      completedEnrollment(base.course.id, base.user.id);
      rateCourse(base.course.id, 5, base.user.id);
      attempt(quiz.id, 1, "2026-06-01T00:00:00.000Z");

      const month = dashboard({ range: "30d" }).teachingQuality;
      const week = dashboard({ range: "7d" }).teachingQuality;

      expect(month.completionRate).toEqual({ completed: 1, total: 1, rate: 1 });
      expect(week.completionRate).toEqual(month.completionRate);
      expect(month.ratings.average).toBe(5);
      expect(week.ratings).toEqual(month.ratings);
      expect(month.quizzes[0].attemptCount).toBe(1);
      expect(week.quizzes[0].attemptCount).toBe(0);
    });

    describe("getLessonDropOff", () => {
      it("lists every lesson in module then lesson order, with completions against enrolled students", () => {
        // Modules and lessons are inserted out of order to prove the sort.
        const second = createModule(base.course.id, "Second module", 2);
        const first = createModule(base.course.id, "First module", 1);
        const wrapUp = createLesson(second.id, "Wrap-up", 1);
        const deeper = createLesson(first.id, "Deeper", 2);
        const intro = createLesson(first.id, "Intro", 1);

        const [a, b, c] = ["a", "b", "c"].map((n) => createStudent(`${n}@example.com`).id);
        enroll(base.course.id, BEFORE_WEEK, a);
        enroll(base.course.id, BEFORE_WEEK, b);
        enroll(base.course.id, BEFORE_WEEK, c);
        recordLessonProgress(intro.id, a);
        recordLessonProgress(intro.id, b);
        recordLessonProgress(intro.id, c);
        recordLessonProgress(deeper.id, a);
        recordLessonProgress(deeper.id, b, schema.LessonProgressStatus.InProgress);

        expect(getLessonDropOff(base.instructor.id, base.course.id)).toEqual({
          enrolledStudents: 3,
          lessons: [
            {
              lessonId: intro.id,
              lessonTitle: "Intro",
              moduleTitle: "First module",
              completedStudents: 3,
              completionRate: 1,
            },
            {
              lessonId: deeper.id,
              lessonTitle: "Deeper",
              moduleTitle: "First module",
              completedStudents: 1,
              completionRate: 0.333,
            },
            {
              lessonId: wrapUp.id,
              lessonTitle: "Wrap-up",
              moduleTitle: "Second module",
              completedStudents: 0,
              completionRate: 0,
            },
          ],
        });
      });

      it("only counts completions by students enrolled in the course", () => {
        const mod = createModule(base.course.id, "Module", 1);
        const lesson = createLesson(mod.id, "Lesson", 1);
        enroll(base.course.id, BEFORE_WEEK);
        recordLessonProgress(lesson.id, base.user.id);
        recordLessonProgress(lesson.id, createStudent("unenrolled@example.com").id);

        expect(getLessonDropOff(base.instructor.id, base.course.id)).toMatchObject({
          enrolledStudents: 1,
          lessons: [{ completedStudents: 1, completionRate: 1 }],
        });
      });

      it("reports null rates rather than dividing by zero when nobody is enrolled", () => {
        const mod = createModule(base.course.id, "Module", 1);
        const lesson = createLesson(mod.id, "Lesson", 1);
        recordLessonProgress(lesson.id, base.user.id); // progress without an enrollment

        expect(getLessonDropOff(base.instructor.id, base.course.id)).toEqual({
          enrolledStudents: 0,
          lessons: [
            {
              lessonId: lesson.id,
              lessonTitle: "Lesson",
              moduleTitle: "Module",
              completedStudents: 0,
              completionRate: null,
            },
          ],
        });
      });

      it("returns no lessons for a course outside the instructor's eligible courses", () => {
        const draft = createCourse("draft", { status: schema.CourseStatus.Draft });
        createLesson(createModule(draft.id, "Module", 1).id, "Lesson", 1);
        enroll(draft.id, BEFORE_WEEK);

        expect(getLessonDropOff(base.instructor.id, draft.id)).toEqual({
          enrolledStudents: 0,
          lessons: [],
        });
      });
    });

    describe("getCourseSummaries", () => {
      it("returns one row per eligible course by title, including archived and excluding drafts and other instructors' courses", () => {
        const archived = createCourse("archived", {
          status: schema.CourseStatus.Archived,
        });
        createCourse("draft", { status: schema.CourseStatus.Draft });
        createCourse("theirs", {
          instructorId: createInstructor("other@example.com").id,
        });

        expect(getCourseSummaries(base.instructor.id, WEEK)).toEqual([
          {
            courseId: archived.id,
            courseTitle: "Course archived",
            students: 0,
            revenue: 0,
            completionRate: null,
            averageRating: null,
          },
          {
            courseId: base.course.id,
            courseTitle: "Test Course",
            students: 0,
            revenue: 0,
            completionRate: null,
            averageRating: null,
          },
        ]);
      });

      it("takes revenue from the window, counting a team bulk purchase once, and the rest all-time", () => {
        const other = createCourse("other");
        const [a, b] = ["a", "b"].map((n) => createStudent(`${n}@example.com`).id);

        purchase(base.course.id, 4900, IN_WEEK);
        purchase(base.course.id, 9900, BEFORE_WEEK); // outside the window
        teamPurchase(base.course.id, 20000, IN_WEEK, [IN_WEEK, IN_WEEK]);
        completedEnrollment(base.course.id, a); // enrolled before the window
        enroll(base.course.id, BEFORE_WEEK, b);
        rateCourse(base.course.id, 5, a);
        rateCourse(base.course.id, 4, b);
        purchase(other.id, 1000, BEFORE_WEEK);

        const rows = getCourseSummaries(base.instructor.id, WEEK);

        expect(rows).toEqual([
          {
            courseId: other.id,
            courseTitle: "Course other",
            students: 0,
            revenue: 0,
            completionRate: null,
            averageRating: null,
          },
          {
            courseId: base.course.id,
            courseTitle: "Test Course",
            students: 4, // a, b and two team members
            revenue: 24900,
            completionRate: 0.25,
            averageRating: 4.5,
          },
        ]);
      });
    });

    it("composes lesson drop-off for a single course and course summaries for all courses", () => {
      const lesson = createLesson(createModule(base.course.id, "Module", 1).id, "Lesson", 1);
      enroll(base.course.id, BEFORE_WEEK);
      recordLessonProgress(lesson.id, base.user.id);
      purchase(base.course.id, 4900, "2026-06-01T00:00:00.000Z");

      const all = dashboard({ range: "30d" }).teachingQuality;
      const allWeek = dashboard({ range: "7d" }).teachingQuality;
      const single = dashboard({ courseId: base.course.id }).teachingQuality;

      expect(all.lessonDropOff).toBeNull();
      expect(all.courseSummaries).toEqual([
        expect.objectContaining({ courseId: base.course.id, students: 1, revenue: 4900 }),
      ]);
      expect(allWeek.courseSummaries).toEqual([
        expect.objectContaining({ courseId: base.course.id, students: 1, revenue: 0 }),
      ]);
      expect(single.courseSummaries).toBeNull();
      expect(single.lessonDropOff).toEqual({
        enrolledStudents: 1,
        lessons: [expect.objectContaining({ lessonId: lesson.id, completedStudents: 1 })],
      });
    });
  });

  describe("parseAnalyticsRange", () => {
    it.each(["7d", "30d", "90d", "all"] as const)("accepts %s", (range) => {
      expect(parseAnalyticsRange(range)).toBe(range);
    });

    it.each([null, "", "14d", "ALL", "30"])(
      "falls back to 30d for %j",
      (value) => {
        expect(parseAnalyticsRange(value)).toBe("30d");
      }
    );
  });
});
