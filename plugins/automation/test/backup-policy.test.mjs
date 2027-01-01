import test from "node:test";
import assert from "node:assert/strict";
import { destination, modeOf, uploadStatus } from "../ui/backup-policy.js";

test("cloud destination reflects task kind and the server policy", () => {
  const reset = { configured: true, bucket: "archive", automatic: true, resetOnly: true };
  assert.equal(modeOf(reset), "reset");
  assert.equal(destination(reset, "reset"), "开服后上传旧档 · archive");
  for (const kind of ["backup", "rollback"]) {
    assert.match(destination(reset, kind), /只存本地/);
    assert.match(destination({ ...reset, resetOnly: false }, kind), /上传备份 · archive/);
  }
  assert.equal(destination({ ...reset, automatic: false }, "reset"), "仅手动上传");
  assert.match(destination({ configured: false }, "reset"), /未配置/);
  assert.match(destination(undefined, "reset"), /无法读取/);
});
test("absence of a cloud receipt is distinct from a finished upload", () => {
  assert.equal(uploadStatus(undefined), "");
  assert.equal(uploadStatus({ status: "uploading", percent: 50 }), "上传中 50%");
  assert.equal(uploadStatus({ status: "failed" }), "上传失败");
  assert.equal(uploadStatus({ status: "done" }), "已上传");
});
