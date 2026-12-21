/**
 * Temporary test script for ms-team.js:renderTeamReport().
 *
 * Usage:
 *   node tmp-test-render-team-report.js
 *
 * This requires MS_TEAM_GROUP_NAME in .env and will launch a real Teams
 * browser (persistent profile) to send the built report summary to
 * the group chat 'Khiem Nguyen (You)'. First runs may need manual login.
 */
require("dotenv").config();

const { renderTeamReport } = require("../services/ms-team");

(async () => {
  const groupName = "Khiem Nguyen (You)";
  try {
    console.log(`🧪 Testing renderTeamReport with groupName = "${groupName}"...`);
    await renderTeamReport(groupName);
    console.log(`✅ renderTeamReport completed for "${groupName}".`);
  } catch (error) {
    console.error(`❌ renderTeamReport failed: ${error.message}`);
    process.exit(1);
  }
})();
