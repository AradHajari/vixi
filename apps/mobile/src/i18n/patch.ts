// Applies tr() to every <Text>, <TextInput> placeholder and Alert, so screens keep writing plain English and the device
// language shows. Import once, first, from the root layout. A no-op on an English device.
import { Alert } from "react-native";
import { currentLocale, isRtlLocale, tr } from "./index";
import { patchExport, trNode, trProp, type Props } from "./patchExport";

/** Translates the label props a caller set, without adding keys it didn't. */
const labels = (p: Props, out: Props): Props => {
  for (const k of ["accessibilityLabel", "aria-label"]) if (typeof p[k] === "string") out[k] = tr(p[k] as string);
  return out;
};
const textProps = (p: Props): Props => labels(p, { ...p, children: trNode(p.children) });
const inputProps = (p: Props): Props => labels(p, { ...p, placeholder: trProp(p.placeholder) });

if (currentLocale() !== "en") {
  const rn = require("react-native") as Record<string, unknown> & typeof import("react-native");
  patchExport(rn, "Text", textProps);
  patchExport(rn, "TextInput", inputProps);
  const alert = Alert.alert.bind(Alert);
  Alert.alert = (title, message, buttons, options) =>
    alert(tr(title ?? ""), message ? tr(message) : message, buttons?.map((b) => ({ ...b, text: b.text ? tr(b.text) : b.text })), options);
  // The web has no native mirroring (react-native-web's I18nManager is a stub): flip the document and report it, so rows,
  // text and back chevrons read right to left in Arabic, Persian and Hebrew like they do on the phone.
  if (rn.Platform.OS === "web" && isRtlLocale() && typeof document !== "undefined") {
    document.documentElement.dir = "rtl";
    (rn.I18nManager as { isRTL: boolean }).isRTL = true;
  }
  if (rn.Platform.OS === "web" && typeof document !== "undefined") document.documentElement.lang = currentLocale();
}
