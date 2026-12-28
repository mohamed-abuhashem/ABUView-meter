import {
  closeAllSerialSessions,
  getActivePortLockCount,
  getActiveSerialSessionsCount,
  runBridgeSelfTest,
} from "../src/server/comBridge";

async function main() {
  const portArg = process.argv[2] || "COM6";
  const repeatCount = Math.max(1, Number(process.argv[3]) || 10);

  console.log(`=== ABUView Local COM Bridge Standalone Test ===`);
  console.log(`Platform: ${process.platform} (${process.arch}) | Node: ${process.version}`);
  console.log(`Target Port: ${portArg} | Repeat Cycles: ${repeatCount}\n`);

  const firstReport = await runBridgeSelfTest({
    portName: portArg,
    testOpenPort: true,
    rootDir: process.cwd(),
  });

  console.log("Initial Self-Test Report:");
  console.log(JSON.stringify(firstReport, null, 2));

  if (!firstReport.platformSupported) {
    console.log("\nHost OS is not Windows; skipping 10x Windows COM bridge stress loop.");
    return;
  }

  console.log(`\nRunning ${repeatCount} consecutive bridge startup/cleanup cycles...`);
  let passed = 0;
  let failed = 0;
  for (let i = 1; i <= repeatCount; i++) {
    const r = await runBridgeSelfTest({
      portName: portArg,
      testOpenPort: true,
      rootDir: process.cwd(),
    });
    const active = getActiveSerialSessionsCount();
    const locks = getActivePortLockCount();
    if (r.ok && active === 0 && locks === 0) {
      passed++;
      console.log(`[Cycle ${i}/${repeatCount}] PASS (PID=${r.stages.processStartup.pid ?? "N/A"}, activeSessions=0, portLocks=0)`);
    } else {
      failed++;
      console.error(`[Cycle ${i}/${repeatCount}] FAIL (activeSessions=${active}, portLocks=${locks}):`, r.stages);
    }
  }

  await closeAllSerialSessions();
  console.log(`\nSummary: passed=${passed}, failed=${failed}, remainingSessions=${getActiveSerialSessionsCount()}`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});
