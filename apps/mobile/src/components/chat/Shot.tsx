// A screenshot / image from a tool result. Phones can't decode `data:image/svg+xml` with <Image>, so those go
// through react-native-svg; everything else is a normal Image.
import { useMemo } from "react";
import { Image, Platform, View, type ImageStyle, type StyleProp } from "react-native";
import { SvgXml } from "react-native-svg";

function svgOf(uri: string): string | null {
  const m = /^data:image\/svg\+xml(;base64)?,(.*)$/s.exec(uri);
  if (!m) return null;
  try { return m[1] ? globalThis.atob(m[2]!) : decodeURIComponent(m[2]!); } catch { return null; }
}

export function Shot({ uri, style, resizeMode = "cover", testID }: { uri: string; style?: StyleProp<ImageStyle>; resizeMode?: "cover" | "contain"; testID?: string }) {
  const xml = useMemo(() => (Platform.OS === "web" ? null : svgOf(uri)), [uri]);
  if (xml) {
    return (
      <View style={[style as object, { overflow: "hidden" }]} testID={testID}>
        <SvgXml xml={xml} width="100%" height="100%" preserveAspectRatio={resizeMode === "cover" ? "xMidYMin slice" : "xMidYMid meet"} />
      </View>
    );
  }
  return <Image source={{ uri }} style={style} resizeMode={resizeMode} testID={testID} accessibilityIgnoresInvertColors />;
}
