import Link from "@vixi/ui/components/i18n/link";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("world");
const P = "world" as const;

export default function MapsWeather() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p>Everyday questions about places: how long it takes to get somewhere, what is nearby, which listing is closest, and whether you need an umbrella. Vixi answers in a sentence or two and shows a card in the chat: a map with the route and an <strong>Open in Maps</strong> button, or a weather card with the hours and days ahead.</p>
        <p>These tools need no account and no key. They also feed other tasks, such as ranking marketplace listings by distance or planning when to leave for a meeting.</p>
      </Sec>

      <Sec page={P} id="examples">
        <ul>
          <li>&ldquo;How long is the drive from Toronto to Ottawa?&rdquo;</li>
          <li>&ldquo;Walking directions from Union Station to the CN Tower.&rdquo;</li>
          <li>&ldquo;Find a pharmacy near me.&rdquo;</li>
          <li>&ldquo;Which of these three apartments is closest to my office?&rdquo;</li>
          <li>&ldquo;Do I need a jacket tomorrow?&rdquo;</li>
          <li>&ldquo;Which day this week is best for a picnic in Montreal?&rdquo;</li>
          <li>&ldquo;When should I leave for my 3pm meeting?&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="directions">
        <p>Vixi can plan a route by car, on foot or by bike, with the distance, an estimated time and turn-by-turn steps. The map card draws the route and lists every step in your language; <strong>Open in Maps</strong> opens the same route in Google Maps.</p>
        <Table label="Travel modes" min={480} head={["Mode", "What you get"]} rows={[
          ["Driving", "Route, distance, time and steps"],
          ["Walking", "Route, distance, time and steps"],
          ["Cycling", "Route, distance, time and steps"],
          ["Transit", "A link to the schedule only"],
        ]} />
        <p>Times don&apos;t include live traffic, so Vixi says &ldquo;about&rdquo;. If it can&apos;t get a route, the card shows a dashed straight line and the straight-line distance, labelled as such.</p>
        <p>To leave on time, Vixi can read the event&apos;s place from your calendar, add a buffer to the travel time and set a reminder. See <Link href="/docs/automations">Schedules and background work</Link>.</p>
      </Sec>

      <Sec page={P} id="nearby">
        <p>Vixi can find places near you or near an address: cafes, restaurants, pharmacies, gas stations, parks, transit, hospitals, grocery stores, hardware stores and more, or any keyword. It can also sort a list of addresses by travel time from you, which <Link href="/docs/shopping">shopping</Link> uses for pickups, used listings, cars and homes.</p>
        <p>Opening hours and stock change, so check the place&apos;s own site before you go.</p>
      </Sec>

      <Sec page={P} id="weather">
        <p>Ask about any city, address, postcode or coordinates. The weather card shows the current conditions, the next 24 hours and up to 9 days. Vixi answers in one or two sentences, such as whether to bring an umbrella or which day is warmest, and the card holds the numbers.</p>
        <ul>
          <li>Units follow the place: Fahrenheit and miles in the United States and a few other countries, metric elsewhere. Ask for other units and Vixi uses them.</li>
          <li>Hours are in the place&apos;s local time.</li>
          <li>Beyond 9 days, Vixi says it is too early and can give typical weather for the season, clearly marked as typical.</li>
          <li>If the weather service doesn&apos;t answer, Vixi says so. It never makes up a forecast.</li>
        </ul>
      </Sec>

      <Sec page={P} id="location">
        <p>For &ldquo;near me&rdquo; or &ldquo;the weather here&rdquo;, Vixi uses the city or address it remembers for you. If it has none:</p>
        <ul>
          <li>For weather, it uses the city of your time zone, says so, and the card offers <strong>Use my location</strong>.</li>
          <li>For directions and nearby places, it asks for your location in one line. It never guesses a city.</li>
        </ul>
        <p><strong>Use my location</strong> asks your browser or phone for permission, rounds the position to about 100 metres, and sends it as one chat message. Nothing else is stored. Vixi can offer to remember your city, but it never saves coordinates in memory: a guard refuses any memory write that contains them. Where the page can&apos;t ask for your location, the card asks you to type your city instead.</p>
      </Sec>

      <Sec page={P} id="sources">
        <Table label="Data sources" min={560} head={["What", "Source"]} rows={[
          ["Addresses and places", "OpenStreetMap (Nominatim and Overpass)"],
          ["Routes and steps", "OpenStreetMap routing (OSRM)"],
          ["Weather", "MET Norway forecast data, CC BY 4.0"],
        ]} />
        <p>Every map card credits &ldquo;&copy; OpenStreetMap contributors&rdquo; and every weather card names its source. The map is drawn in the app without loading map tiles, so your places aren&apos;t sent to a tile server just to show the card.</p>
        <p>These services are shared and free, so Vixi limits how often it calls them. A self-hosted server can point maps at its own routing server.</p>
        <Note title="Limits">
          <p>No live traffic, and no transit routing (only a schedule link). Small or new places may be missing from OpenStreetMap.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
