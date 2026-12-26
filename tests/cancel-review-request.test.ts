import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { exportedDelegation } from "../modules/delegation";
import { asksAnnotation } from "../modules/delegation/annotations";
import { EMPTY_RECORD, parseDelegationRecord } from "../modules/delegation/record";
import { cancelledReviewsIn, openScopes, threadAsks, waitingThreads } from "../modules/delegation/waiting";
import { blankProjectState, createProjectStore } from "../modules/modules";
import type { Thread } from "../modules/workflow";

const AT = "2026-12-16T00:00:00.000Z";
const NONE: ReadonlySet<string> = new Set();

/** A thread on a register whose first message is a Review request of everything, then the messages given. */
function reviewThread(...later: Thread["messages"]): Thread {
  const request = { id: "request", author: { kind: "person" as const }, text: "Review everything.", at: AT, annotations: asksAnnotation({ kind: "review", covers: null, units: null, toSign: null }) };
  return { id: "thread", unitId: null, register: "needs", removedUnit: null, messages: [request, ...later], resolution: null };
}

describe("cancelling a Review request", () => {
  it("leaves the thread asking for an answer to the spec owner's message, however many messages follow", () => {
    const hey = { id: "hey", author: { kind: "person" as const }, text: "hey", at: AT };
    assert.equal(threadAsks(reviewThread(hey), NONE, NONE).kind, "review");
    assert.equal(threadAsks(reviewThread(hey), NONE, new Set(["request"])).kind, "message");
    assert.equal(threadAsks(reviewThread(), NONE, new Set(["request"])).kind, "message");
  });

  it("does not take back a later Review request", () => {
    const again = { id: "again", author: { kind: "person" as const }, text: "Review everything.", at: AT, annotations: asksAnnotation({ kind: "review", covers: null, units: null, toSign: null }) };
    assert.equal(threadAsks(reviewThread(again), NONE, new Set(["request"])).kind, "review");
  });

  it("sets a wait of the thread asking for an answer, not a review, once the record keeps it", () => {
    const project = createProjectStore(blankProjectState(), []);
    project.enableModules("Lending");
    const content = project.listedModules[0]!.content;
    const scopeId = project.idOf(content);
    const threadId = content.openRegisterThread("module-overview", "Review everything.", asksAnnotation({ kind: "review", covers: null, units: null, toSign: null }));
    content.replyAsSpecOwner(threadId, "hey");
    const messageId = content.threads.find(({ id }) => id === threadId)!.messages.at(-1)!.id;
    const requestId = content.threads.find(({ id }) => id === threadId)!.messages[0]!.id;
    const waits = [{ id: "wait", scopeId, threadId, messageId, since: AT, ended: null }];
    const asked = (record: typeof EMPTY_RECORD) => waitingThreads(openScopes(project), record, () => NONE).find(({ thread }) => thread.id === threadId)?.ask.kind;
    assert.equal(asked({ ...EMPTY_RECORD, waits }), "review");
    const record = { ...EMPTY_RECORD, waits, cancelledReviews: [{ scopeId, threadId, messageId: requestId, at: AT }] };
    assert.equal(asked(record), "message");
    assert.deepEqual([...cancelledReviewsIn(record, { scopeId, threadId })], [requestId]);
    assert.deepEqual([...cancelledReviewsIn(record, { scopeId, threadId: "other" })], []);
  });

  it("is kept with the record and exported with the threads the export holds", () => {
    const kept = { scopeId: "s", threadId: "t", messageId: "m", at: AT };
    const gone = { scopeId: "s", threadId: "gone", messageId: "m", at: AT };
    assert.deepEqual(parseDelegationRecord({ cancelledReviews: [kept, { scopeId: "s" }] }).cancelledReviews, [kept]);
    assert.deepEqual(exportedDelegation({ cancelledReviews: [kept, gone] }, [{ scopeId: "s", threadId: "t" }])?.cancelledReviews, [kept]);
    assert.equal(exportedDelegation({ cancelledReviews: [gone] }, [{ scopeId: "s", threadId: "t" }]), null);
  });
});
