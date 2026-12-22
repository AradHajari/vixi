import { expect, it } from "vite-plus/test";

import { DOWNLOAD_OS_SCRIPT } from "./platform";

it.each([
  [
    "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Mobile Safari/537.36",
    5,
    "android",
  ],
  ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Version/18.6 Safari/605.1.15", 5, "ios"],
  ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.6 Safari/605.1.15", 0, "mac"],
  ["Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0", 0, "linux"],
  ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0", 0, "windows"],
  ["SomeBot/1.0", 0, undefined],
])("%s with %i touch points gets the %s download", (userAgent, maxTouchPoints, os) => {
  const dataset: DOMStringMap = {};
  new Function("navigator", "document", DOWNLOAD_OS_SCRIPT)(
    { userAgent, maxTouchPoints },
    { documentElement: { dataset } },
  );
  expect(dataset.os).toBe(os);
});
