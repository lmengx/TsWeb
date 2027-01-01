export const modes = [
  { value: "off", label: "仅手动上传", detail: "从本地备份中选择要上传的旧档。" },
  { value: "reset", label: "仅开档时自动上传", detail: "新世界开服成功后，上传换图前的旧服备份。" },
  { value: "all", label: "自动上传所有新备份", detail: "开档、整服备份或恢复成功后，上传该次生成的备份。" },
];

export function modeOf(row) {
  return !row?.automatic ? "off" : row.resetOnly ? "reset" : "all";
}

export function destination(row, kind) {
  if (!row) return "无法读取上传设置";
  if (!row.configured) return "未配置，仅保存在本地";
  if (!row.automatic) return "仅手动上传";
  if (row.resetOnly && kind !== "reset") return "仅开档时上传，本次只存本地";
  return (kind === "reset" ? "开服后上传旧档" : "开服后上传备份") + (row.bucket ? " · " + row.bucket : "");
}

export function uploadStatus(job) {
  if (!job) return "";
  return {
    queued: "等待上传",
    packing: "正在校验和压缩",
    uploading: "上传中 " + job.percent + "%",
    done: "已上传",
    failed: "上传失败",
  }[job.status] || "待核对";
}
