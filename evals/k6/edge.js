// k6 edge load smoke (W10.3): 100 concurrent client WebSockets held open with pings, plus HTTP health load.
// TOKENS: comma-separated access tokens (one per test user). EDGE: edge base URL.
import ws from "k6/ws";
import http from "k6/http";
import { check, sleep } from "k6";
import { Trend, Rate } from "k6/metrics";

const EDGE = __ENV.EDGE;
const TOKENS = __ENV.TOKENS.split(",");
const connectMs = new Trend("ws_connect_ms");
const presenceOk = new Rate("ws_presence_received");

export const options = {
  scenarios: {
    sockets: { executor: "constant-vus", vus: 100, duration: "60s", exec: "sockets" },
    http: { executor: "constant-arrival-rate", rate: 50, timeUnit: "1s", duration: "60s", preAllocatedVUs: 20, exec: "health" },
  },
  thresholds: {
    ws_presence_received: ["rate>0.99"],
    ws_connect_ms: ["p(95)<1500"],
    "http_req_duration{scenario:http}": ["p(95)<800"],
    "http_req_failed{scenario:http}": ["rate<0.01"],
  },
};

export function sockets() {
  const token = TOKENS[__VU % TOKENS.length];
  // The edge takes the token from a header, never from the URL (URLs end up in proxy and access logs).
  const url = EDGE.replace(/^http/, "ws") + "/v1/connect";
  const t0 = Date.now();
  let gotPresence = false;
  const res = ws.connect(url, { headers: { Authorization: "Bearer " + token } }, (socket) => {
    socket.on("open", () => connectMs.add(Date.now() - t0));
    socket.on("message", (m) => { if (m.includes('"presence"')) gotPresence = true; });
    socket.setInterval(() => socket.send(JSON.stringify({ ch: "ping", kind: "ping" })), 5000);
    socket.setTimeout(() => socket.close(), 20000);
  });
  check(res, { "ws 101": (r) => r && r.status === 101 });
  presenceOk.add(gotPresence);
  sleep(1);
}

export function health() {
  const r = http.get(EDGE + "/healthz");
  check(r, { "health 200": (x) => x.status === 200 });
}
