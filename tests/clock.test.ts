import assert from "node:assert/strict";
import test from "node:test";
import {
  clockFace,
  clockFocus,
  clockPlan,
  clockPlanForScheme,
  clockWorkout,
  minutesRemaining,
  prestartCues,
  prestartSecond,
  roundTotal,
  sessionElapsedSec,
  showsRoundCounter,
  splitElapsed,
  type ClockPart,
} from "../lib/clock";

function part(overrides: Partial<ClockPart> = {}): ClockPart {
  return {
    id: 1,
    name: "Metcon",
    kind: "metcon",
    scoreType: "time",
    timeCapSec: null,
    format: "For Time",
    ...overrides,
  };
}

test("for time counts up and saves", () => {
  const plan = clockPlan("for_time", part());
  assert.equal(plan.kind, "up");
  assert.equal(plan.savesTime, true);
  assert.equal(clockFace(plan, 187).display, "3:07");
});

test("a capped for-time counts down, then into overtime", () => {
  const plan = clockPlan("for_time", part({ timeCapSec: 720 }));
  assert.equal(plan.kind, "capped");
  assert.equal(plan.savesTime, true);
  assert.equal(clockFace(plan, 0).display, "12:00");
  assert.equal(clockFace(plan, 690).display, "0:30");
  assert.equal(clockFace(plan, 732).display, "+0:12");
  assert.equal(clockFace(plan, 732).caption, "Over");
});

test("AMRAP counts down and does not save a time", () => {
  const plan = clockPlan("amrap", part({ scoreType: "rounds_reps", timeCapSec: 720, format: "AMRAP" }));
  assert.equal(plan.kind, "down");
  assert.equal(plan.savesTime, false);
  assert.equal(clockFace(plan, 700).display, "0:20");
  assert.equal(clockFace(plan, 800).display, "0:00");
});

test("AMRAP 12 in the format is twelve minutes", () => {
  const plan = clockPlan("mixed", part({ scoreType: "rounds_reps", format: "AMRAP 12" }));
  assert.equal(plan.kind, "down");
  assert.equal(plan.seconds, 720);
});

test("EMOM resets every minute and does not save", () => {
  const plan = clockPlan("emom", part({ scoreType: "reps", format: "EMOM" }));
  assert.equal(plan.kind, "minute");
  assert.equal(plan.seconds, 60);
  assert.equal(plan.savesTime, false);
  assert.equal(clockFace(plan, 0).caption, "Min 1");
  assert.equal(clockFace(plan, 61).display, "0:01");
  assert.equal(clockFace(plan, 61).caption, "Min 2");
  assert.equal(clockFace(plan, 61).mark, 1);
});

test("E2MOM uses a two minute window", () => {
  const plan = clockPlan("emom", part({ scoreType: "reps", format: "E2MOM" }));
  assert.equal(plan.kind, "minute");
  assert.equal(plan.seconds, 120);
  assert.equal(clockFace(plan, 121).caption, "Rd 2");
});

test("a heavy lift counts down five minutes and resets", () => {
  const plan = clockPlan("heavy", part({ kind: "strength", scoreType: "load", format: "Heavy Day" }));
  assert.equal(plan.kind, "interval");
  assert.equal(plan.seconds, 300);
  assert.equal(plan.savesTime, false);
  assert.equal(clockFace(plan, 0).display, "5:00");
  assert.equal(clockFace(plan, 299).display, "0:01");
  assert.equal(clockFace(plan, 300).display, "5:00");
  assert.equal(clockFace(plan, 300).caption, "Set 2");
});

test("every 2:00 overrides the heavy window", () => {
  const plan = clockPlan("heavy", part({ scoreType: "load", format: "Every 2:00 x 5" }));
  assert.equal(plan.seconds, 120);
});

test("work and rest intervals alternate", () => {
  const plan = clockPlan("interval", part({ scoreType: "reps", format: "4x2:00 on / 1:00 off" }));
  assert.equal(plan.kind, "interval");
  assert.equal(plan.seconds, 120);
  assert.equal(plan.restSec, 60);
  assert.equal(clockFace(plan, 0).caption, "Work");
  assert.equal(clockFace(plan, 120).caption, "Rest");
  assert.equal(clockFace(plan, 120).display, "1:00");
  assert.equal(clockFace(plan, 180).caption, "Work");
});

test("a fixed interval stops after its rounds", () => {
  const plan = clockPlanForScheme({ type: "intervals", rounds: 6, workSec: 60, restSec: 60, task: "amrap" });
  assert.equal(plan.kind, "interval");
  assert.equal(plan.count, 6);
  assert.equal(clockFace(plan, 6 * 120 - 1).caption, "Rest");
  assert.equal(clockFace(plan, 6 * 120).caption, "Done");
});

test("an EMOM is a minute clock, not a cap", () => {
  const plan = clockPlan("emom", part({ scoreType: "time", timeCapSec: 720, format: "EMOM 12" }));
  assert.equal(plan.kind, "minute");
  assert.equal(plan.savesTime, false);
  assert.equal(plan.count, 12);
  assert.equal(clockFace(plan, 0).caption, "Min 1");
  assert.equal(clockFace(plan, 11 * 60).caption, "Min 12");
  assert.equal(clockFace(plan, 12 * 60).caption, "Done");
});

test("a strength piece does not inherit the day clock", () => {
  const plan = clockPlan("emom", part({ kind: "strength", scoreType: "time", timeCapSec: 600, format: "5x3" }));
  assert.equal(plan.kind, "capped");
  assert.equal(plan.label, "Cap");
});

test("a warm-up does not own the clock", () => {
  const workout = clockWorkout("amrap", "2026-10-04", "kt", [
    part({ id: 1, name: "Warm-up", kind: "metcon", scoreType: "time", timeCapSec: 300, format: "AMRAP 5" }),
    part({ id: 2, name: "Metcon", kind: "metcon", scoreType: "rounds_reps", format: "AMRAP 12" }),
  ]);
  assert.equal(workout?.defaultId, 2);
  assert.deepEqual(
    workout?.parts.map((item) => item.id),
    [2],
  );
});

test("the metcon is the default clock", () => {
  const workout = clockWorkout("skill_metcon", "2026-10-04", "kt", [
    part({ id: 2, name: "Squat", kind: "strength", scoreType: "load", format: "Heavy Day" }),
    part({ id: 3, name: "Fran", kind: "metcon", scoreType: "time", format: "For Time" }),
  ]);
  assert.equal(workout?.defaultId, 3);
  assert.equal(workout?.parts.length, 2);
});

test("prestart counts from 10 and beeps on 5, 4, 3, 2, 1, and go", () => {
  assert.equal(prestartSecond(10), 10);
  assert.equal(prestartSecond(9.2), 10);
  assert.equal(prestartSecond(9), 9);
  assert.equal(prestartSecond(3), 3);
  assert.equal(prestartSecond(0.2), 1);
  assert.equal(prestartSecond(0), 0);
  assert.equal(prestartSecond(12), 10);
  assert.deepEqual(prestartCues(10, 10), []);
  assert.deepEqual(prestartCues(10, 9), []);
  assert.deepEqual(prestartCues(6, 5), ["tick"]);
  assert.deepEqual(prestartCues(5, 4), ["tick"]);
  assert.deepEqual(prestartCues(4, 3), ["tick"]);
  assert.deepEqual(prestartCues(3, 2), ["tick"]);
  assert.deepEqual(prestartCues(2, 1), ["tick"]);
  assert.deepEqual(prestartCues(1, 0), ["go"]);
  assert.deepEqual(prestartCues(6, 0), ["tick", "tick", "tick", "tick", "tick", "go"]);
});

test("the workout clock takes the dock when active or scrolled into view", () => {
  assert.equal(clockFocus({ onWorkout: true, hasWorkout: true, workoutActive: true, workoutInView: false }), "workout");
  assert.equal(clockFocus({ onWorkout: true, hasWorkout: true, workoutActive: false, workoutInView: true }), "workout");
  assert.equal(clockFocus({ onWorkout: true, hasWorkout: true, workoutActive: false, workoutInView: false }), "session");
  assert.equal(clockFocus({ onWorkout: true, hasWorkout: false, workoutActive: true, workoutInView: true }), "session");
  assert.equal(clockFocus({ onWorkout: false, hasWorkout: true, workoutActive: true, workoutInView: true }), "session");
});

test("session clock accumulates only while running", () => {
  assert.equal(sessionElapsedSec(90, null, 500_000), 90);
  assert.equal(sessionElapsedSec(90, 400_000, 500_000), 190);
  assert.equal(sessionElapsedSec(90, 600_000, 500_000), 90);
  assert.equal(sessionElapsedSec(-5, null, 500_000), 0);
});

test("round counter knows its total and when to show", () => {
  assert.equal(roundTotal("5 rounds for time"), 5);
  assert.equal(roundTotal("AMRAP 12"), null);
  assert.equal(showsRoundCounter({ scoreType: "rounds_reps", format: "AMRAP 12" }), true);
  assert.equal(showsRoundCounter({ scoreType: "time", format: "5 rounds for time" }), true);
  assert.equal(showsRoundCounter({ scoreType: "time", format: "For Time" }), false);
});

test("elapsed time splits into the score fields", () => {
  assert.deepEqual(splitElapsed(187), { minutes: 3, seconds: 7 });
  assert.equal(splitElapsed(0), null);
});

test("minute warnings count down for timed clocks", () => {
  const amrap = clockPlanForScheme({ type: "amrap", minutes: 12 });
  assert.equal(minutesRemaining(amrap, 0), 12);
  assert.equal(minutesRemaining(amrap, 419), 6);
  assert.equal(minutesRemaining(amrap, 420), 5);
  assert.equal(minutesRemaining(amrap, 480), 4);
  assert.equal(minutesRemaining(amrap, 660), 1);
  assert.equal(minutesRemaining(amrap, 720), null);

  const capped = clockPlan("for_time", part({ timeCapSec: 600 }));
  assert.equal(minutesRemaining(capped, 60), 9);
  assert.equal(minutesRemaining(capped, 300), 5);
  assert.equal(minutesRemaining(capped, 600), null);

  const emom = clockPlanForScheme({ type: "emom", minutes: 10 });
  assert.equal(minutesRemaining(emom, 0), 10);
  assert.equal(minutesRemaining(emom, 540), 1);

  const intervals = clockPlanForScheme({ type: "intervals", rounds: 6, workSec: 60, restSec: 60, task: "amrap" });
  assert.equal(minutesRemaining(intervals, 0), 12);
  assert.equal(minutesRemaining(intervals, 720), null);

  const open = clockPlan("for_time", part());
  assert.equal(minutesRemaining(open, 300), null);
});
