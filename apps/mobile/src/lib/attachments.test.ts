import { beforeEach, describe, expect, it, vi } from "vitest";

const os = vi.hoisted(() => ({ OS: "ios" }));
const picker = vi.hoisted(() => ({
  requestMediaLibraryPermissionsAsync: vi.fn(async () => ({ granted: false })),
  requestCameraPermissionsAsync: vi.fn(async () => ({ granted: false })),
  launchImageLibraryAsync: vi.fn(async () => ({ canceled: false, assets: [{ uri: "file:///a.heic", type: "image", fileName: "a.heic", mimeType: "image/heic", fileSize: 3 }] })),
}));
vi.mock("react-native", () => ({ Platform: os }));
vi.mock("expo-image-picker", () => picker);
vi.mock("expo-document-picker", () => ({}));

import { AccessOffError, pickPhotos, takePhoto } from "./attachments";

describe("iOS QA r2: photo attach uses the limited picker", () => {
  beforeEach(() => { vi.clearAllMocks(); });
  it("iOS opens PHPicker without asking for the photo library", async () => {
    os.OS = "ios";
    const files = await pickPhotos();
    expect(picker.requestMediaLibraryPermissionsAsync).not.toHaveBeenCalled();
    expect(files).toHaveLength(1);
  });
  it("Android still asks, and a refusal (or a denied camera) offers Settings", async () => {
    os.OS = "android";
    await expect(pickPhotos()).rejects.toBeInstanceOf(AccessOffError);
    await expect(takePhoto()).rejects.toBeInstanceOf(AccessOffError);
  });
});
