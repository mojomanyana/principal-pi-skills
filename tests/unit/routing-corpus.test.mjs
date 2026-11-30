/**
 * Shape checks for the routing examples of the two executing roles, `qa` and `red-team`.
 *
 * evals/triggers.json holds 12 queries that should route to a skill and 8 that should not;
 * evals/adversarial-triggers.json holds queries on the boundary between two skills.
 * scripts/check-skill-triggers.mjs validates that shape and then asks a model to route every
 * query. Only the validation runs here: it needs no model.
 *
 * These tests do not show that a model routes the queries correctly. That is the model run, and
 * on this tree it cannot start: scripts/skill-descriptions.mjs still lists the retired skills
 * `decide` and `test-review`, whose SKILL.md files no longer exist. For the same reason the
 * corpus has no label for `test-engineer`, so that boundary appears only as negative examples.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { validateTriggerCorpus } from "../../scripts/check-skill-triggers.mjs";
import { loadSkillDescriptions, SKILLS } from "../../scripts/skill-descriptions.mjs";

const root = resolve(import.meta.dirname, "../..");
const json = (rel) => JSON.parse(readFileSync(resolve(root, rel), "utf8"));
const cases = json("evals/triggers.json");
const adversarial = json("evals/adversarial-triggers.json");
const ROLES = ["qa", "red-team"];

// Breaks if a query is added or removed so that a skill no longer has exactly 12 positive and 8
// negative examples, if an id is repeated, if an example names a skill the corpus does not know,
// or if a collision family falls below its minimum in scripts/check-skill-triggers.mjs.
test("the routing corpus passes its own validation", () => {
  validateTriggerCorpus(cases, adversarial);
});

for (const role of ROLES) {
  // Breaks if the role is dropped from SKILLS in scripts/skill-descriptions.mjs, or if its
  // examples are deleted: the validator only counts examples for the skills it is told about.
  test(`${role}: the corpus holds 12 positive and 8 negative routing examples`, () => {
    assert.ok(SKILLS.includes(role), `scripts/skill-descriptions.mjs must list ${role}`);
    const own = cases.filter((item) => item.skill === role);
    assert.equal(own.filter((item) => item.positive).length, 12);
    assert.equal(own.filter((item) => !item.positive).length, 8);
  });

  // Breaks if the boundary queries against `review` or `debug` are removed, or if none of them
  // is labelled for this role: a boundary that only ever resolves to the other skill tests nothing
  // about this one.
  test(`${role}: boundary queries against review and debug exist and some resolve to ${role}`, () => {
    for (const other of ["review", "debug"]) {
      const family = adversarial.filter((item) => item.collision === `${role}->${other}`);
      assert.ok(family.length >= 2, `expected boundary queries for ${role}->${other}`);
      assert.ok(family.some((item) => item.intended === role), `${role}->${other}: no query is intended for ${role}`);
      assert.ok(family.some((item) => item.intended === other), `${role}->${other}: no query is intended for ${other}`);
    }
  });

  // Breaks if the skill description is emptied, loses its "Use" opening, or the frontmatter name
  // stops matching the directory: the routing scripts load descriptions through this function.
  test(`${role}: the routing scripts can load the skill description`, () => {
    const [loaded] = loadSkillDescriptions(root, [role]);
    assert.equal(loaded.name, role);
    assert.match(loaded.description, /^Use /);
  });
}

// Breaks if the queries that separate the two new roles from each other are removed. The two
// share a tool ceiling and both run the delivery, so this is their likeliest confusion.
test("boundary queries separate qa from red-team in both directions", () => {
  const family = adversarial.filter((item) => item.collision === "qa->red-team");
  assert.ok(family.some((item) => item.intended === "qa"));
  assert.ok(family.some((item) => item.intended === "red-team"));
});
