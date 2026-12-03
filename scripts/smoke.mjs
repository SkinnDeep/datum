import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { preview } from "vite";

const base = process.env.VITE_BASE_PATH || "/datum/";
const server = await preview({ base, preview: { host: "127.0.0.1", port: 0 } });
const address = server.httpServer.address();
let browser;

try {
  assert.ok(address && typeof address === "object");
  browser = await chromium.launch({
    executablePath: process.env.DATUM_SMOKE_CHROME || undefined,
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(25_000);
  const pageErrors = [];
  const workerUrls = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("worker", (worker) => workerUrls.push(worker.url()));
  await page.goto(`http://127.0.0.1:${address.port}${base}`);

  const upload = async (name, source) => page.locator("input[type=file]").setInputFiles({
    name, mimeType: "text/plain", buffer: Buffer.from(source),
  });
  const waitForEnd = (count) => page.getByText(`Block ${count} / ${count}`, { exact: true }).waitFor();
  await page.getByRole("button", { name: "Step Back", exact: true })
    .and(page.locator("button:enabled")).waitFor();
  await page.getByRole("button", { name: "Reset to Raw Stock" }).click();
  await page.getByRole("button", { name: "Step Forward" }).click();

  await upload("tool-comment.nc", [
    "(T7 6 mm flat end mill, stickout 22 mm)",
    "G21 G90", "T7 M6 G43 H7", "S1000 M3 M8", "G0 Z10", "G1 Z-1 F100", "M9", "M30",
  ].join("\n"));
  const prompt = page.getByRole("region", { name: "Tool comments needing attention" });
  await prompt.getByLabel("Flute length (mm)").fill("10");
  await prompt.getByLabel("Holder diameter (mm)").fill("28");
  await prompt.getByRole("button", { name: "Complete tool comment" }).click();
  await waitForEnd(2);
  await page.getByRole("tab", { name: "Tools", exact: true }).click();
  await page.getByRole("listitem").filter({ hasText: "T7 flat end mill" }).waitFor();

  await upload("bolt-hole.nc", [
    "G21 G90 G17", "T3 M6 G43 H3", "S1000 M3 M8", "G0 Z20",
    "G81 G98 R2 Z-4 F120 L0", "G70 I10 L4", "G80", "M9", "M30",
  ].join("\n"));
  await waitForEnd(17);

  await page.getByRole("button", { name: "Lathe", exact: true }).click();
  await page.getByLabel("CNC Dialect").selectOption("haas");
  await upload("axial.nc", [
    "G21 G18 G99", "T0505", "G97 S600 M3 M8", "G0 X0 Z10",
    "G83 R2 Z-7 I4 J1 K2 P2 F0.2", "G80", "M9", "M30",
  ].join("\n"));
  await waitForEnd(11);
  assert.equal(await page.getByRole("button", { name: "Incomplete", exact: true }).count(), 0);
  assert.ok(workerUrls.some((url) => new URL(url).pathname.startsWith(`${base}assets/worker-`)));
  assert.deepEqual(pageErrors, []);
  console.log("Pages smoke check passed for playback, tool comments, Haas bolt circles, and lathe peck drilling.");
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
