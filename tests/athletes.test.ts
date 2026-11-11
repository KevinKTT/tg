import assert from "node:assert/strict";
import test from "node:test";
import {
  MEMBER_COLORS,
  defaultMemberColor,
  inkForColor,
  normalizeMemberColor,
} from "../lib/athletes";

test("normalizes member colors to lowercase six-digit hex", () => {
  assert.equal(normalizeMemberColor("#ABC"), "#aabbcc");
  assert.equal(normalizeMemberColor(" #5B9CF8 "), "#5b9cf8");
  assert.equal(normalizeMemberColor("blue"), "");
  assert.equal(normalizeMemberColor(""), "");
  assert.equal(normalizeMemberColor("#12345"), "");
});

test("cycles default member colors", () => {
  assert.equal(defaultMemberColor(0), MEMBER_COLORS[0]);
  assert.equal(defaultMemberColor(MEMBER_COLORS.length), MEMBER_COLORS[0]);
  assert.equal(defaultMemberColor(-3), MEMBER_COLORS[0]);
});

test("picks readable ink for light and dark member colors", () => {
  assert.equal(inkForColor("#ffffff"), "#1a1208");
  assert.equal(inkForColor("#000000"), "#f4efe6");
  assert.equal(inkForColor("not-a-color"), "#1a1208");
});
