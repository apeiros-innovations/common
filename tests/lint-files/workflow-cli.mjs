// Run explicitly with the locked CLIs. The selector suite only requires Node.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const configDir = fileURLToPath(new URL("../../.github/", import.meta.url));

for (const [tool, flags, finding, diagnostic] of [
  ["actionlint", ["-config-file"], 'echo "${{ invalid_context.value }}"', /invalid_context/],
  [
    "zizmor",
    ["--offline", "--format=github", "--config"],
    'echo "${{ github.event.head_commit.message }}"',
    /::error .*title=template-injection/,
  ],
]) {
  test(`${tool} accepts clean workflows and fails on findings and invalid config`, (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "workflow-cli-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const file = ".github/workflows/ci.yaml";
    fs.mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
    const config = path.join(configDir, `${tool}.yaml`);

    function run(command, rules = config) {
      fs.writeFileSync(
        path.join(root, file),
        `name: Test
on: push
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - run: ${command}
`,
      );
      const result = spawnSync(tool, [...flags, rules, "--", file], {
        cwd: root,
        encoding: "utf8",
      });
      assert.ifError(result.error);
      assert.equal(result.signal, null);
      return { status: result.status, output: result.stdout + result.stderr };
    }

    const clean = run("echo ok");
    assert.equal(clean.status, 0, clean.output);
    const flagged = run(finding);
    assert.notEqual(flagged.status, 0);
    assert.match(flagged.output, diagnostic);

    fs.writeFileSync(path.join(root, "broken.yaml"), "rules: [\n");
    const invalid = run("echo ok", "broken.yaml");
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.output, /broken\.yaml/);
  });
}
