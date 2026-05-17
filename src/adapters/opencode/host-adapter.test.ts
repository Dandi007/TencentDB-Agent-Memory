import { describe, it, expect } from "bun:test";
import { OpenCodeHostAdapter } from "./host-adapter.js";
import type { OpenCodeHostAdapterOptions } from "./host-adapter.js";

function makeValidOpts(
  overrides?: Partial<OpenCodeHostAdapterOptions>,
): OpenCodeHostAdapterOptions {
  return {
    dataDir: "/tmp/tdai-data",
    workspaceDir: "/tmp/tdai-workspace",
    llmConfig: {
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-test-key",
      model: "test-model",
    },
    ...overrides,
  };
}

describe("OpenCodeHostAdapter", () => {
  it("#given valid options #when constructed #then exposes hostType 'standalone'", () => {
    const adapter = new OpenCodeHostAdapter(makeValidOpts());
    expect(adapter.hostType).toBe("standalone");
    console.info("pass: hostType is standalone");
  });

  it("#given default options #when getRuntimeContext #then returns userId='default_user', sessionId='', platform='opencode'", () => {
    const adapter = new OpenCodeHostAdapter(makeValidOpts());
    const ctx = adapter.getRuntimeContext();

    expect(ctx.userId).toBe("default_user");
    expect(ctx.sessionId).toBe("");
    expect(ctx.sessionKey).toBe("");
    expect(ctx.platform).toBe("opencode");
    console.info("pass: default runtime context");
  });

  it("#given session params #when buildRuntimeContextForRequest #then merges base + per-request fields", () => {
    const adapter = new OpenCodeHostAdapter(makeValidOpts());
    const ctx = adapter.buildRuntimeContextForRequest({
      sessionId: "ses_abc",
      sessionKey: "key_xyz",
    });

    expect(ctx.sessionId).toBe("ses_abc");
    expect(ctx.sessionKey).toBe("key_xyz");
    expect(ctx.platform).toBe("opencode");
    expect(ctx.workspaceDir).toBe("/tmp/tdai-workspace");
    expect(ctx.dataDir).toBe("/tmp/tdai-data");
    expect(ctx.userId).toBe("default_user");
    console.info("pass: buildRuntimeContextForRequest merges base + per-request");
  });

  it("#given empty apiKey #when constructed #then throws 'apiKey required'", () => {
    expect(() => {
      new OpenCodeHostAdapter(
        makeValidOpts({ llmConfig: { baseUrl: "https://api.example.com/v1", apiKey: "", model: "test-model" } }),
      );
    }).toThrow("apiKey required");
    console.info("pass: empty apiKey throws");
  });

  it("#given workspaceDir #when getRuntimeContext #then exposes that workspaceDir verbatim", () => {
    const ws = "/home/user/projects/my-agent";
    const adapter = new OpenCodeHostAdapter(makeValidOpts({ workspaceDir: ws }));
    const ctx = adapter.getRuntimeContext();

    expect(ctx.workspaceDir).toBe(ws);
    console.info("pass: workspaceDir exposed verbatim");
  });

  it("#given userId override #when buildRuntimeContextForRequest #then per-request userId wins", () => {
    const adapter = new OpenCodeHostAdapter(
      makeValidOpts({ defaultUserId: "base_user" }),
    );
    const ctx = adapter.buildRuntimeContextForRequest({
      sessionId: "ses_001",
      sessionKey: "key_001",
      userId: "override_user",
    });

    expect(ctx.userId).toBe("override_user");
    console.info("pass: per-request userId override wins");
  });
});