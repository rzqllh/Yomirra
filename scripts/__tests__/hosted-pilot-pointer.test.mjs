import assert from "node:assert/strict";
import test from "node:test";
import { restoreHostedPilotPrimary, withHostedPilotStandby } from "../lib/hosted-pilot-pointer.mjs";

const primary = { snapshot: "a" };
const standby = { snapshot: "b" };

function fixture() {
  let pointer = primary.snapshot;
  const compareAndSet = async (from, to) => {
    if (pointer !== from.snapshot) return 0;
    pointer = to.snapshot;
    return 1;
  };
  const readWithWriter = async () => pointer;
  const restore = (overrides) => restoreHostedPilotPrimary({
    compareAndSet, readWithWriter, primary, standby, ...overrides,
  });
  return { compareAndSet, readWithWriter, restore };
}

test("restores via writer when the runtime read token fails after activation", async () => {
  const state = fixture();
  const unavailable = new Error("reader unavailable");
  await assert.rejects(withHostedPilotStandby({
    activate: () => state.compareAndSet(primary, standby),
    verify: () => { throw unavailable; },
    restore: () => state.restore(),
  }), (error) => error === unavailable);
  assert.equal(await state.readWithWriter(), primary.snapshot);
});

test("restores when activation committed and its response failed", async () => {
  const state = fixture();
  const unavailable = new Error("activation response lost");
  await assert.rejects(withHostedPilotStandby({
    activate: async () => {
      await state.compareAndSet(primary, standby);
      throw unavailable;
    },
    verify: () => assert.fail("must not query standby after failed activation"),
    restore: () => state.restore(),
  }), (error) => error === unavailable);
  assert.equal(await state.readWithWriter(), primary.snapshot);
});

test("confirms primary with the writer when rollback response is lost or makes no change", async () => {
  const state = fixture();
  await state.compareAndSet(primary, standby);
  await state.restore({ compareAndSet: async (from, to) => {
    await state.compareAndSet(from, to);
    throw new Error("rollback response lost");
  } });
  await state.restore();
  assert.equal(await state.readWithWriter(), primary.snapshot);
});

test("retains the operation error and reports an unresolved cleanup failure", async () => {
  const state = fixture();
  const unexpected = { snapshot: "foreign" };
  const operationError = new Error("query failed");
  await assert.rejects(withHostedPilotStandby({
    activate: () => state.compareAndSet(primary, standby),
    verify: async () => {
      await state.compareAndSet(standby, unexpected);
      throw operationError;
    },
    restore: () => state.restore(),
  }), (error) => {
    assert(error instanceof AggregateError);
    assert.equal(error.cause, operationError);
    assert.equal(error.errors[0], operationError);
    assert.match(error.errors[1].message, /confirm hosted pilot pointer rollback/);
    return true;
  });
  assert.equal(await state.readWithWriter(), unexpected.snapshot);
});
