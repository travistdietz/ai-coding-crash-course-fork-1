import { asc, eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import * as schema from "../app/db/schema";
import {
  CourseStatus,
  LessonProgressStatus,
  QuestionType,
  TeamMemberRole,
  UserRole,
} from "../app/db/schema";
import { calculatePppPrice } from "../app/lib/ppp";

// ─── Generated seed data ───
// Adds a believable teaching business on top of the hand-written fixtures in
// seed.ts, for the instructor analytics dashboard. Never updates a
// hand-written row. All randomness comes from a fixed-seed PRNG, so with identical code two
// runs produce identical rows; only absolute timestamps move with "now".

type Db = BetterSQLite3Database<typeof schema>;

const DAY_MS = 24 * 60 * 60 * 1000;
const SPAN_DAYS = 180;

// ─── Deterministic randomness (mulberry32) ───

function createRng(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    between: (min: number, max: number) => min + next() * (max - min),
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    chance: (p: number) => next() < p,
    pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)],
    weighted: <T>(items: readonly (readonly [T, number])[]) => {
      const total = items.reduce((sum, [, w]) => sum + w, 0);
      let roll = next() * total;
      for (const [item, w] of items) {
        roll -= w;
        if (roll < 0) return item;
      }
      return items[items.length - 1][0];
    },
  };
}

type Rng = ReturnType<typeof createRng>;

// ─── Static content ───

type QuestionSpec = {
  text: string;
  type: QuestionType;
  options: { text: string; correct: boolean }[];
};

type CourseSpec = {
  key: string;
  instructor: "sarah" | "marcus";
  title: string;
  description: string;
  category: string;
  status: CourseStatus;
  price: number;
  pppEnabled: boolean;
  createdDaysAgo: number;
  // Last day (in days ago) the course accepted enrollments. Archived courses
  // stop selling before today.
  closedDaysAgo: number;
  popularity: number;
  modules: { title: string; lessons: string[] }[];
  quizzes: { lessonIndex: number; title: string; passingScore: number }[];
};

const tf = (text: string, answer: boolean): QuestionSpec => ({
  text,
  type: QuestionType.TrueFalse,
  options: [
    { text: "True", correct: answer },
    { text: "False", correct: !answer },
  ],
});

const mc = (text: string, correct: string, wrong: string[]): QuestionSpec => ({
  text,
  type: QuestionType.MultipleChoice,
  options: [
    { text: correct, correct: true },
    ...wrong.map((w) => ({ text: w, correct: false })),
  ],
});

const COURSES: CourseSpec[] = [
  {
    key: "advanced-ts",
    instructor: "sarah",
    title: "Advanced TypeScript Patterns",
    description:
      "Go beyond the basics with conditional types, mapped types, template literal types and type-level programming techniques used in real libraries.",
    category: "programming",
    status: CourseStatus.Published,
    price: 7999,
    pppEnabled: true,
    createdDaysAgo: 178,
    closedDaysAgo: 0,
    popularity: 1.4,
    modules: [
      {
        title: "Type-Level Foundations",
        lessons: ["Types as Sets", "Conditional Types", "The infer Keyword", "Distributive Conditionals"],
      },
      {
        title: "Transforming Types",
        lessons: ["Mapped Types", "Key Remapping", "Template Literal Types", "Recursive Types"],
      },
      {
        title: "Library Patterns",
        lessons: ["Builder Patterns", "Branded Types", "Type-Safe Event Emitters", "Designing Public APIs"],
      },
      {
        title: "Capstone",
        lessons: ["Typing a Router", "Typing a Form Library", "Wrap-Up"],
      },
    ],
    quizzes: [
      { lessonIndex: 2, title: "Conditional Types Check", passingScore: 0.7 },
      { lessonIndex: 7, title: "Mapped Types Quiz", passingScore: 0.6 },
      { lessonIndex: 11, title: "Library Patterns Quiz", passingScore: 0.75 },
    ],
  },
  {
    key: "js-to-ts",
    instructor: "sarah",
    title: "Migrating JavaScript to TypeScript",
    description:
      "A practical playbook for moving an existing JavaScript codebase to TypeScript incrementally, without stopping feature work.",
    category: "programming",
    status: CourseStatus.Archived,
    price: 3999,
    pppEnabled: true,
    createdDaysAgo: 200,
    closedDaysAgo: 85,
    popularity: 1.1,
    modules: [
      {
        title: "Planning the Migration",
        lessons: ["Why Migrate?", "Auditing Your Codebase", "Choosing a Strategy"],
      },
      {
        title: "Incremental Adoption",
        lessons: ["allowJs and checkJs", "JSDoc Types", "Converting Leaf Modules", "Taming any"],
      },
      {
        title: "Finishing the Job",
        lessons: ["Turning on strict", "Typing Third-Party Code", "Keeping It Typed"],
      },
    ],
    quizzes: [
      { lessonIndex: 2, title: "Migration Strategy Quiz", passingScore: 0.7 },
      { lessonIndex: 7, title: "Strict Mode Quiz", passingScore: 0.6 },
    ],
  },
  {
    key: "ts-testing",
    instructor: "sarah",
    title: "Testing TypeScript Applications",
    description:
      "Write fast, reliable tests for TypeScript apps with Vitest, from unit tests to integration tests against a real database.",
    category: "programming",
    status: CourseStatus.Draft,
    price: 5999,
    pppEnabled: true,
    createdDaysAgo: 20,
    closedDaysAgo: 0,
    popularity: 0,
    modules: [
      {
        title: "Getting Started",
        lessons: ["Why Test?", "Setting Up Vitest", "Your First Test"],
      },
      {
        title: "Testing in Depth",
        lessons: ["Mocking Modules", "Testing with a Database", "Type Tests"],
      },
    ],
    quizzes: [{ lessonIndex: 2, title: "Vitest Basics Quiz", passingScore: 0.7 }],
  },
  {
    key: "graphql",
    instructor: "marcus",
    title: "GraphQL APIs from Scratch",
    description:
      "Design and build a production GraphQL API: schemas, resolvers, DataLoader, authentication and performance.",
    category: "programming",
    status: CourseStatus.Published,
    price: 6999,
    pppEnabled: true,
    createdDaysAgo: 172,
    closedDaysAgo: 0,
    popularity: 1.2,
    modules: [
      {
        title: "GraphQL Fundamentals",
        lessons: ["What is GraphQL?", "Schemas and Types", "Queries and Mutations", "Resolvers"],
      },
      {
        title: "Real-World Concerns",
        lessons: ["The N+1 Problem", "DataLoader", "Authentication", "Error Handling"],
      },
      {
        title: "Going to Production",
        lessons: ["Caching", "Query Complexity Limits", "Monitoring", "Deploying"],
      },
    ],
    quizzes: [
      { lessonIndex: 3, title: "GraphQL Fundamentals Quiz", passingScore: 0.7 },
      { lessonIndex: 9, title: "Production GraphQL Quiz", passingScore: 0.65 },
    ],
  },
  {
    key: "docker",
    instructor: "marcus",
    title: "Docker for Node.js Developers",
    description:
      "Containerise Node.js services the right way: small images, multi-stage builds, local development with Compose and deployment.",
    category: "devops",
    status: CourseStatus.Published,
    price: 4499,
    pppEnabled: false,
    createdDaysAgo: 120,
    closedDaysAgo: 0,
    popularity: 0.9,
    modules: [
      {
        title: "Container Basics",
        lessons: ["Images and Containers", "Writing a Dockerfile", "Layer Caching"],
      },
      {
        title: "Production Images",
        lessons: ["Multi-Stage Builds", "Running as Non-Root", "Health Checks"],
      },
      {
        title: "Local Development",
        lessons: ["Docker Compose", "Hot Reloading in Containers", "Databases in Compose"],
      },
    ],
    quizzes: [
      { lessonIndex: 2, title: "Dockerfile Quiz", passingScore: 0.7 },
      { lessonIndex: 5, title: "Production Images Quiz", passingScore: 0.7 },
    ],
  },
  {
    key: "api-security",
    instructor: "marcus",
    title: "API Security Essentials",
    description:
      "Protect your APIs from the OWASP API Top 10: authentication, authorisation, rate limiting and input validation.",
    category: "programming",
    status: CourseStatus.Draft,
    price: 5499,
    pppEnabled: true,
    createdDaysAgo: 12,
    closedDaysAgo: 0,
    popularity: 0,
    modules: [
      {
        title: "Threat Modelling",
        lessons: ["The OWASP API Top 10", "Thinking Like an Attacker"],
      },
      {
        title: "Defences",
        lessons: ["Authentication Done Right", "Object-Level Authorisation", "Rate Limiting"],
      },
    ],
    quizzes: [{ lessonIndex: 1, title: "Threat Modelling Quiz", passingScore: 0.7 }],
  },
];

// A generic question bank. Each quiz draws 3–4 questions from it in a fixed,
// seed-determined order.
const QUESTION_BANK: QuestionSpec[] = [
  tf("Tests should verify behaviour through public interfaces.", true),
  tf("Every lesson in this module must be watched in order.", false),
  mc("What is the best first step when something breaks?", "Reproduce it reliably", [
    "Rewrite the module",
    "Add more logging everywhere",
    "Upgrade every dependency",
  ]),
  mc("Which practice reduces production incidents the most?", "Small, frequent, reviewed changes", [
    "Large quarterly releases",
    "Skipping code review",
    "Deploying on Friday evenings",
  ]),
  tf("Static types can catch some bugs before code runs.", true),
  mc("What does an idempotent operation guarantee?", "Repeating it has the same effect as doing it once", [
    "It always runs in constant time",
    "It never fails",
    "It cannot be cached",
  ]),
  tf("Caching never introduces bugs.", false),
  mc("Where should secrets such as API keys live?", "In environment variables or a secret store", [
    "Committed to the repository",
    "In client-side code",
    "In the README",
  ]),
  mc("What is a good reason to split a module?", "It has two unrelated responsibilities", [
    "It is longer than 20 lines",
    "Someone else wrote it",
    "It has a test file",
  ]),
  tf("Integration tests can use a real, in-memory database.", true),
];

const FIRST_NAMES = [
  "Aarav", "Amelia", "Ana", "Ben", "Carlos", "Chloe", "Daniel", "Diego", "Elif", "Ethan",
  "Fatima", "Felix", "Grace", "Hana", "Ibrahim", "Isla", "Jakub", "Jonas", "Kofi", "Lucas",
  "Maya", "Mei", "Mohammed", "Nadia", "Noah", "Nora", "Omar", "Priya", "Rafael", "Sara",
  "Tariq", "Thandi", "Tomás", "Valentina", "Wei", "Yuki", "Zara", "Zoe",
];

const LAST_NAMES = [
  "Adeyemi", "Almeida", "Bauer", "Chowdhury", "Costa", "Dubois", "Fischer", "García", "Gupta",
  "Hansen", "Ibrahim", "Kowalski", "Kumar", "Lee", "Lindqvist", "Mendoza", "Müller", "Nguyen",
  "Okafor", "Patel", "Reyes", "Santos", "Schmidt", "Silva", "Tanaka", "Wang", "Yilmaz",
];

// Weighted toward full-price countries, with a long tail across PPP tiers.
const COUNTRY_WEIGHTS = [
  ["US", 30], ["GB", 8], ["CA", 6], ["DE", 6], ["AU", 4], ["NL", 3], ["SE", 2],
  ["BR", 6], ["MX", 4], ["PL", 4], ["TR", 2],
  ["IN", 8], ["PH", 3], ["CO", 2], ["ZA", 2],
  ["NG", 4], ["PK", 2], ["KE", 2],
] as const;

const RATING_WEIGHTS = [
  [5, 42], [4, 30], [3, 14], [2, 8], [1, 6],
] as const;

const RNG_SEED = 0x5eed2026;
const STUDENT_COUNT = 50;
const TEAM_COURSE_KEY = "graphql";
const TEAM_COUNTRY = "BR";
const TEAM_SEATS = 8;
const TEAM_REDEMPTIONS = 5;
const TEAM_PURCHASE_DAYS_AGO = 48;

// ─── Entry point ───

export type GeneratedSeedInput = {
  db: Db;
  now: Date;
  instructors: { sarah: number; marcus: number };
  categoryIds: Record<string, number>;
  // Existing published courses that generated students may also join. Their
  // dates are read from the database, so they can't drift from the fixtures.
  existingCourses: { id: number; popularity: number }[];
};

type CourseStructure = {
  id: number;
  price: number;
  pppEnabled: boolean;
  createdDaysAgo: number;
  closedDaysAgo: number;
  popularity: number;
  lessonIds: number[];
  quizzes: {
    id: number;
    lessonIndex: number;
    passingScore: number;
    questions: { id: number; options: { id: number; correct: boolean }[] }[];
  }[];
};

type Student = {
  key: number;
  name: string;
  email: string;
  country: string;
  skill: number;
  diligence: number;
};

type PlannedEnrollment = {
  student: Student;
  course: CourseStructure;
  at: number; // days ago (fractional)
  viaCoupon: boolean;
};

export function seedGeneratedData(input: GeneratedSeedInput) {
  const { db, now } = input;
  const rng = createRng(RNG_SEED);
  const at = (daysAgo: number) =>
    new Date(now.getTime() - daysAgo * DAY_MS).toISOString();

  const counts = {
    courses: 0,
    students: 0,
    enrollments: 0,
    purchases: 0,
    progress: 0,
    quizAttempts: 0,
    ratings: 0,
    completed: 0,
  };

  // ── Courses, modules, lessons, quizzes ──

  const courseByKey = new Map<string, CourseStructure>();
  for (const spec of COURSES) {
    courseByKey.set(spec.key, insertCourse(db, rng, spec, input, at));
    counts.courses++;
  }

  const enrollable: CourseStructure[] = [
    ...COURSES.filter((c) => c.status !== CourseStatus.Draft).map(
      (c) => courseByKey.get(c.key)!
    ),
    ...input.existingCourses.map((c) =>
      loadCourseStructure(db, c.id, c.popularity, now)
    ),
  ];

  // ── Students ──

  const students: Student[] = [];
  const usedNames = new Set<string>();
  for (let i = 0; i < STUDENT_COUNT; i++) {
    let first: string, last: string;
    do {
      first = rng.pick(FIRST_NAMES);
      last = rng.pick(LAST_NAMES);
    } while (usedNames.has(`${first} ${last}`));
    usedNames.add(`${first} ${last}`);
    students.push({
      key: i,
      name: `${first} ${last}`,
      email: `${emailPart(first)}.${emailPart(last)}@learner.dev`,
      country: rng.weighted(COUNTRY_WEIGHTS),
      skill: rng.between(0.45, 0.95),
      diligence: rng.between(0, 1),
    });
  }

  // The team's coupon redeemers must share the buyer's country, as
  // couponService.redeemCoupon enforces.
  const redeemers = students.slice(0, TEAM_REDEMPTIONS);
  for (const s of redeemers) s.country = TEAM_COUNTRY;

  const teamBuyer: Student = {
    key: STUDENT_COUNT,
    name: "Beatriz Carvalho",
    email: "beatriz.carvalho@learner.dev",
    country: TEAM_COUNTRY,
    skill: 0,
    diligence: 0,
  };

  // ── Enrollment plan ──
  // At most one enrollment per student per course: the schema has no unique
  // index, so the plan is keyed on (student, course).

  const plan: PlannedEnrollment[] = [];
  const enrolledKeys = new Set<string>();
  const enrollKey = (s: Student, c: CourseStructure) => `${s.key}:${c.id}`;
  const teamCourse = courseByKey.get(TEAM_COURSE_KEY)!;

  for (const [i, student] of redeemers.entries()) {
    plan.push({
      student,
      course: teamCourse,
      at: TEAM_PURCHASE_DAYS_AGO - 1 - i * rng.between(2, 6),
      viaCoupon: true,
    });
    enrolledKeys.add(enrollKey(student, teamCourse));
  }

  for (const student of students) {
    const wanted = rng.weighted([[1, 40], [2, 35], [3, 18], [4, 7]] as const);
    for (let n = 0; n < wanted; n++) {
      const options = enrollable.filter(
        (c) => !enrolledKeys.has(enrollKey(student, c))
      );
      if (options.length === 0) break;
      const course = rng.weighted(options.map((c) => [c, c.popularity] as const));
      enrolledKeys.add(enrollKey(student, course));
      plan.push({
        student,
        course,
        at: sampleEnrollmentDaysAgo(rng, course),
        viaCoupon: false,
      });
    }
  }

  // ── Users ──
  // A student account is created shortly before its first activity.

  const userIds = new Map<number, number>();
  for (const student of [...students, teamBuyer]) {
    // Largest days-ago value is the student's first activity.
    const firstActivityDaysAgo = plan
      .filter((p) => p.student === student)
      .reduce((max, p) => Math.max(max, p.at), 0);
    const createdDaysAgo =
      student === teamBuyer
        ? TEAM_PURCHASE_DAYS_AGO + 2
        : Math.max(firstActivityDaysAgo, 0.1) + rng.between(0.05, 4);
    const [row] = db
      .insert(schema.users)
      .values({
        name: student.name,
        email: student.email,
        role: UserRole.Student,
        avatarUrl: `https://api.dicebear.com/9.x/avataaars/svg?seed=${encodeURIComponent(student.email)}`,
        createdAt: at(createdDaysAgo),
      })
      .returning()
      .all();
    userIds.set(student.key, row.id);
    counts.students++;
  }

  // ── Team purchase and coupons ──
  // One purchase row for all seats at the buyer's PPP price; redeemers get
  // enrollments but no purchase rows of their own.

  const teamPrice = priceFor(teamCourse, TEAM_COUNTRY);
  const [team] = db
    .insert(schema.teams)
    .values({ createdAt: at(TEAM_PURCHASE_DAYS_AGO) })
    .returning()
    .all();
  db.insert(schema.teamMembers)
    .values({
      teamId: team.id,
      userId: userIds.get(teamBuyer.key)!,
      role: TeamMemberRole.Admin,
      createdAt: at(TEAM_PURCHASE_DAYS_AGO),
    })
    .run();
  const [teamPurchase] = db
    .insert(schema.purchases)
    .values({
      userId: userIds.get(teamBuyer.key)!,
      courseId: teamCourse.id,
      amountPaid: teamPrice * TEAM_SEATS,
      country: TEAM_COUNTRY,
      createdAt: at(TEAM_PURCHASE_DAYS_AGO),
    })
    .returning()
    .all();
  counts.purchases++;

  const couponIds: number[] = [];
  for (let i = 0; i < TEAM_SEATS; i++) {
    const [coupon] = db
      .insert(schema.coupons)
      .values({
        teamId: team.id,
        courseId: teamCourse.id,
        code: `TEAM-GQL-${(1000 + i * 37).toString(36).toUpperCase()}${i}`,
        purchaseId: teamPurchase.id,
        createdAt: at(TEAM_PURCHASE_DAYS_AGO),
      })
      .returning()
      .all();
    couponIds.push(coupon.id);
  }

  // ── Enrollments, purchases, progress, quizzes, ratings ──
  // Inserted in chronological order so ids roughly follow time.

  plan.sort((a, b) => b.at - a.at || a.student.key - b.student.key);
  let couponIndex = 0;

  for (const p of plan) {
    const userId = userIds.get(p.student.key)!;
    const { course } = p;

    if (p.viaCoupon) {
      db.update(schema.coupons)
        .set({ redeemedByUserId: userId, redeemedAt: at(p.at) })
        .where(eq(schema.coupons.id, couponIds[couponIndex++]))
        .run();
    } else {
      // Purchase lands a few minutes before the enrollment it unlocks.
      db.insert(schema.purchases)
        .values({
          userId,
          courseId: course.id,
          amountPaid: priceFor(course, p.student.country),
          country: p.student.country,
          createdAt: at(p.at + rng.between(1, 10) / (24 * 60)),
        })
        .run();
      counts.purchases++;
    }

    // Lesson progress: each lesson is only reached if the previous one was
    // completed, so per-lesson completion can only fall through the course.
    const continueChance = 0.8 + p.student.diligence * 0.18;
    const lessonTimes: number[] = [];
    let cursor = p.at;
    for (let i = 0; i < course.lessonIds.length; i++) {
      if (i > 0 && !rng.chance(continueChance)) break;
      const next = cursor - rng.between(0.02, i === 0 ? 1 : 3);
      if (next <= 0) break; // hasn't got there yet
      cursor = next;
      lessonTimes.push(cursor);
    }

    for (const [i, t] of lessonTimes.entries()) {
      db.insert(schema.lessonProgress)
        .values({
          userId,
          lessonId: course.lessonIds[i],
          status: LessonProgressStatus.Completed,
          completedAt: at(t),
        })
        .run();
      counts.progress++;
    }
    const finished = lessonTimes.length === course.lessonIds.length;
    if (!finished && rng.chance(0.5)) {
      db.insert(schema.lessonProgress)
        .values({
          userId,
          lessonId: course.lessonIds[lessonTimes.length],
          status: LessonProgressStatus.InProgress,
        })
        .run();
      counts.progress++;
    }

    const completedDaysAgo = finished
      ? Math.max(lessonTimes[lessonTimes.length - 1] - 0.001, 0)
      : null;
    db.insert(schema.enrollments)
      .values({
        userId,
        courseId: course.id,
        enrolledAt: at(p.at),
        completedAt: completedDaysAgo === null ? null : at(completedDaysAgo),
      })
      .run();
    counts.enrollments++;
    if (finished) counts.completed++;

    // Quiz attempts on quizzes whose lesson the student completed. Failures
    // are often retried, with the student doing a little better each time.
    for (const quiz of course.quizzes) {
      const lessonTime = lessonTimes[quiz.lessonIndex];
      if (lessonTime === undefined) continue;
      let attemptAt = lessonTime - rng.between(0.001, 0.05);
      let skill = p.student.skill;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attemptAt <= 0) break;
        const passed = recordAttempt(db, rng, userId, quiz, skill, at(attemptAt));
        counts.quizAttempts++;
        if (passed || !rng.chance(0.65)) break;
        skill = Math.min(skill + 0.15, 0.98);
        attemptAt -= rng.between(0.01, 2);
      }
    }

    // Ratings come from students who engaged with the course.
    if (lessonTimes.length >= 2 && rng.chance(finished ? 0.75 : 0.4)) {
      const ratedAt = Math.max(
        lessonTimes[lessonTimes.length - 1] - rng.between(0.01, 3),
        0.001
      );
      db.insert(schema.courseRatings)
        .values({
          userId,
          courseId: course.id,
          rating: rng.weighted(RATING_WEIGHTS),
          createdAt: at(ratedAt),
          updatedAt: at(ratedAt),
        })
        .run();
      counts.ratings++;
    }
  }

  return counts;
}

// ─── Helpers ───

function emailPart(s: string) {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

function priceFor(course: CourseStructure, country: string) {
  return course.pppEnabled
    ? calculatePppPrice(course.price, country)
    : course.price;
}

// Uneven spread: a launch spike after the course opens, then steady growth
// toward the present, with a slow-season dip.
function sampleEnrollmentDaysAgo(rng: Rng, course: CourseStructure) {
  const open = Math.min(course.createdDaysAgo - 2, SPAN_DAYS);
  const close = course.closedDaysAgo + 0.05;
  for (;;) {
    let d: number;
    if (rng.chance(0.3)) {
      d = open - Math.min(-Math.log(1 - rng.next()) * 8, open - close);
    } else {
      d = close + (open - close) * Math.pow(rng.next(), 1.5);
    }
    const inDip = d > 100 && d < 125;
    if (inDip && rng.chance(0.6)) continue;
    if (d >= close && d <= open) return d;
  }
}

function recordAttempt(
  db: Db,
  rng: Rng,
  userId: number,
  quiz: CourseStructure["quizzes"][number],
  skill: number,
  attemptedAt: string
) {
  const choices = quiz.questions.map((q) => {
    const correct = rng.chance(skill);
    const pool = q.options.filter((o) => o.correct === correct);
    return { questionId: q.id, option: rng.pick(pool) };
  });
  const score =
    choices.filter((c) => c.option.correct).length / quiz.questions.length;
  const passed = score >= quiz.passingScore;
  const [attempt] = db
    .insert(schema.quizAttempts)
    .values({ userId, quizId: quiz.id, score, passed, attemptedAt })
    .returning()
    .all();
  for (const c of choices) {
    db.insert(schema.quizAnswers)
      .values({
        attemptId: attempt.id,
        questionId: c.questionId,
        selectedOptionId: c.option.id,
      })
      .run();
  }
  return passed;
}

function insertCourse(
  db: Db,
  rng: Rng,
  spec: CourseSpec,
  input: GeneratedSeedInput,
  at: (daysAgo: number) => string
): CourseStructure {
  const slug = spec.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
  const [course] = db
    .insert(schema.courses)
    .values({
      title: spec.title,
      slug,
      description: spec.description,
      salesCopy: `## ${spec.title}\n\n${spec.description}\n\n### What's inside\n\n${spec.modules
        .map((m) => `- **${m.title}**: ${m.lessons.join(", ")}`)
        .join("\n")}`,
      instructorId: input.instructors[spec.instructor],
      categoryId: input.categoryIds[spec.category],
      status: spec.status,
      price: spec.price,
      pppEnabled: spec.pppEnabled,
      createdAt: at(spec.createdDaysAgo),
      updatedAt: at(
        spec.status === CourseStatus.Archived ? spec.closedDaysAgo : spec.createdDaysAgo / 4
      ),
    })
    .returning()
    .all();

  const lessonIds: number[] = [];
  for (const [mi, m] of spec.modules.entries()) {
    const [mod] = db
      .insert(schema.modules)
      .values({
        courseId: course.id,
        title: m.title,
        position: mi + 1,
        createdAt: at(spec.createdDaysAgo),
      })
      .returning()
      .all();
    for (const [li, title] of m.lessons.entries()) {
      const [lesson] = db
        .insert(schema.lessons)
        .values({
          moduleId: mod.id,
          title,
          content: `## ${title}\n\nPart of **${m.title}** in *${spec.title}*.\n\nWork through the examples, then try the exercise at the end of the lesson.`,
          position: li + 1,
          durationMinutes: rng.int(5, 25),
          createdAt: at(spec.createdDaysAgo),
        })
        .returning()
        .all();
      lessonIds.push(lesson.id);
    }
  }

  const quizzes: CourseStructure["quizzes"] = [];
  for (const q of spec.quizzes) {
    const [quiz] = db
      .insert(schema.quizzes)
      .values({
        lessonId: lessonIds[q.lessonIndex],
        title: q.title,
        passingScore: q.passingScore,
      })
      .returning()
      .all();
    const questionCount = rng.int(3, 4);
    const start = rng.int(0, QUESTION_BANK.length - 1);
    const questions: CourseStructure["quizzes"][number]["questions"] = [];
    for (let i = 0; i < questionCount; i++) {
      const bankQuestion = QUESTION_BANK[(start + i) % QUESTION_BANK.length];
      const [question] = db
        .insert(schema.quizQuestions)
        .values({
          quizId: quiz.id,
          questionText: bankQuestion.text,
          questionType: bankQuestion.type,
          position: i + 1,
        })
        .returning()
        .all();
      const options = bankQuestion.options.map((o) => {
        const [option] = db
          .insert(schema.quizOptions)
          .values({ questionId: question.id, optionText: o.text, isCorrect: o.correct })
          .returning()
          .all();
        return { id: option.id, correct: o.correct };
      });
      questions.push({ id: question.id, options });
    }
    quizzes.push({
      id: quiz.id,
      lessonIndex: q.lessonIndex,
      passingScore: q.passingScore,
      questions,
    });
  }

  return {
    id: course.id,
    price: spec.price,
    pppEnabled: spec.pppEnabled,
    createdDaysAgo: spec.createdDaysAgo,
    closedDaysAgo: spec.closedDaysAgo,
    popularity: spec.popularity,
    lessonIds,
    quizzes,
  };
}

// Reads an existing course's lessons (in course order) and quizzes, so
// generated students can join hand-written courses too.
function loadCourseStructure(
  db: Db,
  courseId: number,
  popularity: number,
  now: Date
): CourseStructure {
  const course = db
    .select()
    .from(schema.courses)
    .where(eq(schema.courses.id, courseId))
    .get()!;
  const lessonRows = db
    .select({ id: schema.lessons.id, createdAt: schema.lessons.createdAt })
    .from(schema.lessons)
    .innerJoin(schema.modules, eq(schema.lessons.moduleId, schema.modules.id))
    .where(eq(schema.modules.courseId, courseId))
    .orderBy(asc(schema.modules.position), asc(schema.lessons.position))
    .all();
  const lessonIds = lessonRows.map((l) => l.id);
  // The course "opens" once all of its content exists, so no generated
  // activity predates the course or any of its lessons.
  const contentReadyAt = Math.max(
    Date.parse(course.createdAt),
    ...lessonRows.map((l) => Date.parse(l.createdAt))
  );
  // Rounded to whole days so millisecond and DST jitter in the fixture
  // timestamps can't change the generated (deterministic) data.
  const createdDaysAgo = Math.round((now.getTime() - contentReadyAt) / DAY_MS);

  const quizzes: CourseStructure["quizzes"] = [];
  for (const [lessonIndex, lessonId] of lessonIds.entries()) {
    const quizRows = db
      .select()
      .from(schema.quizzes)
      .where(eq(schema.quizzes.lessonId, lessonId))
      .orderBy(asc(schema.quizzes.id))
      .all();
    for (const quiz of quizRows) {
      const questions = db
        .select()
        .from(schema.quizQuestions)
        .where(eq(schema.quizQuestions.quizId, quiz.id))
        .orderBy(asc(schema.quizQuestions.position))
        .all()
        .map((question) => ({
          id: question.id,
          options: db
            .select()
            .from(schema.quizOptions)
            .where(eq(schema.quizOptions.questionId, question.id))
            .orderBy(asc(schema.quizOptions.id))
            .all()
            .map((o) => ({ id: o.id, correct: o.isCorrect })),
        }));
      quizzes.push({
        id: quiz.id,
        lessonIndex,
        passingScore: quiz.passingScore,
        questions,
      });
    }
  }

  return {
    id: course.id,
    price: course.price,
    pppEnabled: course.pppEnabled,
    createdDaysAgo,
    closedDaysAgo: 0,
    popularity,
    lessonIds,
    quizzes,
  };
}
