// The pickers behind the composer's "+" menu: photo library (HEIC kept as is; the instance reads it), camera, files.
// Each returns the chosen files (empty when cancelled) for useAttachments.add, or throws a plain-language reason.
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { Platform } from "react-native";
import { pickedName } from "./files";
import type { PickedFile } from "./useAttachments";

const fromAsset = (a: ImagePicker.ImagePickerAsset): PickedFile => ({
  uri: a.uri, name: pickedName(a), size: a.fileSize, mime: a.mimeType ?? (a.type === "video" ? "video/mp4" : "image/jpeg"),
  ...(Platform.OS === "web" && a.file ? { blob: a.file } : {}),
});

/** A picker the OS blocked for this app: the composer's alert offers "Open Settings". */
export class AccessOffError extends Error { readonly settings = true; }

export async function pickPhotos(): Promise<PickedFile[]> {
  // iOS 14+ uses PHPicker, which runs outside the app and needs no photo-library permission (iOS QA r2: asking for the
  // full library first was a needless prompt, and Deny dead-ended). Android keeps its media permission.
  if (Platform.OS === "android") {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) throw new AccessOffError("Photo access is off. Turn it on in Settings to attach photos.");
  }
  const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images", "videos"], allowsMultipleSelection: true, selectionLimit: 20, quality: 1, orderedSelection: true });
  return r.canceled ? [] : r.assets.map(fromAsset);
}

export async function takePhoto(): Promise<PickedFile[]> {
  const perm = await ImagePicker.requestCameraPermissionsAsync();
  if (!perm.granted) throw new AccessOffError("Camera access is off. Turn it on in Settings to take a photo.");
  const r = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.9 });
  return r.canceled ? [] : r.assets.map(fromAsset);
}

export async function pickFiles(): Promise<PickedFile[]> {
  const r = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true, type: "*/*" });
  if (r.canceled) return [];
  return r.assets.map((a) => ({ uri: a.uri, name: a.name || pickedName({ uri: a.uri, mimeType: a.mimeType }), size: a.size, mime: a.mimeType, ...(Platform.OS === "web" && a.file ? { blob: a.file } : {}) }));
}
