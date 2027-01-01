// Run with Playwright on NODE_PATH and a local cockpit on PORT.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const base = "http://127.0.0.1:" + (process.env.PORT || 4101);
let browser;
before(async () => {
  browser = await chromium.launch();
});
after(async () => browser.close());

async function open(t, scenario) {
  const page = await browser.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(3500);
  const button = (name) => page.getByRole("button", { name, exact: true }).last();
  const action = {
    orgId: "org",
    action: scenario === "shopify" ? "shopify.refund.create" : "refund",
    ...(scenario === "shopify" && { amountCents: 5200, currency: "USD" }),
    target: "Order",
    risk: "standard",
    input: {},
    agentId: "desk",
    agentName: scenario === "overlap" ? "Returns desk" : undefined,
    status: "pending_approval",
    policyReason: "policy_requires_approval",
    payloadSha256: "a".repeat(64),
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
  };
  const rows = [
    { ...action, id: "a", summary: "First refund" },
    { ...action, id: "b", summary: "Second refund" },
  ];
  if (scenario === "customer")
    Object.assign(rows[0], {
      summary: "Refund $52.00 for a return",
      input: { customerName: "Sam Jones" },
      amountCents: 5200,
      currency: "USD",
    });
  let signedIn = scenario?.endpoint !== "social" && scenario?.endpoint !== "email";
  let savedFeedback;
  const counts = { keys: [], releases: [], stops: [], writes: 0, reads: 0, signOut: 0 };
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    const key = url.pathname.split("/").pop();
    const send = (json, status = 200) =>
      route.fulfill({
        json,
        status,
        headers: {
          "Access-Control-Allow-Origin": base,
          "Access-Control-Allow-Credentials": "true",
          "Access-Control-Allow-Headers": "content-type",
          "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
        },
      });
    if (!url.pathname.startsWith("/v1/") && !url.pathname.startsWith("/api/auth/"))
      return url.origin === base ? route.continue() : route.abort();
    if (route.request().method() === "OPTIONS") return send({});
    if (scenario?.endpoint === key) {
      scenario.hits++;
      if (scenario.status === "slow") return;
      if (scenario.status === "offline") return route.abort();
      return send({ message: scenario.message }, scenario.status);
    }
    if (key === "me" && !signedIn) return send({}, 401);
    if (key === "me")
      return send({
        user: {
          userId: "self",
          name: scenario === "long" ? "Sam".repeat(50) : "Sam",
          email: "sam@example.org",
        },
        orgs: [
          {
            id: "org",
            role: scenario === "viewer" ? "viewer" : "admin",
            name: "Team",
            slug: scenario === "same-name" ? "north" : "team",
          },
          ...(scenario === "same-name"
            ? [{ id: "other", role: "admin", name: "Team", slug: "south" }]
            : []),
        ],
      });
    if (key === "api-keys") {
      counts.keys.push(route.request().postDataJSON());
      return send({ rawKey: "example", prefix: "example" });
    }
    if (key === "global" && route.request().method() === "DELETE") {
      counts.releases.push(key);
      return send({ id: key });
    }
    if (key === "controls")
      return send({
        activeSwitches:
          scenario === "manyStops"
            ? [
                ...Array.from({ length: 11 }, (_, i) => ({
                  id: String(i),
                  scope: "action",
                  target: "item" + i,
                  reason: "Check price " + (11 - i),
                })),
                { id: "global", scope: "org", reason: "All work", target: null },
              ]
            : (scenario === "pauseRace" && counts.writes) ||
                scenario === "global" ||
                scenario === "overlap" ||
                scenario === "viewer"
              ? [
                  ...(!counts.releases.length
                    ? [{ id: "global", scope: "org", reason: "All work", target: null }]
                    : []),
                  ...(scenario === "global" || scenario === "pauseRace"
                    ? []
                    : [{ id: "single", scope: "agent", target: "desk", reason: "Review desk" }]),
                ]
              : [],
        apiKeys: [],
        policy: {
          version: 1,
          rules:
            scenario === "limits"
              ? [
                  {
                    action: "refund",
                    description: "Chipped items",
                    mode: "auto",
                    maxAmountCents: 1005,
                    dailyCapCents: 2001,
                  },
                ]
              : [],
        },
      });
    if (key === "sign-out") {
      counts.signOut++;
      if (scenario === "disconnect" && counts.signOut === 1) return route.abort();
      if (scenario === "retry" && counts.signOut === 1) return send({}, 403);
      signedIn = false;
      return send({ success: true });
    }
    if (key === "email") {
      signedIn = true;
      return send({ user: { id: "self" } });
    }
    if (key === "kill-switches") {
      counts.stops.push(route.request().postDataJSON());
      return send({ id: "stop" }, 201);
    }
    if (key === "decide") {
      counts.writes++;
      if (scenario === "shopify") return send({ action: { ...rows[0], status: "approved" } });
      if (scenario === "pauseRace") return send({ code: "kill_switch_active" }, 409);
      if (scenario === "offline") return route.abort();
      if (scenario === "forbidden") return send({}, 403);
      return send(
        { code: scenario === "changed" ? "payload_digest_mismatch" : "action_already_decided" },
        409,
      );
    }
    if (scenario === "more" && key === "receipts" && url.searchParams.has("afterSeq"))
      return send({}, 503);
    if (scenario === "violation" && key === "receipts")
      return send({
        receipts: ["action.recorded", "action.denied"].map((verb, i) => ({
          id: "event" + i,
          seq: i + 1,
          verb,
          actionId: i ? "blocked" : "report",
          actorType: "agent",
          actorId: "desk",
          createdAt: action.createdAt,
          body: i ? {} : { policyViolation: true, outcomeStatus: "succeeded" },
        })),
      });
    if (key === "receipts")
      return send({
        receipts: [
          {
            id: "r",
            seq: 2,
            verb: scenario === "activity" ? "action.succeeded" : "action.approved",
            orgId: "org",
            actorType: "human",
            actorId: "self",
            actionId: scenario === "activity" ? "done0" : "a",
            body: {},
            createdAt: action.createdAt,
          },
        ],
        verification: {
          ok: false,
          count: scenario === "more" ? 1284 : 1,
          headSeq: 2,
          errors: [{ index: 0, seq: 2, reason: "hash_mismatch" }],
        },
      });
    if (["activity", "violation"].includes(scenario) && key === "feedback") {
      if (route.request().method() === "POST") {
        savedFeedback = { actionId: "done0", ...route.request().postDataJSON() };
        return send({ feedback: savedFeedback }, 201);
      }
      return send({
        feedback: savedFeedback ? [savedFeedback, { actionId: "done0", signal: "reinforce" }] : [],
      });
    }
    if (key === "actions" && scenario === "violation" && !url.searchParams.has("status"))
      return send({
        actions: [
          {
            ...action,
            id: "report",
            summary: "Reported refund",
            status: "recorded",
            attestation: "agent_reported",
            policyViolation: true,
            policyReason: "policy_rule_denied",
            outcome: { status: "succeeded" },
          },
        ],
      });
    if (key === "actions") {
      if (
        scenario === "activity" &&
        !url.searchParams.has("status") &&
        !url.searchParams.has("policyViolation")
      )
        return send({
          actions: [
            ...rows.map((a, i) => ({
              ...a,
              status: i ? "failed" : "executing",
              attestation: "warrant_governed",
            })),
            ...Array.from({ length: 4 }, (_, i) => ({
              ...action,
              id: "done" + i,
              status: "succeeded",
              summary: "Completed refund " + i,
            })),
          ],
        });
      if (scenario === "full" && url.searchParams.get("status") === "pending_approval")
        return send({
          actions: [
            ...rows,
            ...Array.from({ length: 498 }, (_, i) => ({
              ...action,
              id: String(i),
              summary: "Request " + i,
            })),
          ],
        });
      if (scenario === "unknown" && url.searchParams.get("status") === "outcome_unknown")
        return send({
          actions: [{ ...action, id: "c", summary: "Third refund", status: "outcome_unknown" }],
        });
      if (url.searchParams.get("status") !== "pending_approval") return send({ actions: [] });
      if (counts.writes) counts.reads++;
      if (
        !counts.writes ||
        scenario === "pauseRace" ||
        scenario === "offline" ||
        scenario === "forbidden"
      )
        return send({ actions: scenario === "long" ? [] : rows });
      return send({
        actions:
          scenario === "changed"
            ? [{ ...rows[0], payloadSha256: "b".repeat(64) }, rows[1]]
            : [rows[1]],
      });
    }
    if (key === "a" && scenario === "offline") return send({ action: rows[0], receipts: [] });
    if (key === "a" && scenario === "changed")
      return send({
        action: { ...rows[0], payloadSha256: "b".repeat(64), rationale: "Updated amount" },
        receipts: [],
      });
    if (key === "a")
      return send({
        action: {
          ...rows[0],
          target: scenario === "long" ? "Order".repeat(60) : "Order",
          status: "approved",
        },
        receipts: [
          {
            id: "receipt",
            actionId: "a",
            verb: "action.approved",
            actorId: scenario === "long" ? "self" : "other",
            actorType: "human",
            seq: 1,
            body: {},
            createdAt: action.createdAt,
          },
        ],
      });
    return route.abort();
  });
  if (scenario?.endpoint || scenario === "long") return { page, button };
  await page.goto(base + "/requests");
  await button("Open " + rows[0].summary).waitFor({ timeout: 15000 });
  async function submit() {
    await button("Open First refund").click();
    await button("Approve refund").click();
    await button("Approve refund").evaluate((el) => {
      el.click();
      el.click();
    });
  }
  async function signOut() {
    await button("Account, Sam").click();
    await page.getByText("Sign out", { exact: true }).click();
  }
  return { page, button, counts, submit, signOut };
}

test("a 409 survives the move to history without naming the wrong person", async (t) => {
  const { page, submit } = await open(t, "decided");
  await submit();
  await page.getByText("What happened").waitFor();
  await page.locator("strong").filter({ hasText: "Your approval did not count." }).waitFor();
  await page.getByText(/Someone else decided first/).waitFor();
});
test("two synchronous confirmations send one decision", async (t) => {
  const { submit, counts, page } = await open(t, "changed");
  await submit();
  await page.getByText(/This request changed/).waitFor();
  assert.equal(counts.writes, 1);
});
test("a conflict follows only its request until dismissed", async (t) => {
  const { submit, button, page } = await open(t, "changed");
  await submit();
  const warning = page.getByText(/This request changed/);
  await warning.waitFor();
  await button("Close").click();
  await button("Open Second refund").click();
  await button("Close").waitFor();
  assert.equal(await warning.count(), 0);
  await button("Close").click();
  await page.getByText("Refund request changed").waitFor();
  await button("Open request").click();
  await warning.waitFor();
  await button("Dismiss").click();
  await warning.waitFor({ state: "hidden" });
});
test("a lost reply warns and rereads the queue immediately", async (t) => {
  const { submit, page, counts } = await open(t, "offline");
  await submit();
  await page
    .getByText("Your decision may have taken effect. Check the request before you try again.", {
      exact: true,
    })
    .waitFor();
  assert.ok(counts.reads > 0);
});
test("sign out works twice across client navigation", async (t) => {
  const { signOut, page, button, counts } = await open(t);
  const origin = await page.evaluate(() => performance.timeOrigin);
  await signOut();
  await page.locator("#email").fill("sam@example.org");
  await page.locator("#password").fill("example");
  await button("Sign in").click();
  await signOut();
  await page.locator("#email").waitFor();
  assert.equal(counts.signOut, 2);
  assert.equal(await page.evaluate(() => performance.timeOrigin), origin);
});
for (const scenario of ["retry", "disconnect"]) {
  test("a failed sign out leaves a retry available: " + scenario, async (t) => {
    const { signOut, page, counts } = await open(t, scenario);
    await signOut();
    await page.getByText(/Could not sign out/).waitFor();
    assert.ok(await page.getByRole("alert").locator("strong").isVisible());
    await signOut();
    await page.locator("#email").waitFor();
    assert.equal(counts.signOut, 2);
  });
}
test("decline offers the five reasons in plain words", async (t) => {
  const { button, page } = await open(t);
  await button("Open First refund").click();
  await button("Decline").click();
  for (const label of [
    "A rule is missing",
    "Wrong choice",
    "Wrong tone",
    "Out of date data",
    "Not now",
  ])
    await page.getByText(label, { exact: true }).waitFor();
});
test("pending search scopes review and can be cleared", async (t) => {
  const { page, button } = await open(t);
  const search = page.getByPlaceholder("Search requests");
  await search.fill("absent");
  await button("Clear search").click();
  await search.fill("second");
  await button("Review next").click();
  await button("Decline").click();
  assert.equal(new URL(page.url()).searchParams.get("action"), "b");
  await page.locator("textarea").fill("x".repeat(1001));
  assert.ok(await button("Decline refund").isEnabled());
  await button("Decline refund").click();
  assert.equal(await page.locator("textarea:focus").count(), 1);
  await page.getByText("1,001 characters. Use 1,000 or fewer.").waitFor();
});
test("Stay preserves a decline draft and Leave returns to the same request", async (t) => {
  const { page, button } = await open(t);
  await button("Open First refund").click();
  await button("Decline").click();
  await page.locator("textarea").fill("Check the parcel");
  await button("Cancel").click();
  await button("Stay").click();
  assert.equal(await page.locator("textarea").inputValue(), "Check the parcel");
  await button("Cancel").click();
  await button("Leave").click();
  await button("Approve refund").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("action"), "a");
});

test("pausing one agent requires its reason and sends its exact scope once", async (t) => {
  const { page, button, counts } = await open(t);
  await page.getByRole("link", { name: "Stop switches", exact: true }).click();
  await button("Pause").click();
  assert.ok(await button("Pause agent").isDisabled());
  await page.getByRole("dialog").locator("input").fill("Check inventory");
  await button("Cancel").click();
  assert.deepEqual(counts.stops, []);
  await button("Pause").click();
  await page.getByRole("dialog").locator("input").fill("Check inventory");
  await button("Pause agent").evaluate((el) => {
    el.click();
    el.click();
  });
  await page.getByText("desk paused.", { exact: true }).waitFor();
  assert.deepEqual(counts.stops, [{ scope: "agent", target: "desk", reason: "Check inventory" }]);
});

test("key owner stays visible when advanced fields close", async (t) => {
  const { page, counts, button } = await open(t);
  await page.goto(base + "/agents?new=1");
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Live", { exact: true }).click();
  await dialog.getByText("Acts as default-agent").waitFor();
  await dialog.locator("summary").click();
  const id = dialog.getByPlaceholder("default-agent");
  assert.equal(await id.inputValue(), "");
  await id.fill("returns");
  await dialog.locator("summary").click();
  await dialog.getByText("Acts as returns").waitFor();
  await dialog.getByLabel(/Key name/).fill("Warehouse");
  await button("Create live key").click();
  await button("Copy key").waitFor();
  assert.deepEqual(counts.keys, [{ agentId: "returns", name: "Warehouse", env: "live" }]);
});

test("chain failures identify the affected receipt and offer another check", async (t) => {
  const { page, button } = await open(t);
  await page.goto(base + "/ledger");
  await button("Check again").waitFor();
  assert.match(
    await page.getByRole("alert").filter({ hasText: "Check again" }).innerText(),
    /Check failed at receipt 2/,
  );
  assert.doesNotMatch(
    await page.getByRole("alert").filter({ hasText: "Check again" }).innerText(),
    /hash_mismatch/,
  );
  await page.getByText(/Receipt 2 does not match/).waitFor();
  assert.equal(await page.locator("tr").getByText("Check failed", { exact: true }).count(), 0);
});

test("decline uses the primary action through confirmation", async (t) => {
  const { page, button } = await open(t);
  await button("Open First refund").click();
  const primary = await button("Approve refund").evaluate(
    (el) => getComputedStyle(el).backgroundColor,
  );
  await button("Decline").click();
  await button("Decline refund").waitFor();
  assert.match(
    await page.locator("body").innerText(),
    /This records your reason and stops this request\./,
  );
  for (let i = 0; i < 2; i++) {
    const decline = button("Decline refund");
    assert.equal(await decline.evaluate((el) => getComputedStyle(el).backgroundColor), primary);
    if (!i) await decline.click();
  }
});

test("check result fits inside the table", async (t) => {
  const { button } = await open(t, "unknown");
  assert.ok(
    await button("Check result").evaluate(
      (el) => el.getBoundingClientRect().right <= el.closest("table").getBoundingClientRect().right,
    ),
  );
});

test("Escape outside the panel still protects a draft", async (t) => {
  const { button, page } = await open(t);
  await button("Open First refund").click();
  await button("Decline").click();
  await page.locator("textarea").fill("Keep this");
  await button("Account, Sam").focus();
  await page.keyboard.press("Escape");
  await button("Stay").waitFor();
});

test("result choices align in one row or one column", async (t) => {
  const { button } = await open(t, "unknown");
  await button("Check result").click();
  const boxes = await Promise.all(
    ["It was done", "It did not run", "It was reversed"].map((s) => button(s).boundingBox()),
  );
  assert.ok(["x", "y"].some((axis) => boxes.every((b) => b[axis] === boxes[0][axis])));
});

test("resuming the organization preserves scoped stops", async (t) => {
  const { page, counts, button } = await open(t, "overlap");
  await page.goto(base + "/stops");
  await button("Resume agents").click();
  assert.deepEqual(counts.releases, []);
  await page.getByRole("dialog").getByRole("button", { name: "Resume", exact: true }).click();
  await button("Pause all agents").waitFor();
  await page.getByRole("table", { name: "Active stops" }).getByText("Review desk").waitFor();
  assert.deepEqual(counts.releases, ["global"]);
});

test("a removable filter works beside the list search", async (t) => {
  const { page, button } = await open(t);
  await button("Filter").click();
  const menu = page.getByRole("dialog", { name: "From" });
  await menu.getByRole("button", { name: "desk" }).click();
  await menu.waitFor({ state: "hidden" });
  await page.getByPlaceholder("Search requests").fill("First");
  await button("Remove From filter").click();
  assert.equal(await button("Open Second refund").count(), 0);
  await button("Open First refund").waitFor();
});

test("Escape in search leaves the request open", async (t) => {
  const { page, button } = await open(t);
  await button("Open First refund").click();
  await button("Approve refund").waitFor();
  await page.getByPlaceholder("Search requests").press("Escape");
  await page.waitForTimeout(350);
  assert.ok(await button("Approve refund").isVisible());
});

test("Rules keep descriptions and currency-free limits visible on desktop and phone", async (t) => {
  const { page } = await open(t, "limits");
  await page.goto(base + "/rules");
  const rules = page.getByRole("table", { name: "Current rules" });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await rules.getByText(/Chipped items/).waitFor();
    await rules
      .getByText(
        /1005 in the smallest unit each · 2001 daily for the whole organization, currency not set/,
      )
      .waitFor();
  }
});

for (const [path, endpoint] of Object.entries({
  requests: "actions",
  activity: "feedback",
  ledger: "receipts",
  brief: "brief",
  rules: "controls",
  agents: "controls",
  stops: "controls",
  settings: "controls",
  "settings/export": "controls",
})) {
  for (const status of [403, 500, "slow"]) {
    test(path + " handles " + status + " reads", async (t) => {
      const scenario = { endpoint, status, hits: 0 };
      const { page, button } = await open(t, scenario);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(base + "/" + path);
      await button("Account, Sam").waitFor();
      if (status === "slow") await page.waitForTimeout(6000);
      const retryButton = button("Try again");
      await retryButton.waitFor({ timeout: 1200 });
      if (status === "slow" && ["requests", "activity", "brief", "ledger"].includes(path))
        assert.match(await page.locator("main").innerText(), /Still loading/);
      if (status === 500)
        assert.match(await page.locator("main").innerText(), /Action Ledger could not answer/);
      if (path === "requests" && status === 500)
        assert.match(await page.locator("main").innerText(), /We could not load requests/);
      assert.ok(await button("Account, Sam").isVisible());
      assert.doesNotMatch(
        await page.locator("main").innerText(),
        /(^|\s)0(\s|$)|none yet|no .* yet|no requests waiting|nothing waiting|NaN|Invalid Date/i,
      );
      assert.deepEqual(errors, []);
      const hits = scenario.hits;
      assert.ok(hits > 0);
      const retry = page.waitForRequest((req) =>
        new URL(req.url()).pathname.endsWith("/" + endpoint),
      );
      await retryButton.click();
      await retry;
    });
  }
}

test("a slow account read keeps the frame and offers a retry", async (t) => {
  const { page, button } = await open(t, { endpoint: "me", status: "slow", hits: 0 });
  await page.goto(base + "/requests");
  await page.getByRole("heading", { name: "Approvals" }).waitFor();
  await button("Try again").waitFor({ timeout: 6000 });
});

test("desktop receipt details keep the five table headings and a single action row", async (t) => {
  const { page, button } = await open(t);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(base + "/ledger?receipt=2");
  await button("Download receipt").waitFor();
  assert.equal(await page.locator('table[aria-label="Receipts"] th:visible').count(), 5);
  const tops = await page
    .locator(".aui-side-panel__footer button")
    .evaluateAll((nodes) => nodes.map((n) => n.offsetTop));
  assert.equal(new Set(tops).size, 1);
});

test("key access and pause confirmation distinguish two memberships named Team", async (t) => {
  const { page, button } = await open(t, "same-name");
  await page.goto(base + "/agents?org=org&new=1");
  await page.getByText(/Both keys grant access to north · Team/).waitFor();
  await page.goto(base + "/stops?org=org");
  await page.locator("main input").fill("Review returns");
  await button("Pause all agents").click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /north · Team\. Reason: Review returns/);
  assert.doesNotMatch(await dialog.innerText(), /south/);
});

test("pause confirmation repeats what stops and what may finish", async (t) => {
  const { page, button } = await open(t);
  await page.goto(base + "/stops");
  await page.locator("main input").fill("Review returns");
  await button("Pause all agents").click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  assert.match(
    await dialog.innerText(),
    /Agents cannot start work covered by rules\. Waiting approvals are on hold\. People can still work\. Work already started may finish\./,
  );
});

test("a missing request offers a way back inside the notice", async (t) => {
  const { page } = await open(t, { endpoint: "missing", status: 404, hits: 0 });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + "/requests?action=missing");
  const notice = page.getByRole("alert").filter({ hasText: "Could not load this request" });
  const back = notice.getByRole("button", { name: "Back to approvals" });
  await back.waitFor();
  assert.equal(
    await notice.locator("svg").evaluate((el) => getComputedStyle(el).color),
    "rgb(180, 35, 24)",
  );
  const message = await notice.getByText("Request not found.", { exact: false }).boundingBox();
  assert.ok((await back.boundingBox()).y >= message.y + message.height);
  await back.click();
  assert.equal(new URL(page.url()).searchParams.get("action"), null);
});

test("a missing receipt can be retried from its notice", async (t) => {
  const { page } = await open(t);
  await page.goto(base + "/ledger?receipt=201");
  const notice = page.getByRole("alert").filter({ hasText: "Receipt 201 was not found" });
  await notice.waitFor();
  const read = page.waitForRequest(/afterSeq=200/);
  await notice.getByRole("button", { name: "Try again" }).click();
  await read;
});

test("dismissing a lost reply still requires a successful reread", async (t) => {
  const { submit, button } = await open(t, "offline");
  await submit();
  await button("Dismiss").click();
  await button("Read again").waitFor();
  assert.equal(await button("Approve refund").count(), 0);
  await button("Read again").click();
  await button("Approve refund").waitFor();
});
test("a long reference focuses the field instead of recording a result", async (t) => {
  const { page, button } = await open(t, "unknown");
  await button("Check result").click();
  const ref = page.getByLabel(/Reference, optional/);
  await ref.fill("x".repeat(257));
  assert.ok(await button("It was done").isEnabled());
  await button("It was done").click();
  assert.ok(await ref.evaluate((el) => document.activeElement === el));
});
test("a viewer can inspect scoped stops without release buttons", async (t) => {
  const { page, button } = await open(t, "viewer");
  await page.goto(base + "/stops");
  await page.getByText("Active stops", { exact: true }).waitFor();
  await page.getByText("Review desk", { exact: true }).first().waitFor();
  await page
    .getByRole("table", { name: "Active stops" })
    .getByText("All agents", { exact: true })
    .waitFor();
  assert.equal(await button("Resume").count(), 0);
});

test("a changed approval requires a reread and keeps the refusal", async (t) => {
  const { submit, button, page } = await open(t, "changed");
  await submit();
  await button("Read again").waitFor();
  assert.equal(await button("Approve refund").count(), 0);
  await button("Read again").click();
  await button("Approve refund").waitFor();
  await page.getByText(/Your earlier decision did not count/).waitFor();
  await page.getByText("Updated amount", { exact: true }).waitFor();
});
test("a refused decision stays disabled after dismissing its notice", async (t) => {
  const { submit, button } = await open(t, "forbidden");
  await submit();
  await button("Dismiss").click();
  assert.ok(await button("Approve refund").isDisabled());
  assert.ok(await button("Decline").isDisabled());
});

test("an exact reread failure cannot unlock an uncertain decision", async (t) => {
  const { submit, button, page } = await open(t, "offline");
  await submit();
  await page.route("**/actions/a", (r) => r.abort());
  await button("Read again").click();
  await page.getByText("Could not load this request").waitFor();
  assert.equal(await button("Approve refund").count(), 0);
});
test("search groups requests without displaying record identifiers or rule codes", async (t) => {
  const { page } = await open(t, "limits");
  await page.keyboard.press("Meta+k");
  await page.getByText("Do", { exact: true }).waitFor();
  await page.getByText("Recent", { exact: true }).waitFor();
  await page.keyboard.type("refund");
  await page.getByText("Actions", { exact: true }).first().waitFor();
  await page.getByText("Allow within limits", { exact: true }).waitFor();
  assert.equal(await page.getByText("auto", { exact: true }).count(), 0);
});

test("a single organization stop can be reviewed and resumed in Active stops", async (t) => {
  const { page, counts } = await open(t, "global");
  await page.goto(base + "/stops");
  const table = page.getByRole("table", { name: "Active stops" });
  await table.getByText("All agents", { exact: true }).waitFor();
  await table.getByRole("button", { name: "Resume" }).click();
  await page.getByRole("dialog").waitFor();
  assert.deepEqual(counts.releases, []);
});
test("a capped queue previews four requests and can expand", async (t) => {
  const { page, button } = await open(t, "full");
  await page.getByText("500+ waiting for approval").waitFor();
  assert.equal(await page.getByRole("table", { name: "Requests" }).locator("tbody tr").count(), 4);
  assert.equal(await button("Open Request 497").count(), 0);
  await button("Show more").click();
  await button("Open Request 497").waitFor();
});
test("activity groups share headings and review keeps the attestation", async (t) => {
  const { page, button } = await open(t, "activity");
  await page.goto(base + "/activity");
  await button("Open First refund").waitFor();
  assert.equal(await page.locator("thead:visible").count(), 1);
  assert.equal(await page.getByText("Working", { exact: true }).count(), 1);
  assert.equal(await page.getByText("Done", { exact: true }).count(), 3);
  await button("Show 1 more").click();
  await button("Open Completed refund 3").waitFor();
  await button("Open First refund").click();
  await page.getByText("How · Asked first").waitFor();
  await page.getByRole("link", { name: "View receipt 1", exact: true }).waitFor();
});
test("a failed receipt page keeps its count and retry", async (t) => {
  const { page, button } = await open(t, "more");
  await page.goto(base + "/ledger");
  await button("Show more").click();
  await page.getByText(/Could not load more receipts/).waitFor();
  await page.getByText(/1 of 1,284 loaded/).waitFor();
  assert.ok(await button("Show more").isVisible());
  assert.ok(await page.getByText(/The first receipt is still shown/).isVisible());
  const notice = await page.getByText(/Could not load more receipts/).boundingBox();
  const table = await page.getByRole("table", { name: "Receipts" }).boundingBox();
  assert.ok(notice.y < table.y);
  await button("Try again").waitFor();
});
test("Google redirect disables email submission", async (t) => {
  const { page, button } = await open(t, { endpoint: "social", status: "slow", hits: 0 });
  await page.goto(base + "/sign-in");
  await button("Sign in").waitFor();
  if (!(await button("Continue with Google").count())) return t.skip("Google sign-in disabled");
  await button("Continue with Google").click();
  await button("Redirecting to Google...").waitFor();
  assert.ok(await button("Sign in").isDisabled());
});
test("phone request and receipt keep the menu available above Back", async (t) => {
  const { page, button } = await open(t);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ["/requests?action=a", "/ledger?receipt=2"]) {
    await page.goto(base + path);
    await button("Back").waitFor();
    const menu = button("Open menu");
    assert.ok((await menu.boundingBox()).y < (await button("Back").boundingBox()).y);
    await menu.click();
    await page.keyboard.press("Escape");
    await button("Back").click();
  }
});

test("the loaded account marks the current page and remembers Auto", async (t) => {
  const { page, button } = await open(t);
  await page.locator('a[aria-current="page"][href*="/requests"]').first().waitFor();
  await page.emulateMedia({ colorScheme: "light" });
  await button("Account, Sam").click();
  await page.getByText("sam@example.org").waitFor();
  const theme = (name) => page.getByRole("menuitemradio", { name });
  await theme("Dark").click();
  await page.reload();
  await button("Account, Sam").click();
  assert.equal(await theme("Dark").getAttribute("aria-checked"), "true");
  await theme("Auto").click();
  await page.reload();
  await button("Account, Sam").click();
  assert.equal(await theme("Auto").getAttribute("aria-checked"), "true");
  for (const colorScheme of ["light", "dark", "light"]) {
    await page.emulateMedia({ colorScheme });
    await page.locator('html[data-ds-mode="' + colorScheme + '"]').waitFor();
  }
});
test("a long decline note sends nothing", async (t) => {
  const { page, button, counts } = await open(t);
  await button("Open First refund").click();
  await button("Decline").click();
  const note = page.getByLabel(/What should it do next time/);
  await note.fill("x".repeat(1001));
  assert.ok(
    await note.evaluate(
      (el) => getComputedStyle(el).outlineColor === getComputedStyle(el).borderColor,
    ),
  );
  await button("Decline refund").click();
  await page.getByRole("alert").filter({ hasText: "1,001 characters" }).waitFor();
  assert.ok(await note.evaluate((el) => document.activeElement === el));
  assert.equal(await page.getByRole("dialog", { name: "Decline refund" }).count(), 0);
  assert.equal(counts.writes, 0);
});
test("an active pause cannot be dismissed in the request", async (t) => {
  const { page, button } = await open(t, "global");
  await button("Open First refund").click();
  await page.getByText(/Approval paused/).waitFor();
  const notice = page.getByRole("alert").filter({ hasText: "Approval paused" });
  assert.equal(
    await notice.locator("svg").evaluate((el) => getComputedStyle(el).color),
    await notice
      .locator("span")
      .first()
      .evaluate((el) => getComputedStyle(el).color),
  );
  assert.equal(
    await notice
      .locator("strong")
      .first()
      .evaluate((el) => getComputedStyle(el).color),
    await page.locator("body").evaluate((el) => getComputedStyle(el).color),
  );
  assert.ok(await button("Approve refund").isDisabled());
  assert.equal(await button("Dismiss").count(), 0);
});
test("an agent release names the agent and puts its ID under For developers", async (t) => {
  const { page } = await open(t, "overlap");
  await page.goto(base + "/stops");
  await page
    .getByRole("row")
    .filter({ hasText: "Review desk" })
    .getByRole("button", { name: "Resume" })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByText(/Returns desk/)
    .first()
    .waitFor();
  await dialog.getByText("For developers").click();
  await dialog.getByText("desk", { exact: true }).waitFor();
});
for (const operation of ["pause", "release"]) {
  test("a lost " + operation + " reply warns in normal ink", async (t) => {
    const { page, button } = await open(t, operation === "release" ? "global" : undefined);
    await page.goto(base + "/stops");
    if (operation === "pause") await page.locator("main input").fill("Review");
    await button(operation === "pause" ? "Pause all agents" : "Resume agents").click();
    await page.route("**/kill-switches" + (operation === "release" ? "/global" : ""), (r) =>
      r.abort(),
    );
    const dialog = page.getByRole("dialog");
    await dialog
      .getByRole("button", {
        name: operation === "pause" ? "Pause all agents" : "Resume",
        exact: true,
      })
      .click();
    const alert = dialog.getByRole("alert");
    assert.match(
      await alert.innerText(),
      new RegExp("The " + operation + " may have taken effect"),
    );
    assert.equal(
      await alert.evaluate((el) => getComputedStyle(el).color),
      await page.locator("body").evaluate((el) => getComputedStyle(el).color),
    );
  });
}
for (const [endpoint, status, message, expected] of [
  ["me", 500, "Account unavailable", "Account unavailable"],
  ["receipts", 500, undefined, "Action Ledger could not answer"],
  ["receipts", "offline", undefined, "Check your connection"],
]) {
  test(endpoint + " explains " + status + " errors", async (t) => {
    const { page } = await open(t, { endpoint, status, message, hits: 0 });
    await page.goto(base + "/ledger");
    const alert = page.getByRole("alert").filter({ hasText: "Try again" });
    assert.ok((await alert.first().innerText()).includes(expected));
  });
}

test("a missing stop keeps the release question and explains how to refresh", async (t) => {
  const { page, button } = await open(t, "global");
  await page.goto(base + "/stops");
  await button("Resume agents").click();
  await page.route("**/kill-switches/global", (route) =>
    route.fulfill({
      status: 404,
      json: { code: "kill_switch_not_found", message: "Active kill switch not found." },
    }),
  );
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Resume", exact: true }).click();
  assert.equal(
    await dialog.getByRole("alert").innerText(),
    "This stop could not be found. Refresh the active stops.",
  );
});

test("a pause during approval keeps its reason after the refusal is dismissed", async (t) => {
  const { page, submit, button } = await open(t, "pauseRace");
  await submit();
  const refusal = page.getByRole("alert").filter({ hasText: "Your approval did not count." });
  await refusal.filter({ hasText: "All work" }).waitFor();
  await refusal.getByRole("button", { name: "Dismiss" }).click();
  await page.getByText("Approval paused. All work").waitFor();
  assert.ok(await button("Approve refund").isDisabled());
});

for (const status of ["offline", 502, 504])
  test("lost key reply warns before another attempt " + status, async (t) => {
    const { page, button } = await open(t, { endpoint: "api-keys", status, hits: 0 });
    await page.goto(base + "/agents?new=1");
    await page.getByLabel(/Key name/).fill("Warehouse");
    await button("Create development key").click();
    await page
      .getByText("The key may have been created. Check the key list before trying again.")
      .waitFor();
  });
test("activity receipt lookup retries without substituting Review", async (t) => {
  const { page, button } = await open(t, "activity");
  await page.route("**/receipts?*", (r) => r.abort(), { times: 1 });
  await page.goto(base + "/activity");
  const row = page.getByRole("row").filter({ hasText: "Completed refund 0" });
  await page.getByText("Could not load activity receipts").waitFor();
  assert.equal(await row.getByText("Review").count(), 0);
  assert.equal(await lineCount(row.getByText("Unavailable")), 1);
  await button("Try again").click();
  await row.getByRole("link", { name: "Receipt" }).waitFor();
});
test("phone facts and history keep labels and times on one line", async (t) => {
  const { page } = await open(t, "long");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + "/requests?action=a");
  await page.getByText("What happened").waitFor();
  const lines = await page
    .locator("dl dt, a time")
    .evaluateAll((nodes) =>
      nodes.map((n) => [n.innerText, n.offsetHeight / parseFloat(getComputedStyle(n).lineHeight)]),
    );
  assert.ok(lines.length > 1 && lines.every(([, height]) => height < 1.1), JSON.stringify(lines));
});
test("phone receipt failure highlights the entire row", async (t) => {
  const { page } = await open(t);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + "/ledger");
  const row = page.getByRole("row").filter({ hasText: "Receipt verification failed" });
  await row.waitFor();
  assert.notEqual(
    await row.evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgba(0, 0, 0, 0)",
  );
});

test("phone key creation keeps navigation, draft protection and the create action", async (t) => {
  const { page, button, counts } = await open(t);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + "/agents");
  await button("Create key").click();
  await page.getByLabel(/Key name/).waitFor();
  assert.equal(await page.getByRole("dialog").count(), 0);
  await button("Back").waitFor();
  assert.ok(await button("Create development key").isDisabled());
  await page.getByLabel(/Key name/).fill("Warehouse");
  await page.locator("summary:visible").click();
  await page.getByPlaceholder("default-agent").fill("returns");
  await button("Back").click();
  await button("Stay").click();
  assert.equal(await page.getByLabel(/Key name/).inputValue(), "Warehouse");
  await button("Create development key").click();
  await button("Copy key").waitFor();
  assert.deepEqual(counts.keys, [{ agentId: "returns", name: "Warehouse", env: "dev" }]);
});

test("empty receipt verification shows the checked count without paging", async (t) => {
  const { page } = await open(t);
  await page.route("**/receipts?*", (r) =>
    r.fulfill({ json: { receipts: [], verification: { ok: true, count: 0, errors: [] } } }),
  );
  await page.goto(base + "/ledger");
  await page.getByText("No receipts yet").waitFor();
  await page.getByText(/0 receipts checked/).waitFor();
  assert.equal(await page.getByText(/0 of 0 loaded/).count(), 0);
});

test("activity loading keeps the column labels while feedback is pending", async (t) => {
  const { page } = await open(t, "activity");
  let resume;
  const hold = new Promise((resolve) => {
    resume = resolve;
  });
  await page.route("**/feedback?*", async (r) => {
    await hold;
    await r.fallback();
  });
  try {
    await page.goto(base + "/activity");
    await page.getByPlaceholder("Search activity").waitFor();
    assert.deepEqual((await page.locator("thead th").allTextContents()).slice(0, 5), [
      "Agent",
      "Work",
      "Store",
      "State",
      "Created",
    ]);
  } finally {
    resume();
  }
});

test("phone feedback keeps the app menu above Back", async (t) => {
  const { page, button } = await open(t, "activity");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + "/activity");
  await button("Open Completed refund 0").click();
  await button("Back").waitFor();
  assert.equal(await page.getByRole("dialog").count(), 0);
  await button("Cancel").click();
  await button("Open Completed refund 0").waitFor();
});

test("saved feedback precedes its receipt and leaves other rows alone", async (t) => {
  const { page, button } = await open(t, "activity");
  await page.goto(base + "/activity");
  await button("Open Completed refund 0").click();
  await button("Needs change").click();
  await button("Wrong tone").click();
  await page.locator("textarea").fill("Private detail");
  await button("Save").click();
  await page.getByText("Saved · Needs change", { exact: true }).waitFor();
  const row = page.getByRole("row").filter({ hasText: "Completed refund 0" });
  await row.getByText("Needs change · Wrong tone", { exact: true }).waitFor();
  await row.getByRole("link", { name: "Receipt" }).waitFor();
  assert.match(await row.innerText(), /Needs change · Wrong tone\s*Receipt/);
  assert.doesNotMatch(await page.locator("table").innerText(), /Private detail|Good call/);
  assert.equal(await page.locator("table").getByText("Needs change · Wrong tone").count(), 1);
});

test("phone authorization filters are visible and filter directly", async (t) => {
  const { page, button } = await open(t, "activity");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + "/activity");
  await button("Open Completed refund 0").waitFor();
  for (const name of ["Seen only", "Allowed on its own", "Asked first"]) {
    assert.ok(await button(name).isVisible(), name);
  }
  const read = page.waitForRequest(/attestation=warrant_governed/);
  await button("Asked first").click();
  await read;
  assert.equal(await button("Asked first").getAttribute("aria-pressed"), "true");
});

test("Shopify refund names the amount in review, confirmation and success", async (t) => {
  const { page, button } = await open(t, "shopify");
  await button("Open First refund").click();
  await page.getByText("Refund $52.00", { exact: true }).waitFor();
  await button("Decline").click();
  await page.getByText(/\$52.00 on Order is not sent/).waitFor();
  await button("Cancel").click();
  await button("Approve refund").click();
  await page.getByText("Refund $52.00 on Order?", { exact: true }).waitFor();
  await button("Approve refund").click();
  await page.getByText("Refund approved · Order, $52.00").first().waitFor();
});

for (const [path, scenario, name] of [
  ["requests", "unknown", "Check result"],
  ["activity", "activity", "Open Completed refund 2"],
  ["ledger", "more", "Open Receipt 4"],
  ["agents", "keys", "Create key"],
])
  test("phone Back restores focus and scroll on " + path, async (t) => {
    const { page, button } = await open(t, scenario);
    await page.setViewportSize({ width: 390, height: 560 });
    if (path === "ledger")
      await page.route("**/receipts?*", (r) =>
        r.fulfill({
          json: {
            receipts: Array.from({ length: 12 }, (_, i) => ({
              id: String(i),
              seq: i + 1,
              actorType: "human",
              actorId: "self",
              verb: "action.approved",
              body: {},
              createdAt: new Date().toISOString(),
            })),
            verification: { ok: true, count: 12, errors: [] },
          },
        }),
      );
    await page.goto(base + "/" + path);
    const trigger = button(name);
    await trigger.waitFor();
    await page.evaluate(() => document.fonts.ready);
    await trigger.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const y = await page.evaluate(() => scrollY);
    if (path === "ledger") assert.ok(y > 300);
    // Some browsers activate buttons without focusing them.
    if (path === "ledger") await trigger.evaluate((el) => el.click());
    else await trigger.press("Enter");
    await button("Back").click();
    await trigger.waitFor();
    await page.waitForFunction(
      (el) => document.activeElement === el,
      await trigger.elementHandle(),
      { timeout: 1200 },
    );
    assert.equal(await page.evaluate(() => scrollY), y);
  });

test("closing the key dialog focuses Create key", async (t) => {
  const { page, button } = await open(t);
  await page.goto(base + "/agents");
  await button("Create key").click();
  await page.getByLabel(/Key name/).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.waitForFunction(
    (el) => document.activeElement === el,
    await button("Create key").elementHandle(),
    { timeout: 1200 },
  );
});

test("choosing an Activity filter closes More", async (t) => {
  const { page, button } = await open(t, "activity");
  await page.goto(base + "/activity");
  await button("More").click();
  const menu = page.getByRole("dialog", { name: "How" });
  await menu.getByRole("button", { name: "Asked first" }).click();
  await menu.waitFor({ state: "hidden", timeout: 1200 });
  await button("Asked first").waitFor();
});

for (const width of [390, 1440])
  test("receipts reserve the check line at " + width, async (t) => {
    const { page } = await open(t);
    await page.setViewportSize({ width, height: 844 });
    const { promise, resolve } = Promise.withResolvers();
    await page.route("**/receipts?*", async (r) => {
      await promise;
      await r.fulfill({ json: { receipts: [], verification: { ok: true, count: 0, errors: [] } } });
    });
    await page.goto(base + "/ledger");
    const search = page.getByPlaceholder("Search receipts");
    await search.waitFor();
    await page.evaluate(() => document.fonts.ready);
    const loadingBox = await search.boundingBox();
    resolve();
    await page.getByText("0 receipts checked").waitFor();
    assert.equal((await search.boundingBox()).y, loadingBox.y);
  });

test("Brief reports a shared read failure once and retries both reads", async (t) => {
  const { page, button } = await open(t);
  await page.route("**/v1/orgs/org/**", (r) => {
    return r.abort();
  });
  await page.goto(base + "/brief");
  await page.getByText("Could not load the Brief").waitFor();
  assert.equal(await page.getByRole("alert").filter({ hasText: "Try again" }).count(), 1);
  await Promise.all([
    page.waitForRequest("**/controls"),
    page.waitForRequest("**/brief"),
    button("Try again").click(),
  ]);
});

test("unknown results describe a missing start time", async (t) => {
  const { page } = await open(t);
  await page.route("**/actions?status=outcome_unknown*", (r) =>
    r.fulfill({
      json: {
        actions: [
          {
            id: "unknown",
            status: "outcome_unknown",
            createdAt: "",
            action: "refund",
            target: "Order",
            agentId: "desk",
            amountCents: null,
            input: {},
          },
        ],
      },
    }),
  );
  await page.goto(base + "/requests");
  await page
    .getByText(/No result reported/)
    .first()
    .waitFor();
  assert.match(
    await page.locator("main").innerText(),
    /No result reported\. Start time not known\./,
  );
});

test("approvals announce a pending count during a slow read", async (t) => {
  const { page } = await open(t, { endpoint: "actions", status: "slow", hits: 0 });
  await page.goto(base + "/requests");
  await page.getByRole("link", { name: "Approvals, count loading" }).waitFor();
});

test("phone Back ignores a stale button after opening from a link", async (t) => {
  const { page, button } = await open(t);
  await page.setViewportSize({ width: 390, height: 680 });
  await button("Filter").click();
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    location.hash = "details-a";
  });
  await button("Back").click();
  await button("Filter").waitFor();
  assert.equal(await button("Filter").evaluate((el) => document.activeElement === el), false);
  await button("Open Second refund").click();
  await button("Back").click();
  await button("Open Second refund").waitFor();
  assert.ok(await button("Open Second refund").evaluate((el) => document.activeElement === el));
});

test("many stops keep the newest and organization reasons above a link to all stops", async (t) => {
  const { page } = await open(t, "manyStops");
  const notices = page.getByRole("alert").filter({ hasText: "paused" });
  assert.equal(await notices.count(), 2);
  assert.match(await notices.first().innerText(), /Check price 11/);
  assert.match(await notices.last().innerText(), /All work/);
  await page.getByRole("link", { name: "10 more stops" }).click();
  const table = page.getByRole("table", { name: "Active stops" });
  await table.waitFor();
  assert.equal(await table.getByRole("button", { name: "Resume" }).count(), 12);
});

test("a connection error leaves the password valid", async (t) => {
  const { page, button } = await open(t, { endpoint: "email", status: "offline", hits: 0 });
  await page.goto(base + "/sign-in");
  await page.locator("#email").fill("sam@example.org");
  await page.locator("#password").fill("example");
  await button("Sign in").click();
  await page.getByText(/Check your connection/).waitFor();
  assert.notEqual(await page.locator("#password").getAttribute("aria-invalid"), "true");
});
for (const [endpoint, path, message] of [
  ["actions", "requests", "We could not load requests. Try again to review them."],
  ["controls", "stops", "Stop switches are unavailable. Try again to see current stops."],
])
  test("offline guidance for " + path, async (t) => {
    const { page } = await open(t, { endpoint, status: "offline", hits: 0 });
    await page.goto(base + "/" + path);
    await page.getByText(message, { exact: true }).waitFor();
  });

test("a signed-in person without memberships sees navigation without tenant reads", async (t) => {
  const { page } = await open(t);
  const reads = [];
  page.on("request", (request) => {
    if (request.url().includes("/v1/orgs/")) reads.push(request.url());
  });
  await page.route("**/me", (route) =>
    route.fulfill({
      json: { user: { userId: "self", name: "Sam" }, orgs: [] },
      headers: { "Access-Control-Allow-Origin": base, "Access-Control-Allow-Credentials": "true" },
    }),
  );
  await page.goto(base + "/requests");
  await page.getByText("You do not have access to Action Ledger").waitFor();
  assert.ok(await page.getByRole("link", { name: "Activity" }).isVisible());
  assert.deepEqual(reads, []);
});

for (const width of [1440, 390])
  test("reported violations stay amber in lists and review at " + width, async (t) => {
    const { page, button } = await open(t, "violation");
    await page.setViewportSize({ width, height: 900 });
    async function warning(scope) {
      const badge = scope.getByText("Reported against a rule", { exact: true }).last();
      await badge.waitFor();
      assert.equal(await badge.getAttribute("data-tone"), "warn");
      assert.equal(
        await badge.evaluate((el) => getComputedStyle(el, "::before").backgroundColor),
        "rgb(217, 119, 6)",
      );
      await scope.getByText("Agent says it succeeded", { exact: true }).last().waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    }
    await warning(page);
    await page.goto(base + "/activity");
    await warning(page);
    await page.getByText("Alerts", { exact: true }).filter({ visible: true }).first().click();
    await page.getByRole("heading", { name: /Alerts.*1/ }).waitFor();
    await warning(page);
    await button("Open Reported refund").click();
    await warning(page.locator(".feedback-form"));
  });

async function lineCount(locator) {
  return locator.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getClientRects().length;
  });
}

for (const width of [1440, 390])
  test("receipt states stay readable at " + width, async (t) => {
    const { page } = await open(t, "violation");
    await page.setViewportSize({ width, height: 900 });
    await page.goto(base + "/ledger");
    const table = page.getByRole("table", { name: "Receipts" });
    const lines = ["Reported against a rule", "Agent says it succeeded"];
    for (const text of lines) {
      const state = table.getByText(text, { exact: true });
      await state.waitFor();
      assert.ok(
        await state.evaluate(
          (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
        ),
      );
      if (width === 1440) assert.equal(await lineCount(state), 1);
    }
    assert.equal(
      await table.getByText("Blocked", { exact: true }).getAttribute("data-tone"),
      "bad",
    );
    await page.getByRole("button", { name: "Open Receipt 1", exact: true }).click();
    await page.getByText("View request", { exact: true }).waitFor();
    if (width === 1440)
      for (const text of lines)
        assert.equal(await lineCount(table.getByText(text, { exact: true })), 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  });

test("refund question names the customer and keeps the order and amount", async (t) => {
  const { page, button } = await open(t, "customer");
  await button("Open Refund $52.00 for a return").click();
  await button("Approve refund").click();
  const dialog = page.getByRole("dialog").last();
  await dialog.getByText("Refund $52.00 to Sam Jones?", { exact: true }).waitFor();
  const text = await dialog.innerText();
  assert.match(text, /Refund \$52\.00 for a return · Order\. Approval lets/);
  assert.match(text, /attempt this refund once/);
});

test("actor filters use receipt roles even when the actor IDs coincide", async (t) => {
  const { page, button } = await open(t, "activity");
  await page.route("**/receipts?*", (route) =>
    route.fulfill({
      json: {
        verification: { headSeq: 3 },
        receipts: ["agent", "human", "system"].map((actorType, i) => ({
          seq: i + 1,
          orgId: "org",
          actionId: ["a", "done0", "done1"][i],
          actorId: "desk",
          actorType,
          verb: "action.proposed",
          body: {},
        })),
      },
      headers: { "Access-Control-Allow-Origin": base, "Access-Control-Allow-Credentials": "true" },
    }),
  );
  await page.goto(base + "/activity");
  await button("Open First refund").waitFor();
  for (const [filter, shown, hidden] of [
    ["People", "Completed refund 0", "First refund"],
    ["Agents", "First refund", "Completed refund 0"],
  ]) {
    await page.getByText(filter, { exact: true }).filter({ visible: true }).first().click();
    await page.getByText(/among the latest 200 receipts/).waitFor();
    await page.getByText(/latest 100 actions/).waitFor();
    await button("Open " + shown).waitFor();
    assert.equal(await button("Open " + hidden).count(), 0);
    assert.equal(await button("Open Completed refund 1").count(), 0);
  }
});

test("People explains decisions outside the loaded actions", async (t) => {
  const { page, button } = await open(t, "activity");
  const actions = Array.from({ length: 100 }, (_, i) => ({
    id: "new" + i,
    orgId: "org",
    agentId: "desk",
    action: "refund",
    summary: "Recent refund " + i,
    target: "Order",
    input: {},
    createdAt: new Date().toISOString(),
    status: "recorded",
    attestation: "agent_reported",
  }));
  const receipts = Array.from({ length: 160 }, (_, i) => ({
    seq: i + 1,
    orgId: "org",
    actionId: i < 60 ? "older" + i : actions[i - 60].id,
    actorType: i < 60 ? "human" : "agent",
    verb: i < 60 ? "action.declined" : "action.recorded",
    body: {},
  }));
  await page.route("**/actions?limit=100", (route) => route.fulfill({ json: { actions } }));
  await page.route("**/receipts?*", (route) =>
    route.fulfill({ json: { receipts, verification: { headSeq: receipts.length } } }),
  );
  await page.goto(base + "/activity");
  await button("Open Recent refund 0").waitFor();
  await page.getByText("People", { exact: true }).filter({ visible: true }).first().click();
  await page.getByText("Clear search and filters", { exact: true }).first().waitFor();
  const text = await page.locator("main").innerText();
  assert.doesNotMatch(text, /No matching activity|100 actions that match/);
  assert.match(text, /human activity .*actions outside this list/i);
  assert.match(text, /latest 100 actions/);
  assert.match(text, /latest 200 receipts/);
});

test("phone approval confirmation sits above the queue and rule warning", async (t) => {
  const { page, button } = await open(t, "shopify");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/actions?*policyViolation=true*", (route) =>
    route.fulfill({
      json: {
        actions: [
          {
            id: "report",
            orgId: "org",
            agentId: "desk",
            action: "refund",
            target: "Order",
            input: {},
            createdAt: new Date().toISOString(),
            summary: "Reported refund",
            status: "recorded",
            attestation: "agent_reported",
            policyViolation: true,
            policyReason: "policy_rule_denied",
            outcome: { status: "succeeded" },
          },
        ],
      },
    }),
  );
  await page.reload();
  const warning = page.getByText("Reported against a rule", { exact: true }).last();
  await warning.waitFor();
  await button("Open First refund").click();
  await button("Approve refund").click();
  await button("Approve refund").click();
  const confirmation = page.getByText("Refund approved · Order, $52.00").first();
  await confirmation.waitFor();
  const next = button("Open Second refund");
  await next.waitFor();
  const box = await confirmation.boundingBox();
  assert.ok(box.y >= 0 && box.y + box.height <= (await next.boundingBox()).y);
  assert.ok(box.y + box.height <= (await warning.boundingBox()).y);
});
