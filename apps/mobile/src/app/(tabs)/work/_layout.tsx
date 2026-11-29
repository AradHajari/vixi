// Work tab stack: home, ask, approvals, teammates, spaces, join. Deep links (tavix://work/...) land here.
import { Stack } from "expo-router";
import { colors } from "@/theme";

export const unstable_settings = { initialRouteName: "index" };

export default function WorkLayout() {
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg }, animation: "slide_from_right" }} />;
}
