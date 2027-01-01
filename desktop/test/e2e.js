// Runs the real desktop app against the real backend code and database, and plays the CEO, a manager and a cashier.
// Controls are found by the names a screen reader speaks, so an unlabelled control fails the test.
//   1. start supabase/tests/dev_server.ts   2. node test/e2e.js [folder for pictures]
const { _electron } = require("playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const HOST = process.env.EF_TEST_HOST ?? "http://127.0.0.1:8787";
const shots = process.argv[2];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ef-e2e-"));
const saves = path.join(tmp, "saved");
fs.mkdirSync(saves);
const PASSWORD = "long-password-1";
let app, page;
const problems = [];
const today = new Date().toISOString().slice(0, 10);
const yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10);

async function open() {
  app = await _electron.launch({
    args: [path.join(__dirname, ".."), ...(process.platform === "linux" ? ["--no-sandbox", "--password-store=basic", "--disable-gpu"] : []), "--use-fake-device-for-media-stream"],
    env: { ...process.env, EF_API_BASE_URL: `${HOST}/api/v1/`, EF_USER_DATA: path.join(tmp, "data"), EF_SAVE_DIR: saves, EF_TEST_STORAGE: "1",
      EF_FAKE_LOCATION: JSON.stringify({ error: "UNAVAILABLE" }) },
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") problems.push(m.text()); });
}

const btn = (name, exact = true) => page.getByRole("button", { name, exact });
const click = async (name, exact) => { const b = btn(name, exact); await b.and(page.locator(":not([aria-disabled])")).click(); };
const fill = (label, value) => page.getByLabel(label, { exact: true }).fill(value);
const heading = (name) => page.getByRole("heading", { name, exact: true, level: 1 }).waitFor();
const see = (text) => page.getByText(text).first().waitFor();
const notice = (text) => page.locator(".notice", { hasText: text }).waitFor();
const spoken = (text) => page.locator("#say", { hasText: text }).waitFor({ state: "attached" });
const menu = (name) => page.getByRole("navigation").getByRole("button", { name, exact: true }).click();
const shot = async (name) => { if (shots) { await page.waitForTimeout(250);
  // Pictures are extras for people to look at. A machine that cannot take one does not fail the test.
  await page.screenshot({ path: path.join(shots, `${name}.png`), fullPage: true }).catch(() => console.log(`(no picture ${name})`)); } };
async function step(name, fn) { process.stdout.write(`${name} ... `); await fn(); console.log("ok"); }

async function signIn(role, username, password = PASSWORD) {
  await heading("Eastward Farms");
  await page.getByRole("radio", { name: role, exact: true }).check();
  await fill("Username", username);
  await fill("Password", password);
  await click("Sign in");
}
const signOut = async () => { await click("Sign out"); await heading("Eastward Farms"); };

async function main() {
  const r = await fetch(`${HOST}/api/v1/bootstrap/`, {
    method: "POST", headers: { "x-bootstrap-token": "dev-setup", "Content-Type": "application/json" }, body: JSON.stringify({ username: "boss", password: PASSWORD, full_name: "Esi Boss" }),
  });
  assert.ok([201, 409].includes(r.status));
  await open();

  await step("sign in: wrong password is explained and spoken, heading has focus", async () => {
    await heading("Eastward Farms");
    assert.equal(await page.evaluate(() => document.activeElement.tagName), "H1");
    await shot("01-sign-in");
    await signIn("General Manager", "boss", "wrong-password");
    await notice("do not match");
    await spoken("do not match");
    await signIn("General Manager", "boss");
    await heading("CEO home");
    await page.getByRole("heading", { name: "Farm overview", exact: true }).waitFor();
    await page.getByRole("heading", { name: "Live birds", exact: true }).waitFor();
    await page.getByRole("heading", { name: "Eggs recorded today", exact: true }).waitFor();
    await shot("12-farm-overview");
    assert.equal(await page.getByRole("heading", { name: "Workplace clock-in" }).count(), 0);
  });

  await step("CEO: payments setup and email setup", async () => {
    await menu("Payments setup");
    await fill("API key (starts with pck_live_)", "pck_live_abcdefgh1234");
    await fill("Webhook secret (starts with whsec_)", "whsec_test_secret");
    await fill("MoMo number customers pay to", "0240000000");
    await click("Save");
    await notice("Saved. Now press Test connection");
    await see("saved in the app (ends in 1234)");
    await click("Test connection");
    await page.locator(".notice", { hasText: /connect|working|key/i }).waitFor();
    await click("Copy webhook address");
    await notice("Webhook address copied");
    await menu("Email setup");
    await fill("Brevo API key", "xkeysib-test-1234567");
    await fill("Sender address (verified in Brevo)", "farm@example.com");
    await fill("Your email, where reset codes arrive", "boss@example.com");
    await click("Save");
    await notice("Send a test email");
    await click("Send a test email");
    await notice("Test email sent to boss@example.com");
    // Credit controls: the owner's who-owes summary and the per-customer limit.
    await menu("Credit owed by customers");
    await click("Credit limit & overdue settings");
    await fill("Credit limit per customer (GHS, 0 for no limit)", "0");
    await fill("Overdue after (days)", "30");
    await click("Save");
    await notice("New credit sales now follow these limits");
  });

  await step("CEO: team accounts", async () => {
    for (const [role, name, username] of [["production manager", "Kwame Boateng", "kwame"], ["cashier", "Ama Mensah", "ama"]]) {
      await menu("Team and accounts");
      await click(`Add a ${role}`);
      await fill("Full name", name);
      await fill("Username for signing in", username);
      await fill("Password (10 or more characters)", PASSWORD);
      if (role === "cashier") await page.getByRole("radio", { name: "Kwame Boateng" }).check();
      await click(`Create ${role} account`);
      await notice("account created");
    }
    await click("Ama Mensah", false);
    await click("Suspend this account");
    await notice("suspended");
    await click("Make active again");
    await notice("active again");
    await fill("New password (10 or more characters)", "another-long-pass");
    await click("Change password");
    await notice("Password changed");
    // Switching roles: promote a production manager to General Manager.
    await menu("Team and accounts");
    await click("Add a production manager");
    await fill("Full name", "Temp Manager");
    await fill("Username for signing in", "tempmgr");
    await fill("Password (10 or more characters)", PASSWORD);
    await click("Create production manager account");
    await notice("account created");
    await click("Temp Manager", false);
    await page.getByRole("radio", { name: "General Manager" }).check();
    await click("Change to General Manager");
    await notice("Role changed");
  });

  await step("CEO: products, stock and flocks", async () => {
    await menu("Products and prices");
    await page.getByLabel("Item", { exact: true }).selectOption("Eggs");
    await page.getByLabel("Egg size").selectOption("Large");
    await see("This will be saved as: Eggs, Large, sold per crate.");
    await fill("Price in GHS per crate", "45.50");
    await fill("Warn me when stock falls to (optional)", "5");
    await click("Add product");
    await notice("Product added");
    await page.getByLabel("Item", { exact: true }).selectOption("Birds");
    await page.getByLabel("Kind of bird").selectOption("Broiler");
    await fill("Price in GHS per bird", "90");
    await fill("Warn me when stock falls to (optional)", "3");
    await click("Add product");
    await click("Stop selling Birds, Broiler");
    await click("Sell Birds, Broiler again");
    await fill("New price for Birds, Broiler (GHS)", "95");
    await click("Save changes to Birds, Broiler");
    await see("GHS 95.00 per bird");
    await shot("02-products");
    await menu("Birds: flocks and daily records");
    await fill("Name, for example House 1", "House 1");
    await fill("Breed (optional)", "Isa Brown");
    await fill("Number of birds placed", "500");
    await page.getByLabel("Date placed (year-month-day)").fill("2026-01-05");
    await click("Add flock");
    await notice("Flock added");
    await click("Close flock House 1");
    await click("Reopen flock House 1");
    await notice("active again");
    // Feed tracking and the feed-conversion ratio.
    await click("Feed & efficiency");
    await see("Total feed (kg)");
    await fill("Feed given (kg)", "120");
    await click("Record feed");
    await notice("Feed recorded");
    await see("Feed per bird (kg)");
    await click("Back to birds");
    // Water and house conditions: exercise the same API routes as Android.
    await click("Water & house conditions");
    await fill("Water consumed (litres)", "125");
    await fill("Temperature (°C, optional)", "30");
    await fill("Relative humidity (percent, optional)", "70");
    await click("Save observation");
    await notice("Water and conditions recorded");
    await see("125.00 litres");
    await click("Back to birds");
    // Vaccination & health.
    await click("Vaccines & health");
    await fill("Name (vaccine or medicine)", "Newcastle");
    await click("Save record");
    await notice("Health record saved");
    await click("Back to birds");
    await click("Performance & biosecurity");
    await see("production percentage: Not recorded");
    assert.equal(await page.getByRole("listitem").filter({ hasText: /feed not recorded/i }).count(), 0);
    await page.getByRole("heading",{name:"Last seven completed days",exact:true}).waitFor();
    await fill("Laying target (%)","85");
    await fill("Feed target (kg per 30 eggs)","4");
    await click("Save targets");
    await notice("Performance targets saved");
    await fill("Person, location or lot reference","House 1");
    await fill("Activity details (include lot, quantity or cleaning method as relevant)","Cleaned and inspected");
    await page.getByRole("checkbox",{name:"Follow-up action required"}).check();
    await click("Save activity");
    await notice("Farm activity recorded");
    await click("Resolve Cleaning follow-up");
    await fill("Resolution","Inspection completed");
    await click("Resolve follow-up");
    await notice("Follow-up resolved");
    await see("Inspection completed");
    await shot("13-flock-insights");
    await menu("Birds: flocks and daily records");
    // Weight & growth.
    await click("Weight & growth");
    await fill("Average weight (grams)", "1200");
    await click("Record weight");
    await notice("Weight recorded");
    await click("Back to birds");
    // Per-flock profit and the prices it uses.
    await click("Profit");
    await see("Profit so far");
    await click("Back to birds");
    assert.equal(await page.getByRole("button", { name: "Daily record: eggs, deaths and birds", exact: true }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Set egg & bird prices (for profit)", exact: true }).count(), 0);
    await menu("Products and prices");
    await click("Flock profit valuation prices");
    await fill("Egg crate price (GHS)", "45");
    await fill("Bird price (GHS)", "90");
    await click("Save");
    await notice("Per-flock profit now uses these prices");
    await menu("Birds: flocks and daily records");
    await fill("Name, for example House 1", "House 2");
    await fill("Number of birds placed", "100");
    await page.getByLabel("Date placed (year-month-day)").fill("2026-01-05");
    await click("Add flock");
    await notice("Flock added");
    await signOut();
  });

  await step("manager: shift, daily stock and birds, expense", async () => {
    await signIn("Production Manager", "kwame");
    await heading("Cashiers");
    await click("Clock in");
    await notice("You are clocked in");
    await shot("03-manager-home");
    await click("Sign out");
    await notice("Clock out before signing out");
    // The production manager no longer records stock: only the daily record, and the eggs follow once approved.
    await menu("Stock: view");
    await see("2 products need attention");
    await click("Refresh inventory alerts");
    await see("Eggs come into stock from your daily record.");
    // Stock requests sent before this change still show, and the manager can still withdraw one.
    await fetch(`${HOST}/test/old-stock-requests?count=3`, { method: "POST" });
    await menu("Expenditure");
    await menu("Stock: view");
    await see("Sent and waiting (3)");
    const oldCard = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Stock received: 1 crates 0 pieces of Eggs, Large" }) });
    await oldCard.getByLabel("Reason for deleting pending record").fill("Training mistake");
    await oldCard.getByRole("button", { name: "Withdraw pending record" }).click();
    await notice("Pending record withdrawn");
    await menu("Birds: flocks and records sent");
    for (const deaths of ["1", "3", "4"]) {
      await click("Daily Bird Record");
      if (deaths === "4") await page.getByLabel("Date (year-month-day)").fill(yesterday);
      await page.getByRole("radio", { name: "House 1", exact: true }).check();
      await fill("House 1 deaths", deaths);
      assert.equal(await page.getByRole("main").getByRole("textbox").count(), 11, "date, two bird counts and eight egg boxes");
      assert.equal(await page.getByRole("radio", { name: "All flocks", exact: true }).count(), 0);
      assert.equal(await page.getByLabel("House 2 large eggs (crates)", { exact: true }).count(), 0);
      assert.equal(await page.getByLabel("House 1 culled", { exact: true }).count(), 0);
      await fill("House 1 large eggs (crates)", "0.01");
      assert.equal(await btn("Send to General Manager for approval").getAttribute("aria-disabled"), "true");
      await fill("House 1 large eggs (crates)", "2");
      await fill("House 1 large eggs (pieces)", "15");
      await see("large eggs: 75 individual eggs");
      await fill("House 1 large eggs (pieces)", "-1");
      assert.equal(await btn("Send to General Manager for approval").getAttribute("aria-disabled"), "true");
      await fill("House 1 large eggs (crates)", "6");
      await fill("House 1 large eggs (pieces)", "20");
      await fill("House 1 medium eggs (crates)", "4");
      await fill("House 1 small eggs (crates)", "2");
      await fill("House 1 cracked or broken eggs (crates)", "1");
      await see("large eggs: 200 individual eggs");
      await see("Saleable eggs: 380");
      await see("Total eggs: 410");
      await see(`Production rate: ${Math.round(410 / (500 - Number(deaths)) * 1000) / 10} percent`);
      await see("13 full crates and 20 loose eggs");
      await see(`Closing birds once approved: ${500 - Number(deaths)}`);
      await click("Send to General Manager for approval");
      await heading("Birds");
      await notice("Flock record sent to the CEO");
      if (deaths === "1") {
        await fill("Reason for deleting pending record", "Training mistake");
        await click("Withdraw pending record");
        await notice("Pending record withdrawn");
      }
    }
    await heading("Birds"); // Wait for the final flock submission to finish returning to the flock list.
    await click("Daily Bird Record");
    await page.getByRole("radio", { name: "House 1", exact: true }).check();
    await see("A record for this flock is already waiting");
    assert.equal(await page.getByLabel("House 1 large eggs (crates)", { exact: true }).count(), 0);
    assert.equal(await btn("Send to General Manager for approval").getAttribute("aria-disabled"), "true");
    await page.getByRole("radio", { name: "House 2", exact: true }).check();
    await fill("House 2 cracked or broken eggs (pieces)", "7");
    await see("Total eggs: 7; 0 full crates and 7 loose eggs");
    await see("Saleable eggs: 0");
    await see("Production rate: 7 percent");
    await click("Send to General Manager for approval");
    await heading("Birds");
    await notice("Flock record sent to the CEO");
    const batch2 = page.getByRole("article").filter({ has: page.getByRole("heading", { name: `House 2, ${today}` }) });
    await batch2.getByLabel("Reason for deleting pending record").fill("Training mistake");
    await batch2.getByRole("button", { name: "Withdraw pending record" }).click();
    await notice("Pending record withdrawn");
    await menu("Expenditure");
    await click("Record an expense");
    await page.getByRole("radio", { name: "Salary" }).check();
    await fill("Amount spent (GHS)", "1200");
    await fill("Name of person paid (required)", "Yaw");
    await click("Save expense");
    await notice("Expense recorded");
    await see("Total spent in this period: GHS 1200.00");
    await menu("Cashiers");
    await click("Clock out");
    await notice("You are clocked out");
    await signOut();
  });

  await step("CEO: approve, correct, reject and void", async () => {
    await signIn("General Manager", "boss");
    await menu("Stock: approve and load");
    await see("Waiting for your approval (0)");
    await shot("04-ceo-stock");
    const card = (t) => page.getByRole("article").filter({ has: page.getByRole("heading", { name: t }) });
    // The CEO still loads stock by hand, and it counts at once.
    await click("Load Stock");
    await fill("Eggs, Large collected or received", "100");
    await fill("Eggs, Large broken or lost", "2");
    await fill("Note, for example house or flock (optional)", "Bought in");
    await see("Closing balance once approved: 98 crates 0 pieces");
    await click("Save daily record");
    await notice("Daily record saved");
    await see("Eggs, Large: 98 crates 0 pieces at GHS 45.50.");
    await click("Daily Record");
    await heading("Daily Record");
    await see("Waiting for your approval (2)");
    await card(`House 1, ${yesterday}`).getByLabel("Reason, if you reject").fill("Wrong day");
    await card(`House 1, ${yesterday}`).getByRole("button", { name: /^Reject/ }).click();
    await see("Waiting for your approval (1)");
    await see("Approving adds the large, medium and small eggs to stock.");
    const pending = card(`House 1, ${today}`);
    const summaryValue = (scope, label) => scope.locator("dl > div").filter({ has: page.getByText(label, { exact: true }) }).locator("dd");
    assert.equal(await summaryValue(pending, "Opening number of birds").innerText(), "500");
    assert.equal(await summaryValue(pending, "Mortality").innerText(), "3 birds (0.6%)");
    assert.equal(await summaryValue(pending, "Total eggs picked").innerText(), "13 crates 20 pieces (410 eggs)");
    assert.equal(await summaryValue(pending, "Production percentage").innerText(), "82.5%");
    assert.equal(await summaryValue(pending, "Large eggs picked").innerText(), "6 crates 20 pieces (200 eggs)");
    assert.equal(await summaryValue(pending, "Cracked eggs").innerText(), "1 crates 0 pieces (30 eggs)");
    assert.equal(await summaryValue(pending, "Projected closing number of birds").innerText(), "497");
    await click("Correct submitted counts");
    await page.getByLabel("Deaths you counted").fill("5");
    await page.getByLabel("Large eggs you confirm").fill("201");
    await click("Approve record for House 1");
    await notice("Added to stock: 6.70 crate of Eggs, Large");
    await see("Waiting for your approval (0)");
    await see("Eggs, Large: 104 crates 21 pieces.");
    assert.equal(await summaryValue(card(`House 1, ${today}`), "Closing number of birds").innerText(), "495");
    await menu("Birds: flocks and daily records");
    await see("Total live birds: 595");
    assert.equal(await page.getByRole("button", { name: "Approve record for House 1", exact: true }).count(), 0);
    // 201 large eggs are 6.70 crates on top of the 98 the CEO loaded.
    await menu("Stock: approve and load");
    await see("Eggs, Large: 104 crates 21 pieces at GHS 45.50.");
    // The two old manager requests still waiting: one approved, one rejected.
    await see("Waiting for your approval (2)");
    await card("Stock received: 2 crates 0 pieces of Eggs, Large").getByRole("button", { name: /^Approve/ }).click();
    await notice("Approved");
    await card("Stock received: 3 crates 0 pieces of Eggs, Large").getByLabel("Reason, if you reject").fill("Already in the daily record");
    await card("Stock received: 3 crates 0 pieces of Eggs, Large").getByRole("button", { name: /^Reject/ }).click();
    await see("Waiting for your approval (0)");
    await see("Eggs, Large: 106 crates 21 pieces at GHS 45.50.");
    await menu("Expenditure");
    await click("Void this entry");
    await fill("Reason for voiding", "Entered twice");
    await click("Confirm void");
    await notice("Entry voided");
    await see("Total spent in this period: GHS 0.00");
    await signOut();
  });

  await step("new cashier can start work without KYC or location permissions", async () => {
    await signIn("Cashier", "ama", "another-long-pass");
    await heading("My work, Ama Mensah");
    assert.equal(await btn("Start KYC").count(), 0);
    assert.equal(await btn("I agree, allow location sharing").count(), 0);
    await click("Clock in");
    await heading("Point of sale");
    await menu("My work");
    await click("Clock out");
    await notice("You are clocked out");
    await signOut();
  });

  await step("cashier: cash sale, receipt, print is offered", async () => {
    await signIn("Cashier", "ama", "another-long-pass");
    await click("Clock in");
    await heading("Point of sale");
    await menu("New sale");
    await fill("Quantity of Eggs, Large (crate)", "2.5");
    await see("Total: GHS 113.75");
    await shot("06-new-sale");
    await click("Continue to payment");
    await fill("Amount received (GHS)", "100");
    await see("Not enough. Still short by GHS 13.75.");
    await fill("Amount received (GHS)", "120");
    await see("Change to give: GHS 6.25");
    await page.keyboard.press("Enter");
    await notice("Cash recorded. Sale paid.");
    await click("Open receipt");
    await see("Eastward Farms receipt");
    const paper = page.getByLabel("Receipt paper size", { exact: true });
    assert.equal(await paper.inputValue(), "A5");
    // Mock the OS print dialog, not the app IPC; verify the actual selected settings.
    await app.evaluate(({ BrowserWindow }) => {
      const wc = BrowserWindow.getAllWindows()[0].webContents;
      wc.print = (options, callback) => { wc.lastReceiptPrint = options; callback(true); };
    });
    for (const [format, size] of [["A4", "A4"], ["A5", "A5"], ["80mm", { width: 80000, height: 200000 }], ["58mm", { width: 58000, height: 200000 }]]) {
      await paper.selectOption(format);
      await click("Print receipt");
      await page.waitForFunction(() => !document.querySelector(".progress.on"));
      const options = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.lastReceiptPrint);
      assert.deepEqual(options.pageSize, size);
      assert.equal(options.silent, false);
    }
    await page.emulateMedia({ media: "print" });
    assert.equal(await paper.isVisible(), false);
    assert.equal(await page.locator(".receipt").isVisible(), true);
    assert.ok((await page.locator(".receipt").boundingBox()).width <= 220);
    assert.equal(await page.locator(".receipt-lines").isVisible(), true);
    await page.emulateMedia({ media: "screen" });
    await paper.selectOption("A4");
    await page.emulateMedia({ media: "print" });
    const wideReceipt = await page.locator(".receipt").boundingBox();
    const printableContent = await page.locator(".content").boundingBox();
    assert.ok(wideReceipt.width >= printableContent.width - 2, "A4 receipt fills the printable content");
    assert.ok((await page.locator(".receipt-lines").boundingBox()).width >= wideReceipt.width - 12);
    assert.equal(await page.locator(".receipt pre").isVisible(), false);
    await page.emulateMedia({ media: "screen" });
    await click("Save receipt as a file");
    await notice("Receipt saved");
    const saved = fs.readFileSync(path.join(saves, fs.readdirSync(saves).find((f) => f.startsWith("receipt-EF-"))), "utf8");
    assert.match(saved, /Total GHS 113\.75\r\nCash: GHS 113\.75 \(received 120\.00, change 6\.25\)/);
    await click("Copy receipt to share");
    await notice("Receipt copied");
    assert.match(await app.evaluate(({ clipboard }) => clipboard.readText()), /Eastward Farms receipt/);
    await shot("07-receipt");
    await click("Back to POS");
  });

  const newSale = async (qty) => { await menu("New sale"); await fill("Quantity of Eggs, Large (crate)", qty); await click("Continue to payment"); await heading(/^EF-/); };

  await step("cashier: Mobile Money by code, by transaction ID, and cancelling", async () => {
    await newSale("1");
    await click("Get Mobile Money code");
    const code = (await page.locator(".code [aria-hidden]").textContent()).trim();
    assert.match(await page.locator(".code .sr").textContent(), new RegExp(code.split("").join(", ")));
    await shot("08-momo-code");
    await click("Check now");
    await click("Cancel code");
    await click("Get Mobile Money code");
    const second = (await page.locator(".code [aria-hidden]").textContent()).trim();
    assert.equal((await fetch(`${HOST}/test/credit?code=${second}&amount=45.5`, { method: "POST" })).status, 200);
    await notice("Mobile Money payment received. Sale paid.");
    await newSale("1");
    await fill("Transaction ID (digits only)", "9168-0001-77");
    await click("Verify and record payment");
    await notice("Mobile Money verified. Sale paid.");
    await newSale("1");
    await click("Cancel this sale");
    await notice("Sale cancelled");
    await heading("Point of sale");
    await click("Refresh list");
  });

  await step("cashier: credit sale paid back in cash and Mobile Money", async () => {
    await menu("New sale");
    await fill("Quantity of Eggs, Large (crate)", "2");
    await page.getByRole("checkbox", { name: "Credit sale: the customer pays later" }).check();
    await fill("Customer name (required)", "Auntie Efua");
    await fill("Customer phone (required)", "0244000111");
    await click("Record credit sale");
    await notice("The customer owes GHS 91.00");
    await fill("Amount received (GHS)", "41");
    await click("Record cash payment");
    await notice("GHS 50.00 still owed");
    await menu("Credit customers");
    await fill("Search by name, phone or sale number", "efua");
    await click("Search");
    await see("Total owed: GHS 50.00 across 1 sale.");
    await click("Auntie Efua", false);
    await fill("Transaction ID (digits only)", "91680099");
    await fill("Amount they sent (GHS)", "50");
    await click("Verify and record");
    await notice("The balance is cleared");
  });

  await step("restart: still signed in and still on shift, then clock out", async () => {
    await app.evaluate(({ app: a }) => a.exit(0)).catch(() => {});
    await open();
    await heading("My work, Ama Mensah");
    await page.waitForTimeout(500);
    await click("Clock out");
    await notice("You are clocked out");
    await signOut();
  });

  await step("CEO: every report, staff attendance, unmatched payment", async () => {
    await fetch(`${HOST}/test/unmatched`, { method: "POST" });
    await signIn("General Manager", "boss");
    await menu("Download reports");
    for (const name of ["Sales, line by line", "Cashier summary: cash and Mobile Money", "Stock movements: received, sold, written off", "Stock on hand now",
      "Daily stock sheet: opening and closing by day", "Flock sheet: birds, deaths, eggs, laying rate", "Credit owed by customers", "Expenditure",
      "Balance: money received minus money spent"]) {
      const before = fs.readdirSync(saves).length;
      await page.getByRole("main").getByRole("button", { name, exact: true }).and(page.locator(":not([aria-disabled])")).click();
      await assertSoon(() => fs.readdirSync(saves).length === before + 1, name);
    }
    const reportNames = fs.readdirSync(saves);
    assert.ok(reportNames.some(f => f.includes("summary") && f.includes(today)), "today's balance file must use today's date");
    assert.match(fs.readFileSync(path.join(saves, reportNames.find((f) => f.includes("summary"))), "utf8"), /Eastward Farms summary/);
    const reportDateFields = page.getByRole("main").getByRole("textbox");
    await reportDateFields.nth(0).fill(yesterday);
    await reportDateFields.nth(1).fill(yesterday);
    await click("Balance: money received minus money spent");
    await assertSoon(() => fs.readdirSync(saves).some(f => f.includes("summary") && f.includes(yesterday)), "yesterday's balance file");
    await shot("09-reports");
    await menu("CEO home");
    await shot("10-ceo-home");
    await click("Ama Mensah", false);
    await see("Shifts");
    assert.equal(await page.getByRole("heading", { name: "Location events (latest 100)" }).count(), 0);
    await shot("11-staff-detail");
    await menu("Unmatched payments");
    await click("Mark as settled");
    await fill("Short note (for example: refunded the customer)", "Refunded");
    await click("Save");
    await notice("Marked as settled");
    await signOut();
  });

  await step("forgotten passwords: set, approve with a code, decline", async () => {
    const forgot = async () => {
      await click("Forgot my password");
      await fill("Username", "ama");
      await click("Ask the CEO to approve");
      await notice("Request received");
      await click("Back");
    };
    const review = async (act) => { await signIn("General Manager", "boss"); await menu("Password reset requests"); await act(); await signOut(); };
    await forgot();
    await review(async () => {
      await fill("New password for Ama Mensah (10 or more characters)", "third-long-pass");
      await click("Set this password for Ama Mensah");
      await notice("Password set");
      await see("No requests waiting.");
    });
    await forgot();
    await review(async () => { await click("Approve and email me the code for Ama Mensah"); await notice("Approved"); });
    const mail = JSON.parse((await (await fetch(`${HOST}/test/emails`)).json()).at(-1)).textContent;
    await click("I have a reset code");
    await fill("Username", "ama");
    await fill("Reset code (like ABCD-2345)", mail.match(/[A-Z2-9]{4}-[A-Z2-9]{4}/)[0]);
    await fill("New password", "fourth-long-pass");
    await click("Change password");
    await notice("Password changed");
    await signIn("Cashier", "ama", "fourth-long-pass");
    await heading("My work, Ama Mensah");
    await signOut();
    await forgot();
    await review(async () => { await click("Decline request from Ama Mensah"); await notice("Request declined"); });
  });

  await step("signing in elsewhere ends this session and says why", async () => {
    await signIn("General Manager", "boss");
    await heading("CEO home");
    await fetch(`${HOST}/api/v1/auth/login/`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "boss", password: PASSWORD, role: "CEO" }) });
    await menu("Team and accounts");
    await notice("Your session ended. Please sign in again.");
    await heading("Eastward Farms");
  });

  await step("the desktop app used every server feature the Android app uses", async () => {
    const kt = fs.readFileSync(path.join(__dirname, "../../android/app/src/main/java/gh/easthoodfarms/app/data/Api.kt"), "utf8");
    const android = new Set([...kt.matchAll(/call\("(GET|POST)", "([^"]+)"/g)].map((m) => `${m[1]} ${m[2].replace(/\$\w+/g, "$id")}`));
    for (const m of kt.matchAll(/callQuery\("([^"?]+)/g)) android.add(`GET ${m[1]}`);
    for (const r2 of ["GET credit", "POST kyc", "GET staff/$id/kyc/id", "GET staff/$id/kyc/selfie",
      ...["sales", "cashiers", "movements", "stock", "daily", "flocks", "credit", "expenses", "summary"].map((n) => `GET reports/${n}`)]) android.add(r2);
    android.delete("POST stock/requests"); // in Api.kt, but no Android screen calls it: the daily record replaced it
    for (const route of ["POST kyc", "GET staff/$id/kyc/id", "GET staff/$id/kyc/selfie", "POST staff/$id/kyc/decision", "POST staff/$id/kyc/reveal-id"]) android.delete(route); // historical KYC only, not required for work
    android.delete("POST location/points"); // disabled legacy endpoint; no current app should upload positions
    android.delete("GET staff"); // the desktop overview, and its KYC-pending count, now come from GET /home in one request
    const used = new Set(await (await fetch(`${HOST}/test/calls`)).json());
    assert.ok(!used.has("POST location/points"), "attendance does not upload GPS positions");
    const missing = [...android].filter((c) => !used.has(c));
    console.log(`\n  ${android.size} Android requests, missing on desktop: ${missing.join(", ") || "none"}`);
    assert.deepEqual(missing, []);
  });

  assert.deepEqual(problems.filter((p) => !p.includes("favicon")), []);
  await app.close();
  console.log("All steps passed.");
}

async function assertSoon(check, what) {
  for (let i = 0; i < 100; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error(`Did not happen: ${what}`);
}

main().catch(async (e) => {
  console.log(`FAILED\n${e.stack}\nPage problems: ${problems.join("\n")}`);
  try { console.log(await page.locator("body").ariaSnapshot({ timeout: 3000 })); await page.screenshot({ path: path.join(shots ?? tmp, "failure.png") }); } catch { /* the window is gone */ }
  app?.process().kill();
  process.exit(1);
});
