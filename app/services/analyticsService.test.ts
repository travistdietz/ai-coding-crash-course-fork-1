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

      it("resolves 7d to the last 7 days in daily buckets", () => {
        expect(windowFor("7d")).toEqual({
          start: "2026-06-08T12:00:00.000Z",
          end: "2026-06-15T12:00:00.000Z",
          bucket: "day",
        });
      });

      it("resolves 30d to the last 30 days in daily buckets", () => {
        expect(windowFor("30d")).toEqual({
          start: "2026-05-16T12:00:00.000Z",
          end: "2026-06-15T12:00:00.000Z",
          bucket: "day",
        });
      });

      it("resolves 90d to the last 90 days in weekly buckets", () => {
        expect(windowFor("90d")).toEqual({
          start: "2026-03-17T12:00:00.000Z",
          end: "2026-06-15T12:00:00.000Z",
          bucket: "week",
        });
      });

      it("resolves all to start at the earliest eligible course's creation, in weekly buckets", () => {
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
          start: "2025-02-01T09:30:00.000Z",
          end: "2026-06-15T12:00:00.000Z",
          bucket: "week",
        });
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
