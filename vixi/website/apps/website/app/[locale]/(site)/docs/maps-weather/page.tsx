import Link from "@vixi/ui/components/i18n/link";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("world");
const P = "world" as const;

export default function MapsWeather() {
  return (
    <DocPage page={P}>
      <Sec page={P} id="overview">
        <p>Everyday questions about places: how long it takes to get somewhere, what is nearby, which address is closest, and whether you need an umbrella. Vixi answers in a sentence or two, with Google Maps links for the places it finds. It doesn&apos;t draw map or weather cards in the chat.</p>
        <p>Maps come from the bundled maps skill, which uses free OpenStreetMap data and needs no account and no key. Vixi has no weather tool of its own: it looks the forecast up on the web.</p>
      </Sec>

      <Sec page={P} id="examples">
        <ul>
          <li>&ldquo;How long is the drive from Toronto to Ottawa?&rdquo;</li>
          <li>&ldquo;Walking directions from Union Station to the CN Tower.&rdquo;</li>
          <li>&ldquo;Find a pharmacy near Union Station.&rdquo;</li>
          <li>&ldquo;Which of these three apartments is closest to my office?&rdquo;</li>
          <li>&ldquo;Do I need a jacket in Toronto tomorrow?&rdquo;</li>
          <li>&ldquo;Which day this week is best for a picnic in Montreal?&rdquo;</li>
          <li>&ldquo;When should I leave for my 3pm meeting?&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="directions">
        <p>Vixi can plan a route by car, on foot or by bike, with the distance, an estimated time and turn-by-turn steps.</p>
        <Table label="Travel modes" min={480} head={["Mode", "What you get"]} rows={[
          ["Driving", "Distance, time and steps"],
          ["Walking", "Distance, time and steps"],
          ["Cycling", "Distance, time and steps"],
          ["Transit", "No routing. Vixi can look up schedules on the web."],
        ]} />
        <p>Times don&apos;t include live traffic, so Vixi says &ldquo;about&rdquo;. Along with the road distance, it can give the straight-line distance for comparison. Routing works best in Europe and North America.</p>
        <p>To leave on time, Vixi can read the event&apos;s place from your connected calendar, add a buffer to the travel time and schedule a reminder. See <Link href="/docs/automations">Schedules and background work</Link>.</p>
      </Sec>

      <Sec page={P} id="nearby">
        <p>Vixi can find places near an address or a location you send, in 46 categories such as cafes, restaurants, pharmacies, gas stations, parks, hospitals and supermarkets. Results include the distance, the address and a Google Maps link, and when known the opening hours, phone and website. It can also compare travel distances from several addresses.</p>
        <p>Opening hours on OpenStreetMap are added by volunteers and can be out of date, so check the place&apos;s own site before you go.</p>
      </Sec>

      <Sec page={P} id="weather">
        <p>Ask about any city or address. Vixi searches the web for a current forecast and answers in one or two sentences, such as whether to bring an umbrella or which day is warmest, with a link to its source.</p>
        <ul>
          <li>Ask for the units you want, such as Celsius or Fahrenheit.</li>
          <li>The forecast comes from the sites Vixi finds, so name a source if you prefer one.</li>
          <li>Forecasts more than about 10 days ahead aren&apos;t reliable. Vixi can describe typical weather for the season instead.</li>
          <li>Check the source link for anything important.</li>
        </ul>
      </Sec>

      <Sec page={P} id="location">
        <p>For &ldquo;near me&rdquo; or &ldquo;the weather here&rdquo;, Vixi uses the city or address it remembers for you, if you&apos;ve told it. If it has none, it asks.</p>
        <ul>
          <li>In Telegram, you can send a location pin, and Vixi uses its coordinates to find places nearby.</li>
          <li>Vixi can also look up the time zone for a place.</li>
        </ul>
        <p>There is no location button. Vixi only knows where you are if you tell it or send a location. If you ask it to remember your city, it saves it in <Link href="/docs/memory">memory</Link> like any other fact, and you can remove it at any time.</p>
      </Sec>

      <Sec page={P} id="sources">
        <Table label="Data sources" min={560} head={["What", "Source"]} rows={[
          ["Addresses and places", "OpenStreetMap (Nominatim and Overpass)"],
          ["Routes and steps", "OSRM, an open-source router on OpenStreetMap data"],
          ["Time zones", "TimeAPI.io"],
          ["Weather", "Web search: the sites your search provider finds"],
        ]} />
        <p>OpenStreetMap data is &copy; OpenStreetMap contributors. Places link to Google Maps, and nothing is drawn in the chat.</p>
        <p>These services are shared and free, so the maps skill limits how often it calls them. It runs with Vixi&apos;s terminal, so the terminal tool must be on.</p>
        <Note title="Limits">
          <p>No live traffic, and no transit routing. Small or new places may be missing from OpenStreetMap.</p>
        </Note>
      </Sec>
    </DocPage>
  );
}
