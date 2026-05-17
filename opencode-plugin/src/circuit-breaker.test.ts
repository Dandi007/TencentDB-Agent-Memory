import { describe, expect, it } from "bun:test";
import { CircuitBreaker } from "./circuit-breaker";

describe("CircuitBreaker", () => {
  it("starts closed", () => {
    const cb = new CircuitBreaker();
    expect(cb.isOpen()).toBe(false);
  });

  it("stays closed after fewer than 5 failures", () => {
    const cb = new CircuitBreaker();
    for (let i = 0; i < 4; i++) cb.recordFailure();
    expect(cb.isOpen()).toBe(false);
  });

  it("5 consecutive failures opens breaker", () => {
    const cb = new CircuitBreaker();
    for (let i = 0; i < 5; i++) cb.recordFailure();
    expect(cb.isOpen()).toBe(true);
  });

  it("recordSuccess resets failures and closes breaker", () => {
    const cb = new CircuitBreaker();
    for (let i = 0; i < 4; i++) cb.recordFailure();
    cb.recordSuccess();
    expect(cb.isOpen()).toBe(false);
    // verify counter reset: 5 more failures should open again
    for (let i = 0; i < 5; i++) cb.recordFailure();
    expect(cb.isOpen()).toBe(true);
  });

  it("recordSuccess closes an open breaker", () => {
    const cb = new CircuitBreaker();
    for (let i = 0; i < 5; i++) cb.recordFailure();
    expect(cb.isOpen()).toBe(true);
    cb.recordSuccess();
    expect(cb.isOpen()).toBe(false);
  });

  it("forceOpen sets state immediately", () => {
    const cb = new CircuitBreaker();
    expect(cb.isOpen()).toBe(false);
    cb.forceOpen("manual override");
    expect(cb.isOpen()).toBe(true);
  });

  it("forceOpen retains reason", () => {
    const cb = new CircuitBreaker();
    cb.forceOpen("plugin config reload");
    expect(cb.getReason()).toBe("plugin config reload");
  });

  it("reset returns to closed", () => {
    const cb = new CircuitBreaker();
    for (let i = 0; i < 5; i++) cb.recordFailure();
    expect(cb.isOpen()).toBe(true);
    cb.reset();
    expect(cb.isOpen()).toBe(false);
  });

  it("reset clears reason", () => {
    const cb = new CircuitBreaker();
    cb.forceOpen("test");
    expect(cb.getReason()).toBe("test");
    cb.reset();
    expect(cb.getReason()).toBeNull();
  });

  it("reset clears failure counter", () => {
    const cb = new CircuitBreaker();
    for (let i = 0; i < 4; i++) cb.recordFailure();
    cb.reset();
    // after reset, need 5 fresh failures to open
    for (let i = 0; i < 5; i++) cb.recordFailure();
    expect(cb.isOpen()).toBe(true);
  });

  it("auto-open reason is set", () => {
    const cb = new CircuitBreaker();
    for (let i = 0; i < 5; i++) cb.recordFailure();
    expect(cb.getReason()).toContain("5 consecutive failures");
  });
});