/**
 * Test script for generateReminderMessage in cohere.js
 * Does not send anything, just calls the function and logs the result.
 */

require("dotenv").config();
require("../utils/env-loader").loadEnv();
const { generateReminderMessage } = require("../services/cohere");

async function testReminder() {
  console.log("🧪 Testing generateReminderMessage...\n");

  try {
    const reminder = await generateReminderMessage();
    console.log("\n✅ Result:");
    console.log("─".repeat(50));
    console.log(reminder);
    console.log("─".repeat(50));
    console.log(`\n📏 Length: ${reminder.length} characters`);
  } catch (error) {
    console.error("\n❌ Error:", error.message);
    if (error.cause) {
      console.error("   Cause:", error.cause.message);
    }
    process.exit(1);
  }
}

testReminder();