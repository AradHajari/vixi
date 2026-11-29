import { useEffect, useState } from "react";
import { Alert, Linking, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenHeader } from "@/components/ScreenHeader";
import { useScrolled, Button, Card, Field, IconButton, PageTitle, Row, SectionTitle, Segmented, Stagger, Toggle } from "@/components/ui";
import {
  addReminder, currentPlace, loadPlaces, locationPermission, planNudges, removeReminder, reopenReminder, requestCalendar, requestLocation,
  requestNotifications, savePrefs, usePlaces, checkPlaceReminders,
} from "@/lib/places/service";
import { BACKGROUND_NOTE, BUFFER_CHOICES, LOCATION_RATIONALE, NUDGE_NOTE, RADIUS_CHOICES } from "@/lib/places/logic";
import { colors, space, type } from "@/theme";


export default function PlacesScreen() {
  const insets = useSafeAreaInsets();
  const { scrolled, scrollProps } = useScrolled();
  const prefs = usePlaces((s) => s.prefs);
  const reminders = usePlaces((s) => s.reminders);
  const nudgeCount = usePlaces((s) => s.nudgeCount);
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [radius, setRadius] = useState<string>("250");
  const [repeat, setRepeat] = useState(false);
  const [spot, setSpot] = useState<{ lat: number; lng: number } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { void loadPlaces(); }, []);

  const denied = () => Alert.alert("Location is off for Vixi AI", "Turn on location (While Using the App) in Settings to use this.", [
    { text: "Not now", style: "cancel" }, { text: "Open Settings", onPress: () => void Linking.openSettings() }]);

  const togglePlaces = async (on: boolean) => {
    if (on) {
      if (!(await requestLocation())) { if ((await locationPermission()) === "denied") denied(); return; }
    }
    await savePrefs({ placeReminders: on });
    if (on) void checkPlaceReminders();
  };
  const toggleNudges = async (on: boolean) => {
    if (on) {
      if (!(await requestLocation())) { if ((await locationPermission()) === "denied") denied(); return; }
      if (!(await requestCalendar())) { Alert.alert("Calendar is off for Vixi AI", "Allow calendar access in Settings so Vixi AI can see your next event.", [{ text: "Not now", style: "cancel" }, { text: "Open Settings", onPress: () => void Linking.openSettings() }]); return; }
      if (!(await requestNotifications())) { Alert.alert("Notifications are off for Vixi AI", "Allow notifications in Settings so Vixi AI can tell you when to leave.", [{ text: "Not now", style: "cancel" }, { text: "Open Settings", onPress: () => void Linking.openSettings() }]); return; }
    }
    await savePrefs({ leaveNudges: on });
    if (on) void planNudges();
  };

  const pickCurrentLocation = async () => {
    setBusy(true);
    try {
      if (!(await requestLocation())) { denied(); return; }
      const p = await currentPlace();
      if (!p) { Alert.alert("Couldn't find you", "Try again in a moment, with a clearer view of the sky or Wi-Fi on."); return; }
      setSpot({ lat: p.lat, lng: p.lng });
      if (!name.trim() && p.name) setName(p.name);
    } finally { setBusy(false); }
  };
  const save = async () => {
    if (!spot || !text.trim()) return;
    await addReminder({ text: text.trim(), placeName: name.trim() || "this place", lat: spot.lat, lng: spot.lng, radiusM: Number(radius), repeat });
    setText(""); setName(""); setSpot(null); setRepeat(false);
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader largeTitle title={"Places and timing"} scrolled={scrolled} />
      <ScrollView {...scrollProps} contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: insets.bottom + space(10) }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        <PageTitle title="Places and timing" />
        <Text style={[type.body, { color: colors.textDim }]} testID="places-rationale">{LOCATION_RATIONALE}</Text>

        <SectionTitle>Place reminders</SectionTitle>
        <Card>
          <Row icon="location-outline" title="Remind me at places" subtitle="When you open Vixi AI near a saved place, it shows your reminder."
            right={<Toggle testID="places-toggle" label="Remind me at places" value={prefs.placeReminders} onValueChange={(on) => void togglePlaces(on)} />} />
        </Card>
        <Text style={[type.small, note]} testID="places-background-note">{BACKGROUND_NOTE}</Text>

        {prefs.placeReminders ? (
          <>
            <SectionTitle>Add a reminder</SectionTitle>
            <Card>
              <Field label="Remind me to" placeholder="Buy milk" value={text} onChangeText={setText} testID="places-text" />
              <Field label="At" placeholder="Costco" value={name} onChangeText={setName} testID="places-name" />
              <Button title={spot ? "Location set: tap to refresh" : "Use my current location"} kind="secondary" size="md" icon="navigate-outline" busy={busy} onPress={() => void pickCurrentLocation()} testID="places-use-here" />
              <Text style={[type.small, { marginTop: space(4), marginBottom: space(2) }]}>How close counts as there</Text>
              <Segmented testID="places-radius" value={radius} options={RADIUS_CHOICES.map((r) => ({ value: String(r), label: `${r} m` }))} onChange={setRadius} />
              <View style={{ marginTop: space(2) }}>
                <Row icon="repeat-outline" title="Remind every visit" subtitle="Otherwise once, then it is done"
                  right={<Toggle label="Remind every visit" value={repeat} onValueChange={setRepeat} />} />
              </View>
              <View style={{ flexDirection: "row", justifyContent: "flex-end", marginTop: space(3) }}>
                <Button title="Save reminder" size="md" disabled={!spot || !text.trim()} onPress={() => void save()} testID="places-save" />
              </View>
            </Card>
            <Text style={[type.small, note]}>Stand at the place when you save it. The spot stays on this phone.</Text>
            {reminders.length ? (
              <Card style={{ marginTop: space(3) }} testID="places-list">
                {reminders.map((r) => (
                  <Row key={r.id} icon={r.doneAt ? "checkmark" : "location-outline"} title={r.text}
                    subtitle={`${r.placeName} · within ${r.radiusM} m · ${r.doneAt ? "done" : r.repeat ? "every visit" : "once"}`}
                    right={<View style={{ flexDirection: "row", gap: space(1) }}>
                      {r.doneAt ? <IconButton icon="refresh" size={32} label="Remind again" onPress={() => void reopenReminder(r.id)} /> : null}
                      <IconButton icon="trash-outline" size={32} color={colors.dangerText} label="Delete reminder" onPress={() => void removeReminder(r.id)} testID={`places-del-${r.id}`} />
                    </View>} />
                ))}
              </Card>
            ) : null}
          </>
        ) : null}

        <SectionTitle>Time to leave</SectionTitle>
        <Card>
          <Row icon="car-outline" title="Leave-time alerts" subtitle="For calendar events with an address, Vixi AI notifies you when it is time to go."
            right={<Toggle testID="nudges-toggle" label="Leave-time alerts" value={prefs.leaveNudges} onValueChange={(on) => void toggleNudges(on)} />} />
        </Card>
        <Text style={[type.small, note]} testID="nudges-note">{NUDGE_NOTE}</Text>
        {prefs.leaveNudges ? (
          <Stagger>
            <Card style={{ marginTop: space(3) }}>
              <Text style={[type.small, { marginBottom: space(2) }]}>Extra minutes to spare</Text>
              <Segmented testID="nudges-buffer" value={String(prefs.bufferMin)} options={BUFFER_CHOICES.map((b) => ({ value: String(b), label: `${b} min` }))}
                onChange={(v) => void savePrefs({ bufferMin: Number(v) }).then(() => planNudges())} />
              <Text style={[type.small, { marginTop: space(3) }]}>{nudgeCount ? `${nudgeCount} alert${nudgeCount === 1 ? "" : "s"} planned for the next 24 hours.` : "No upcoming events with an address in the next 24 hours."}</Text>
            </Card>
          </Stagger>
        ) : null}
        <Text style={[type.small, { marginTop: space(8), paddingHorizontal: 4 }]}>Both are off until you turn them on, and nothing here is sent to Vixi AI servers.</Text>
      </ScrollView>
    </View>
  );
}

const note = { marginTop: space(2), paddingHorizontal: 4 };
