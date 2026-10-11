import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const packageJson = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));

for (const command of ["electron:preview:isolated", "electron:preview:isolated:drop-adjustment-response"]) {
  for (const inherited of [{}, { ELECTRON_RUN_AS_NODE: "1" }, { electron_run_as_node: "1" }, { ElEcTrOn_RuN_As_NoDe: "1", ELECTRON_RUN_AS_NODE: "" }]) {
    test(`${command} removes run-as-node keys ${Object.keys(inherited).join(",") || "(absent)"}`, () => {
      const parts = packageJson.scripts[command].split(" ");
      assert.equal(parts.shift(), "node");
      const scriptPath = parts.shift();
      const source = fs.readFileSync(new URL(`../${scriptPath}`, import.meta.url), "utf8")
        .replace(/^import .*;\r?\n/gm, "");
      const parentEnv = { TEST_INHERITED: "keep", NODE_OPTIONS: "--trace-warnings", ELECTRON_NO_ASAR: "1", ...inherited };
      const before = { ...parentEnv };
      let invocation;
      vm.runInNewContext(source, {
        electronPath: "test-electron.exe",
        spawn: (executable, args, options) => {
          assert.equal(invocation, undefined);
          invocation = { executable, args: Array.from(args), options };
          return { on() {} };
        },
        process: { env: parentEnv, argv: ["node", scriptPath, ...parts], cwd: () => "test-root" },
      });
      assert.ok(invocation);
      assert.equal(invocation.executable, "test-electron.exe");
      assert.deepEqual(invocation.args, ["electron/main.mjs", "--isolated-test-profile", ...parts]);
      assert.equal(invocation.options.cwd, "test-root");
      assert.equal(invocation.options.stdio, "inherit");
      assert.equal(invocation.options.shell, false);
      const childEnv = invocation.options.env;
      assert.equal(Object.keys(childEnv).some((key) => key.toUpperCase() === "ELECTRON_RUN_AS_NODE"), false);
      const expected = { ...before, POS_FIAMBRERIA_ISOLATED_MODE: "1", POS_FIAMBRERIA_TEMP_MODE: "0", VITE_DEV_SERVER_URL: "" };
      for (const key of Object.keys(expected)) {
        if (key.toUpperCase() === "ELECTRON_RUN_AS_NODE") delete expected[key];
      }
      assert.deepEqual({ ...childEnv }, expected);
      assert.deepEqual(parentEnv, before);
    });
  }
}
