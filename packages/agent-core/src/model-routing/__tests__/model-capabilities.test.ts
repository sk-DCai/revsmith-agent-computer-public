import { describe, expect, it } from "vitest";

import {
  attachmentSupportedNatively,
  classifyMime,
  getModelCapabilities,
} from "../model-capabilities.js";

describe("getModelCapabilities", () => {
  it("returns IMAGE_FILE for anthropic claude models", () => {
    expect(getModelCapabilities("anthropic/claude-opus-4-7")).toEqual({
      image: true,
      file: true,
      audio: false,
    });
    expect(
      getModelCapabilities("anthropic/claude-haiku-4-5-20251001"),
    ).toEqual({ image: true, file: true, audio: false });
  });

  it("returns IMAGE_FILE_AUDIO for google gemini models", () => {
    expect(getModelCapabilities("google/gemini-2-5-pro")).toEqual({
      image: true,
      file: true,
      audio: true,
    });
  });

  it("returns IMAGE_FILE for openai gpt-5.5 family", () => {
    expect(getModelCapabilities("openai/gpt-5.5-turbo")).toEqual({
      image: true,
      file: true,
      audio: false,
    });
  });

  it("returns IMAGE_ONLY for openai gpt-4o family", () => {
    expect(getModelCapabilities("openai/gpt-4o-2024-08-06")).toEqual({
      image: true,
      file: false,
      audio: false,
    });
  });

  it("returns IMAGE_ONLY for openai gpt-4.1 family", () => {
    expect(getModelCapabilities("openai/gpt-4.1-mini")).toEqual({
      image: true,
      file: false,
      audio: false,
    });
  });

  it("returns IMAGE_ONLY for moonshotai kimi k2.6 family", () => {
    expect(getModelCapabilities("moonshotai/kimi-k2.6-preview")).toEqual({
      image: true,
      file: false,
      audio: false,
    });
  });

  it("returns NONE for xiaomi mimo v2.5 pro", () => {
    expect(getModelCapabilities("xiaomi/mimo-v2.5-pro")).toEqual({
      image: false,
      file: false,
      audio: false,
    });
  });

  it("returns NONE for unknown models", () => {
    expect(getModelCapabilities("unknown/foo-bar")).toEqual({
      image: false,
      file: false,
      audio: false,
    });
    expect(getModelCapabilities("")).toEqual({
      image: false,
      file: false,
      audio: false,
    });
  });

  it("matches case-insensitively and trims whitespace", () => {
    expect(getModelCapabilities("  ANTHROPIC/Claude-Opus-4-7  ")).toEqual({
      image: true,
      file: true,
      audio: false,
    });
  });

  it("uses longest-prefix-wins ordering (openai/gpt-5.5 vs gpt-4o)", () => {
    // The prefix table is ordered so anthropic, google, openai/gpt-5.5,
    // openai/gpt-4o, openai/gpt-4.1, moonshotai, xiaomi are searched in that
    // order. gpt-5.5 should NOT match gpt-4o.
    expect(getModelCapabilities("openai/gpt-5.5-mini").file).toBe(true);
    expect(getModelCapabilities("openai/gpt-4o-mini").file).toBe(false);
  });
});

describe("classifyMime", () => {
  it("classifies image/* as image", () => {
    expect(classifyMime("image/png")).toBe("image");
    expect(classifyMime("image/jpeg")).toBe("image");
  });
  it("classifies audio/* as audio", () => {
    expect(classifyMime("audio/mpeg")).toBe("audio");
  });
  it("classifies application/pdf, application/* and text/* as file", () => {
    expect(classifyMime("application/pdf")).toBe("file");
    expect(classifyMime("application/json")).toBe("file");
    expect(classifyMime("text/plain")).toBe("file");
  });
  it("classifies others as other", () => {
    expect(classifyMime("video/mp4")).toBe("other");
  });
});

describe("attachmentSupportedNatively", () => {
  const caps = getModelCapabilities("anthropic/claude-opus-4-7");
  it("supports images when caps.image is true", () => {
    expect(attachmentSupportedNatively("image/png", caps)).toBe(true);
  });
  it("supports application/pdf when caps.file is true", () => {
    expect(attachmentSupportedNatively("application/pdf", caps)).toBe(true);
  });
  it("does not support audio when caps.audio is false", () => {
    expect(attachmentSupportedNatively("audio/mpeg", caps)).toBe(false);
  });
  it("returns false for unknown mime kind", () => {
    expect(attachmentSupportedNatively("video/mp4", caps)).toBe(false);
  });
});
