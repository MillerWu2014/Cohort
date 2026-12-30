import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { removeMinorVersionLinks } from "../prepare-desktop-runtime.mjs";

test("removeMinorVersionLinks removes file/symlink/dir minor links while preserving patch installs", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agentteams-rt-test-"));
  try {
    const patchDir = path.join(tmpDir, "cpython-3.13.18-windows-x86_64-none");
    fs.mkdirSync(patchDir, { recursive: true });
    fs.writeFileSync(path.join(patchDir, "python.exe"), "ok");

    // Simulate actions/cache tar restoring a Windows NTFS junction as a plain file.
    const brokenFileLink = path.join(tmpDir, "cpython-3.13-windows-x86_64-none");
    fs.writeFileSync(brokenFileLink, "corrupted-junction");

    // Simulate a dangling symlink minor-version entry.
    const danglingLink = path.join(tmpDir, "cpython-3.13-macos-aarch64-none");
    fs.symlinkSync("cpython-3.13.18-macos-aarch64-none", danglingLink);

    const removed = removeMinorVersionLinks(
      tmpDir,
      "cpython-3.13-windows-x86_64-none",
    ).sort();

    assert.deepEqual(removed, [
      "cpython-3.13-macos-aarch64-none",
      "cpython-3.13-windows-x86_64-none",
    ]);
    assert.equal(fs.existsSync(brokenFileLink), false);
    assert.equal(
      (() => {
        try {
          fs.lstatSync(danglingLink);
          return true;
        } catch {
          return false;
        }
      })(),
      false,
    );
    assert.equal(fs.existsSync(path.join(patchDir, "python.exe")), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("removeMinorVersionLinks returns empty array for missing directory", () => {
  const missing = path.join(os.tmpdir(), "agentteams-rt-missing-dir-12345");
  assert.deepEqual(
    removeMinorVersionLinks(missing, "cpython-3.13-windows-x86_64-none"),
    [],
  );
});
