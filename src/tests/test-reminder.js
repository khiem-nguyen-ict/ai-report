/**
 * Test script for generateReminderMessage in cohere.js
 * Does not send anything, just calls the function and logs the result.
 */

require("dotenv").config();
require("../utils/env-loader").loadEnv();
const { log } = require("../utils/index");
const { generateReminderMessage } = require("../services/cohere");

async function testReminder() {
  log("🧪 Testing generateReminderMessage...\n");

  try {
    const reminder = await generateReminderMessage();
    log("\n✅ Result:");
    log("─".repeat(50));
    log(reminder);
    log("─".repeat(50));
    log(`\n📏 Length: ${reminder.length} characters`);
  } catch (error) {
    console.error("\n❌ Error:", error.message);
    if (error.cause) {
      console.error("   Cause:", error.cause.message);
    }
    process.exit(1);
  }
}

testReminder();