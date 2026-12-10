import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PullRequestReference } from "./pullRequestCache";
import { createPullRequestStatusQueue, maxStatusDelayMs, minReadGapMs, retryDelayMs, statusDelayMs } from "./pullRequestStatusQueue";

const ref = (number: number): PullRequestReference => ({ owner: "acme", repo: "widget", number });

const setup = (read?: (batch: PullRequestReference[]) => Promise<PullRequestReference[]>) => {
  const reads: (number | string)[][] = [];
  const queue = createPullRequestStatusQueue(async (batch) => {
    reads.push(batch.map((pr) => pr.number));
    return read ? read(batch) : batch;
  });
  return { queue, reads };
};

describe("createPullRequestStatusQueue", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("reads a burst of events as one batch", async () => {
    const { queue, reads } = setup();

    queue.schedule([ref(1)]);
    queue.schedule([ref(1), ref(2)]);
    await vi.advanceTimersByTimeAsync(statusDelayMs);

    expect(reads).toEqual([[1, 2]]);
  });

  it("is not put off forever by steady events", async () => {
    const { queue, reads } = setup();

    for (let elapsed = 0; elapsed < maxStatusDelayMs; elapsed += 1000) {
      queue.schedule([ref(1)]);
      await vi.advanceTimersByTimeAsync(1000);
    }

    expect(reads).toEqual([[1]]);
  });

  it("does not read early when an event asks for a longer wait", async () => {
    const { queue, reads } = setup();

    queue.schedule([ref(1)], 10_000);
    queue.schedule([ref(1)], 2000);
    await vi.advanceTimersByTimeAsync(9000);
    expect(reads).toEqual([]);

    await vi.advanceTimersByTimeAsync(1000);
    expect(reads).toEqual([[1]]);
  });

  it("never overlaps reads, and leaves a gap between them", async () => {
    const { queue, reads } = setup(async (batch) => {
      await new Promise((r) => setTimeout(r, 4000));
      return batch;
    });

    queue.schedule([ref(1)]);
    await vi.advanceTimersByTimeAsync(statusDelayMs);
    queue.schedule([ref(2)]);
    await vi.advanceTimersByTimeAsync(4000 + minReadGapMs - 1);
    expect(reads).toEqual([[1]]);

    await vi.advanceTimersByTimeAsync(1);
    expect(reads).toEqual([[1], [2]]);
  });

  it("asks again about an unsettled status, then gives up", async () => {
    const { queue, reads } = setup(async (batch) => batch.filter((pr) => pr.number !== 1));

    queue.schedule([ref(1), ref(2)]);
    await vi.advanceTimersByTimeAsync(statusDelayMs + retryDelayMs * 10);

    expect(reads).toEqual([[1, 2], [1], [1]]);
  });

  it("retries after a failed read", async () => {
    let calls = 0;
    const { queue, reads } = setup(async (batch) => {
      if (calls++ === 0) throw new Error("502");
      return batch;
    });

    queue.schedule([ref(1)]);
    await vi.advanceTimersByTimeAsync(statusDelayMs + retryDelayMs * 10);

    expect(reads).toEqual([[1], [1]]);
  });

  it("reads nothing once disposed", async () => {
    const { queue, reads } = setup();

    queue.schedule([ref(1)]);
    queue.dispose();
    await vi.advanceTimersByTimeAsync(maxStatusDelayMs);

    expect(reads).toEqual([]);
  });
});
