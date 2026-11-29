// Universal / app link https://tavix.dev/c/<token> (and hermes://c/<token>) → the in-app capture screen.
import { Redirect, useLocalSearchParams } from "expo-router";
import { captureRoute } from "@/lib/learn/links";

export default function CaptureLink() {
  const { token } = useLocalSearchParams<{ token: string }>();
  return <Redirect href={captureRoute(token ?? "") as never} />;
}
