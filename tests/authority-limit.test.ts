// NX-28: a change to an authority limit is itself a governed W1 request, approved only
// one level above the limit's owner. Synthetic data only.

import { test } from "node:test";
import assert from "node:assert/strict";
import { AUTHORITY_SYSTEM, Governor, Ledger, LimitAdapter, type GovResult } from "../src/index";
import { LIMIT, SITE, people as P } from "./helpers";

const LIMIT_ID = "limit:maintenance-reprioritisation";

async function setup(limit: Record<string, unknown> = LIMIT) {
  const ledger = new Ledger(null);
  await ledger.write(LIMIT_ID, limit, "site-config");
  const adapter = new LimitAdapter(() => ledger, (id) => id.startsWith("limit:"));
  const gov = new Governor({
    ledger: () => ledger, site: SITE,
    resolveTarget: (id) => (id.startsWith("limit:") ? { system: AUTHORITY_SYSTEM, recordId: id } : null),
    adapters: new Map([[AUTHORITY_SYSTEM, adapter]]),
    limits: () => [{ elementId: LIMIT_ID, value: ledger.current(LIMIT_ID)!.value }],
    verifyWindowMs: 1_000,
  });
  return { ledger, gov };
}

const widen = (key: string, proposed: Record<string, unknown> = { delegatedLimitUsd: 50000 }) => ({
  idempotencyKey: key, target: { elementId: LIMIT_ID }, proposed, compensation: { proposed: { delegatedLimitUsd: LIMIT.delegatedLimitUsd } },
  justification: { decisionRef: "decision:raise-planner-limit" },
});
const ok = (r: GovResult) => { assert.equal(r.ok, true, JSON.stringify(r)); return r as Extract<GovResult, { ok: true }>; };
const status = (r: GovResult) => (r.ok ? 200 : r.status);

test("a limit change escalates to the role above the owner; the owner and its approvers cannot approve it", async () => {
  const { ledger, gov } = await setup();
  const r = ok(await gov.request(P.manager, widen("w1")));
  assert.equal(r.value.status, "requested");
  assert.deepEqual(r.value.authority.approverRoles, ["plant-manager"]);
  assert.equal(r.value.authority.escalation, "escalates");
  assert.equal(status(await gov.decide(P.manager, r.id, { decision: "approve" })), 403, "the owner may not widen its own limit");
  assert.equal(status(await gov.decide(P.planner, r.id, { decision: "approve" })), 403, "nor may the people the limit constrains");
  const d = ok(await gov.decide(P.plant, r.id, { decision: "approve" }));
  assert.equal(d.value.status, "verified", d.value.statusDetail ?? "");
  assert.equal((ledger.current(LIMIT_ID)!.value as { delegatedLimitUsd: number }).delegatedLimitUsd, 50000);
});

test("a change that would break the limit's identity or shape is refused before anyone is asked", async () => {
  const { gov } = await setup();
  assert.equal(status(await gov.request(P.manager, widen("w2", { site: "elsewhere" }))), 422);
  assert.equal(status(await gov.request(P.manager, widen("w3", { exceptionType: "other" }))), 422);
  assert.equal(status(await gov.request(P.manager, widen("w4", { ownerRole: 7 }))), 422);
});

test("a limit that names no role above its owner can be changed only in the site config", async () => {
  const { aboveOwnerRole: _a, ...noAbove } = LIMIT;
  const { gov } = await setup(noAbove);
  const r = ok(await gov.request(P.manager, widen("w5")));
  assert.equal(r.value.status, "rejected");
  assert.match(r.value.statusDetail ?? "", /NX-28/);
});
