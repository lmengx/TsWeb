import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
test("C# production classifier and purge run against isolated account/daily-history fixtures", async () => {
  const { stdout, stderr } = await promisify(execFile)(
    "dotnet",
    [
      "run",
      "--project",
      "plugins/account-attributes/test/fixtures/Rules.csproj",
      "-c",
      "Release",
      "--nologo",
    ],
    { timeout: 300000 },
  );
  assert.match(stdout, /PASS: rules/);
  assert.ok(!stderr.includes("error"), stderr);
});
