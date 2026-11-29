import { describe, expect, it } from "vitest";
import { appendSpoken, dictationError, speechRecognitionCtor } from "./dictation";

describe("dictation", () => {
  it("finds the standard or webkit constructor, or none", () => {
    class R {}
    expect(speechRecognitionCtor({ SpeechRecognition: R })).toBe(R);
    expect(speechRecognitionCtor({ webkitSpeechRecognition: R })).toBe(R);
    expect(speechRecognitionCtor({})).toBeNull();
    expect(speechRecognitionCtor(undefined)).toBeNull();
  });
  it("appends spoken text with single spaces", () => {
    expect(appendSpoken("", " hello ")).toBe("hello");
    expect(appendSpoken("Draft an email", "to Sam")).toBe("Draft an email to Sam");
    expect(appendSpoken("Hi ", "there")).toBe("Hi there");
    expect(appendSpoken("Hi", "  ")).toBe("Hi");
  });
  it("explains errors, and stays quiet on abort", () => {
    expect(dictationError("not-allowed")).toMatch(/blocked/);
    expect(dictationError("aborted")).toBeNull();
    expect(dictationError("weird")).toMatch(/stopped/);
  });
  it("words native app errors without browser wording", () => {
    expect(dictationError("not-allowed", "app")).toBe("Allow the microphone for Vixi AI on this device, then try again.");
    expect(dictationError("service-not-allowed", "app")).toMatch(/Vixi AI on this device/);
    expect(dictationError("network", "app")).toMatch(/when you’re online/);
    expect(dictationError("no-speech", "app")).toBe(dictationError("no-speech"));
    expect(dictationError("aborted", "app")).toBeNull();
    expect(dictationError("not-allowed")).toMatch(/browser/);
    expect(dictationError("network")).toMatch(/browser/);
  });
});
