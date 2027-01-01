<script setup>
import { ref, computed, watch, onBeforeUnmount, nextTick, useId } from "vue";
import { useHost } from "@tsweb/client";

const props = defineProps({
  show: Boolean,
  deferSelection: Boolean,
  colours: Object,
});
const emit = defineEmits(["close", "created", "added", "ready", "progress"]);
const host = useHost();
const formId = useId();
const view = ref("choose"),
  addedServer = ref(null),
  dialog = ref(null);
const addForm = ref({ name: "", host: "", port: 7878, apiKey: "", note: "" });
const testing = ref(false),
  testOk = ref(false),
  adding = ref(false),
  msg = ref(null);
const scanMode = ref("name"),
  probeName = ref("TShock.Server.exe"),
  suggestedName = ref("TShock.Server.exe"),
  probePort = ref("7777");
const localName = ref(""),
  localRestPort = ref("7878"),
  scanning = ref(false),
  probeResult = ref(null),
  selectedInstance = ref(null),
  editablePath = ref("");
const autoReadResult = ref(null),
  localPhase = ref("idle"),
  localError = ref(""),
  verifyAttempt = ref(0),
  verifyMax = 20;
const localRestarting = ref(false), localRestartMessage = ref("");
const restartGuard = () => !localRestarting.value;
host.leaveGuards?.add(restartGuard);
const remoteConfigRaw = ref(""),
  remoteName = ref(""),
  remoteLoading = ref(false),
  remoteResult = ref(null);
const remoteHost = ref(""),
  remotePort = ref(""),
  remoteVerifying = ref(false),
  remoteError = ref(""),
  remoteCopied = ref(false);
const active = ref(false);
const previewDock = ref(null),
  remoteReplaced = ref(false),
  lastRoute = ref("manual");
const progress = computed(() => {
  const done = view.value === "done";
  let phase = view.value,
    step = 0,
    caption = "请选择服务器接入方式";
  let labels = ["选择方式", "读取信息", "配置连接", "验证连接"];
  let name = "新的世界",
    address = "等待连接信息";
  if (view.value === "manual") {
    labels = ["选择方式", "填写信息", "测试连接", "添加完成"];
    step = testOk.value ? 2 : 1;
    phase += testOk.value ? ":tested" : ":form";
    caption = testOk.value
      ? "连接验证通过，可以添加服务器"
      : "填写服务器地址、端口和接入密钥";
    name = addForm.value.name || addForm.value.host;
    address = addForm.value.host
      ? `${addForm.value.host}:${addForm.value.port}`
      : "";
  } else if (view.value === "local") {
    labels = ["选择方式", "检测进程", "写入配置", "就绪验证"];
    step = autoReadResult.value ? 3 : probeResult.value ? 2 : 1;
    phase += autoReadResult.value
      ? ":restart"
      : probeResult.value
        ? selectedInstance.value || scanMode.value === "port"
          ? ":configure"
          : ":instances"
        : ":scan";
    caption = autoReadResult.value
      ? "验证接收端与基础插件，首次安装需重启一次游戏服"
      : probeResult.value
        ? "选择实例并确认本机配置"
        : "检测本机运行中的 TShock 进程";
    name = localName.value || "本机服务器";
    address = autoReadResult.value
      ? `127.0.0.1:${autoReadResult.value.restPort}`
      : "检测本机连接信息";
  } else if (view.value === "remote") {
    labels = ["选择方式", "解析配置", "替换配置", "验证连接"];
    step = remoteResult.value ? (remoteReplaced.value ? 3 : 2) : 1;
    phase += remoteResult.value
      ? remoteReplaced.value
        ? ":verify"
        : ":replace"
      : ":parse";
    caption = remoteResult.value
      ? remoteReplaced.value
        ? "验证服务器连接并完成添加"
        : "替换远程配置并重启 TShock"
      : "读取远程服务器的配置文件";
    name = remoteName.value || remoteHost.value || "远程服务器";
    address = remoteHost.value
      ? `${remoteHost.value}:${remotePort.value}`
      : "等待远程连接信息";
  } else if (done) {
    labels =
      lastRoute.value === "local"
        ? ["选择方式", "检测进程", "写入配置", "就绪验证"]
        : lastRoute.value === "remote"
          ? ["选择方式", "解析配置", "替换配置", "验证连接"]
          : ["选择方式", "填写信息", "测试连接", "添加完成"];
    step = 3;
    caption = "服务器已添加，点击完成返回列表";
    name = addedServer.value?.name;
    address = addedServer.value?.host
      ? `${addedServer.value.host}:${addedServer.value.port}`
      : "连接已验证";
  }
  return { phase, step, labels, caption, name, address, connected: done };
});
// 扫描后默认使用的 REST 端口：优先复用实例自己 tshock/config.json 里的 RestApiPort；
// 只有配置读不到、或该端口已被别的进程占用时，才退回扫描建议的空闲端口。
function instancePort(instance) {
  if (!instance) return null;
  if (Number.isInteger(instance.restPort) && !instance.restConflict)
    return instance.restPort;
  if (Number.isInteger(probeResult.value?.suggestedRestPort))
    return probeResult.value.suggestedRestPort;
  return Number.isInteger(instance.restPort) ? instance.restPort : null;
}
const localInstance = computed(
  () => selectedInstance.value || probeResult.value?.processes?.[0] || null,
);
const localPortNote = computed(() => {
  const inst = localInstance.value;
  if (!inst)
    return "扫描会读取所选实例的 tshock/config.json，默认沿用它自己的 REST 端口。";
  if (inst.restConflict)
    return `该实例配置的 REST 端口 ${inst.restPort} 已被其它进程占用：请先停止占用它的进程，或改用其它端口。`;
  if (inst.restListening)
    return `该实例已在监听 REST 端口 ${inst.restPort}，直接复用，不修改配置。`;
  if (Number.isInteger(inst.restPort))
    return `该实例配置为 REST 端口 ${inst.restPort}（尚未监听），将按原配置开启，不改端口号。`;
  return `读不到该实例的 tshock/config.json，只能从 7878 起选一个空闲端口（当前建议 ${probeResult.value?.suggestedRestPort ?? "7878"}）。`;
});
const localReceiverNote = computed(() => {
  const inst = localInstance.value;
  if (!inst) return "";
  // 路径读不到时无法判断接收端状态，不能断言"还没安装"
  if (!inst.path)
    return "读不到该进程的路径（可能是提权或异账户启动）：无法检查接收端，请在下方手动填写进程路径。";
  const receiver = inst.receiver;
  if (!receiver) return "";
  if (receiver.copies > 1)
    return `ServerPlugins 里有 ${receiver.copies} 份接收端 DLL：接入会退役旧副本并装入配套版本。`;
  if (!receiver.copies)
    return "ServerPlugins 里还没有接收端 DLL：本次会在运行中装入配套版本，无需重启。";
  if (receiver.matches === false)
    return `磁盘接收端版本 ${receiver.version || "未知"} 与宿主配套版本 ${probeResult.value?.bundledReceiver?.version || "未知"} 不一致：运行中的旧版接收端会在接入时被卸载并装载配套新版，无需重启（替换失败才需重启一次）。`;
  return "接收端版本与宿主配套，可以直接热接入。";
});
// 端口是否"可信"：只有探测到该实例正在监听它、或用户把端口改成别的值时才下发；
// 仅从 tshock/config.json 读到的值可能来自 -configpath 的另一份文件，不覆盖权威配置。
function restPortConfirmed(instance) {
  if (!instance) return true;
  if (Number.isInteger(instance.restPort) && instance.restSource === "listening")
    return true;
  return Number(localRestPort.value) !== instance.restPort;
}
const phaseTitle = computed(() =>
  view.value === "choose"
    ? "选择连接方式"
    : view.value === "manual"
      ? "填写服务器信息"
      : view.value === "local"
        ? autoReadResult.value
          ? "验证接收端与基础插件"
          : probeResult.value
            ? "选择并配置本机实例"
            : "检测本机 TShock 进程"
        : view.value === "remote"
          ? remoteResult.value
            ? "替换配置并验证连接"
            : "粘贴远程配置文件"
          : "服务器添加完成",
);
// 小标题下的一句话说明：与底部状态栏（progress.caption）分工不同——
// 这里只讲"当前这一屏要做什么"，进度与结果由底栏负责，避免同一句话在两处重复。
const viewHint = computed(
  () =>
    ({
      choose: "选择一种方式接入 TShock 服务器",
      manual: "填写地址、REST 端口与 API Key，先测试连接再添加",
      local: "扫描本机进程，选中实例后一键热接入，无需重启游戏服",
      remote: "粘贴远程 tshock/config.json，生成可用的接入配置",
      done: "",
    })[view.value] || "",
);
watch(
  progress,
  (value) => {
    if (props.show) emit("progress", value);
  },
  { flush: "post" },
);
let generation = 0,
  manualRevision = 0,
  controller,
  retryTimer,
  resumeRetry,
  copyTimer,
  previousFocus;
const validPort = (value) =>
  Number.isInteger(Number(value)) &&
  Number(value) >= 1 &&
  Number(value) <= 65535;
function cancel() {
  generation++;
  controller?.abort();
  clearTimeout(retryTimer);
  resumeRetry?.();
  resumeRetry = null;
  clearTimeout(copyTimer);
  active.value = false;
}
function begin() {
  cancel();
  controller = new AbortController();
  active.value = true;
  return { id: generation, signal: controller.signal };
}
const current = (task) =>
  props.show && task.id === generation && !task.signal.aborted;
async function request(task, url, json) {
  const result = await host.api(url, {
    signal: task.signal,
    ...(json === undefined ? {} : { method: "POST", json }),
  });
  if (!current(task)) throw new DOMException("Cancelled", "AbortError");
  if (result?.success === false) throw Object.assign(new Error(result.error || "操作未完成"), { pending: result.pending === true });
  return result;
}
async function waitReady(task, input, onPending) {
  for (let attempt = 0; attempt < verifyMax; attempt++) {
    try { return await request(task, "/api/setup/auto-verify", input); }
    catch (error) {
      if (!current(task) || !error.pending || attempt === verifyMax - 1) throw error;
      onPending(error.message);
      await new Promise(resolve => {
        resumeRetry = resolve;
        retryTimer = setTimeout(() => { resumeRetry = null; resolve(); }, 3000);
      });
    }
  }
}
function fail(task, target, error) {
  if (current(task)) target.value = error.message;
}
function finish(task) {
  if (current(task)) active.value = false;
}
function back() {
  if (localRestarting.value) return;
  cancel();
  testing.value =
    adding.value =
    scanning.value =
    remoteLoading.value =
    remoteVerifying.value =
      false;
  if (
    localPhase.value === "verifying" ||
    localPhase.value === "reading" ||
    localPhase.value === "probing"
  )
    localPhase.value = "idle";
  view.value = "choose";
}
function close() {
  if (localRestarting.value) return;
  cancel();
  emit("close");
}
watch(view, async () => {
  if (["manual", "local", "remote"].includes(view.value))
    lastRoute.value = view.value;
  await nextTick();
  if (props.show) dialog.value?.focus();
});
watch(
  () => [addForm.value.host, addForm.value.port, addForm.value.apiKey],
  () => {
    manualRevision++;
    testOk.value = false;
    msg.value = null;
  },
  { flush: "sync" },
);
watch(
  remoteConfigRaw,
  () => {
    remoteResult.value = null;
    remoteCopied.value = false;
    remoteReplaced.value = false;
  },
  { flush: "sync" },
);
function validateManual() {
  if (!addForm.value.host.trim()) return "地址不能为空";
  if (!validPort(addForm.value.port)) return "端口需为 1-65535 的整数";
  if (!addForm.value.apiKey.trim()) return "API Key 不能为空";
}
const manualIdentity = () =>
  JSON.stringify([
    addForm.value.host.trim(),
    addForm.value.port,
    addForm.value.apiKey.trim(),
  ]);
async function runTestOnly() {
  const error = validateManual();
  if (error) {
    msg.value = { type: "fail", text: error };
    return;
  }
  const identity = manualIdentity(),
    revision = manualRevision,
    task = begin();
  testing.value = true;
  testOk.value = false;
  msg.value = null;
  try {
    await request(task, "/api/servers/test", {
      host: addForm.value.host.trim(),
      port: addForm.value.port,
      token: addForm.value.apiKey.trim(),
    });
    if (identity !== manualIdentity() || revision !== manualRevision) return;
    testOk.value = true;
    msg.value = { type: "ok", text: "连接成功，可添加该服务器" };
  } catch (error) {
    if (current(task) && revision === manualRevision)
      msg.value = { type: "fail", text: error.message };
  } finally {
    if (current(task)) testing.value = false;
    finish(task);
  }
}
async function runAdd() {
  if (!testOk.value || validateManual() || active.value) return;
  const task = begin();
  adding.value = true;
  try {
    const result = await waitReady(task, {
      name: addForm.value.name.trim() || addForm.value.host.trim(),
      host: addForm.value.host.trim(),
      port: addForm.value.port,
      apiKey: addForm.value.apiKey.trim(),
      note: addForm.value.note.trim(),
    }, text => { msg.value = { type: "ok", text }; });
    await finishAdd(task, {
      id: result.serverId, name: result.name || addForm.value.name.trim() || addForm.value.host.trim(),
      host: addForm.value.host.trim(), port: Number(addForm.value.port), hasToken: true,
      }, result);
  } catch (error) {
    if (current(task)) msg.value = { type: "fail", text: error.message };
  } finally {
    if (current(task)) adding.value = false;
    finish(task);
  }
}
async function startLocalScan() {
  if (scanMode.value === "port" && !validPort(probePort.value)) {
    localError.value = "端口需为 1-65535 的整数";
    localPhase.value = "error";
    return;
  }
  const task = begin();
  scanning.value = true;
  localError.value = "";
  probeResult.value = selectedInstance.value = autoReadResult.value = null;
  editablePath.value = "";
  localPhase.value = "probing";
  localRestartMessage.value = "";
  try {
    const query =
      scanMode.value === "name"
        ? `name=${encodeURIComponent(probeName.value.trim() || suggestedName.value)}`
        : `port=${encodeURIComponent(probePort.value.trim())}`;
    const result = await request(task, `/api/setup/probe?${query}`);
    if (!result.found)
      throw new Error(result.error || "未找到运行中的 TShock 服务器");
    probeResult.value = result;
    const first =
      result.mode === "port"
        ? result.processes?.[0]
        : result.instances?.length === 1
          ? result.instances[0]
          : null;
    const port = instancePort(first);
    if (port) localRestPort.value = String(port);
    if (result.mode === "port")
      editablePath.value = result.processes?.[0]?.path || "";
    localPhase.value = "found";
  } catch (error) {
    if (current(task)) {
      localPhase.value = "error";
      localError.value = error.message;
    }
  } finally {
    if (current(task)) scanning.value = false;
    finish(task);
  }
}
function selectLocalInstance(instance) {
  if (active.value) return;
  selectedInstance.value = instance;
  editablePath.value = instance.path || "";
  localError.value = "";
  // 用实例自己的 REST 端口（已在监听就原样复用），不要用它的游戏端口顶替
  const port = instancePort(instance);
  if (port) localRestPort.value = String(port);
}
function changeScanMode(mode) {
  if (active.value) return;
  scanMode.value = mode;
  probeResult.value = selectedInstance.value = autoReadResult.value = null;
  editablePath.value = "";
  localPhase.value = "idle";
  localError.value = "";
}
async function startLocalOneClick() {
  if (!editablePath.value.trim() || active.value) return;
  if (!validPort(localRestPort.value)) {
    localError.value = "REST 端口需为 1-65535 的整数";
    localPhase.value = "error";
    return;
  }
  const task = begin();
  localError.value = "";
  localPhase.value = "reading";
  try {
    autoReadResult.value = await request(task, "/api/setup/auto-read", {
      processPath: editablePath.value.trim(),
      pid: selectedInstance.value?.pid || probeResult.value?.processes?.[0]?.pid,
      restPort: Number(localRestPort.value),
      restPortConfirmed: restPortConfirmed(localInstance.value),
    });
    if (autoReadResult.value.restPort) localRestPort.value = String(autoReadResult.value.restPort);
    // 运行中的旧版接收端会由适配器先卸载、再装载宿主配套新版；只有替换没完成
    // （回执仍是别的 MVID，或替换直接失败）才要求重启一次。
    if (autoReadResult.value.receiverMismatch) {
      localRestartMessage.value = "";
      localPhase.value = "mismatch";
      return;
    }
    if (autoReadResult.value.warning) throw new Error(autoReadResult.value.warning);
    await verifyLocal(task);
  } catch (error) {
    if (current(task)) {
      // 命中"运行中 REST 已在监听端口 X"时把 X 填回输入框，让"使用此端口重试"直接复用
      const livePort = /现有 REST 已监听端口\s*(\d+)/.exec(
        error.message || autoReadResult.value?.hotload?.message || "",
      );
      if (livePort) localRestPort.value = livePort[1];
      localPhase.value = "error";
      localError.value = error.message;
    }
  } finally {
    finish(task);
  }
}
async function verifyLocal(task) {
    localPhase.value = "verifying";
    verifyAttempt.value = 0;
    while (current(task) && verifyAttempt.value < verifyMax) {
      verifyAttempt.value++;
      try {
        const result = await request(task, "/api/setup/auto-verify", {
          name: localName.value.trim(),
          host: autoReadResult.value.connectHost || "127.0.0.1",
          port: autoReadResult.value.restPort,
          apiKey: autoReadResult.value.tokenKey,
        });
        await finishAdd(task, {
          id: result.serverId,
          name: result.name || localName.value.trim() || "本机服务器",
          host: autoReadResult.value.connectHost || "127.0.0.1",
          port: autoReadResult.value.restPort,
          hasToken: true,
          }, result);
        return;
      } catch (error) {
        if (!current(task)) return;
        localError.value = error.message;
      }
      if (verifyAttempt.value < verifyMax)
        await new Promise((resolve) => {
          resumeRetry = resolve;
          retryTimer = setTimeout(() => {
            resumeRetry = null;
            resolve();
          }, 3000);
        });
    }
    if (current(task)) {
      localPhase.value = "error";
      localError.value = `就绪验证超时，服务器记录会保留，重试不会重复添加。${localError.value}`;
    }
}
async function restartLocal() {
  if (localRestarting.value || !autoReadResult.value?.restart?.available) return;
  const task = begin();
  localRestarting.value = true;
  localPhase.value = "restarting";
  localError.value = localRestartMessage.value = "";
  try {
    const result = await request(task, "/api/setup/local-restart", { restartId: autoReadResult.value.restart.id });
    autoReadResult.value = { ...autoReadResult.value, needsRestart: false, receiverMismatch: false, restart: { available: true, id: result.restartId } };
    localRestartMessage.value = result.message;
    localRestarting.value = false;
    await verifyLocal(task);
  } catch (error) {
    if (current(task)) { localPhase.value = "error"; localError.value = error.message; }
  } finally {
    if (current(task)) localRestarting.value = false;
    finish(task);
  }
}
async function retryLocal() {
  localError.value = "";
  if (
    autoReadResult.value &&
    (autoReadResult.value.receiverMismatch || !autoReadResult.value.warning)
  ) {
    const task = begin();
    try { await verifyLocal(task); } finally { finish(task); }
    return;
  }
  localPhase.value = probeResult.value ? "found" : "idle";
}
async function submitRemoteConfig() {
  if (!remoteConfigRaw.value.trim()) {
    remoteError.value = "请粘贴 tshock/config.json 的内容";
    return;
  }
  const raw = remoteConfigRaw.value,
    task = begin();
  remoteLoading.value = true;
  remoteError.value = "";
  remoteResult.value = null;
  remoteCopied.value = false;
  try {
    const result = await request(task, "/api/setup/auto-remote", {
      configRaw: raw,
    });
    if (remoteConfigRaw.value !== raw) return;
    remoteResult.value = result;
    remotePort.value = String(result.restPort);
  } catch (error) {
    fail(task, remoteError, error);
  } finally {
    if (current(task)) remoteLoading.value = false;
    finish(task);
  }
}
async function copyRemoteConfig() {
  try {
    await navigator.clipboard.writeText(remoteResult.value.modifiedRaw);
    if (!props.show) return;
    remoteCopied.value = true;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      remoteCopied.value = false;
    }, 2000);
  } catch {
    remoteError.value = "复制失败，请下载配置文件或允许浏览器访问剪贴板";
  }
}
function downloadRemoteConfig() {
  const url = URL.createObjectURL(
    new Blob([remoteResult.value.modifiedRaw], { type: "application/json" }),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "config.json";
  anchor.click();
  URL.revokeObjectURL(url);
}
async function verifyRemoteConnection() {
  if (!remoteResult.value || !remoteHost.value.trim() || active.value) return;
  if (!remoteReplaced.value) {
    remoteError.value = "请先确认已替换配置并重启 TShock";
    return;
  }
  if (!validPort(remotePort.value)) {
    remoteError.value = "端口需为 1-65535 的整数";
    return;
  }
  const task = begin();
  remoteVerifying.value = true;
  remoteError.value = "";
  try {
    const result = await waitReady(task, {
      name: remoteName.value.trim(),
      host: remoteHost.value.trim(),
      port: Number(remotePort.value),
      apiKey: remoteResult.value.tokenKey,
    }, text => { remoteError.value = text; });
    await finishAdd(task, {
      id: result.serverId,
      name: result.name || remoteName.value.trim() || remoteHost.value.trim(),
      host: remoteHost.value.trim(),
      port: Number(remotePort.value),
      hasToken: true,
      }, result);
  } catch (error) {
    fail(task, remoteError, error);
  } finally {
    if (current(task)) remoteVerifying.value = false;
    finish(task);
  }
}
async function finishAdd(task, server, result = {}) {
  if (!server?.id)
    throw new Error("添加结果缺少服务器编号，请刷新服务器列表确认");
  // Commit the successful write locally. The list owner verifies after the return
  // animation; neither the next step nor the animation waits on another GET.
    server = { ...server, baseReady: result.ready !== false, deploymentMessage: result.message || "",
      ...(lastRoute.value === "local" && autoReadResult.value?.restart?.available ? { localRestartId: autoReadResult.value.restart.id } : {}) };
    addedServer.value = server;
  view.value = "done";
  host.upsertServer(server);
  if (!props.deferSelection) host.selectServer(server.id);
  emit("created", server);
  if (!props.deferSelection)
    host.refreshServers().catch((error) => {
      host.state.notice = `服务器已添加，后台核对暂未完成：${error.message}`;
    });
  if (current(task))
    emit("added", server, {
      warning: autoReadResult.value?.warning || "",
      deferReturn: true,
    });
}
function keydown(event) {
  if (!props.show) return;
  if (event.key === "Escape") {
    event.preventDefault();
    close();
  }
  if (event.key !== "Tab") return;
  const nodes = [
    ...dialog.value.querySelectorAll(
      'button:not(:disabled),input:not(:disabled),textarea:not(:disabled),[tabindex="0"]',
    ),
  ];
  const first = nodes[0],
    last = nodes.at(-1);
  if (
    event.shiftKey &&
    (document.activeElement === first ||
      document.activeElement === dialog.value)
  ) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first?.focus();
  }
}
watch(
  () => props.show,
  async (show) => {
    cancel();
    if (!show) {
      document.removeEventListener("keydown", keydown);
      previousFocus?.focus();
      return;
    }
    view.value = "choose";
    addedServer.value = null;
    addForm.value = { name: "", host: "", port: 7878, apiKey: "", note: "" };
    testing.value =
      adding.value =
      scanning.value =
      remoteLoading.value =
      remoteVerifying.value =
      testOk.value =
      remoteCopied.value =
        false;
    msg.value =
      probeResult.value =
      selectedInstance.value =
      autoReadResult.value =
      remoteResult.value =
        null;
    localPhase.value = "idle";
    localRestarting.value = false;
    localRestartMessage.value = "";
    remoteReplaced.value = false;
    scanMode.value = "name";
    probeName.value = suggestedName.value;
    probePort.value = "7777";
    verifyAttempt.value = 0;
    localName.value =
      editablePath.value =
      localError.value =
      remoteConfigRaw.value =
      remoteName.value =
      remoteHost.value =
      remotePort.value =
      remoteError.value =
        "";
    previousFocus = document.activeElement;
    document.addEventListener("keydown", keydown);
    await nextTick();
    dialog.value?.focus();
    emit("ready", previewDock.value);
    emit("progress", progress.value);
    const id = generation;
    try {
      const result = await host.api("/api/setup/platform");
      if (props.show && id === generation && result.suggestedName) {
        suggestedName.value = result.suggestedName;
        if (view.value === "choose") probeName.value = result.suggestedName;
      }
    } catch {
      /* Manual mode remains available without the init plugin. */
    }
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  host.leaveGuards?.delete(restartGuard);
  cancel();
  document.removeEventListener("keydown", keydown);
  previousFocus?.focus();
});
</script>
<template>
  <Teleport to="#tsweb-overlays">
    <div v-if="show" class="modal-mask" @click.self="close">
      <div
        ref="dialog"
        class="modal"
        role="dialog"
        aria-modal="true"
        aria-label="添加服务器"
        tabindex="-1"
      >
        <header class="wizard-header">
          <div class="wizard-headline">
            <h2>添加服务器</h2>
            <p class="wizard-headline-sub">
              <span class="wizard-step-chip">
                {{ Math.min(progress.step + 1, progress.labels.length) }} /
                {{ progress.labels.length }}
              </span>
              <span>{{ progress.labels[Math.min(progress.step, progress.labels.length - 1)] }}</span>
            </p>
          </div>
          <button
            v-if="view !== 'done'"
            type="button"
            class="wizard-close"
            aria-label="关闭"
            title="关闭"
            :disabled="localRestarting"
            @click="close"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        </header>
        <div class="wizard-layout">
          <div
            class="wizard-preview"
            :style="colours"
            role="complementary"
            aria-label="连接进度"
          >
            <span class="preview-title">连接预览</span>
            <span
              ref="previewDock"
              class="wizard-preview-dock"
              aria-hidden="true"
            />
            <ol class="wizard-steps">
              <li
                v-for="(label, index) in progress.labels"
                :key="index"
                :class="{
                  current: index === progress.step,
                  complete: index < progress.step || progress.connected,
                }"
                :aria-current="index === progress.step ? 'step' : undefined"
              >
                <span class="wizard-step-number" aria-hidden="true">{{
                  index < progress.step || progress.connected ? "✓" : index + 1
                }}</span>
                <Transition name="copy" mode="out-in"
                  ><span :key="label">{{ label }}</span></Transition
                >
              </li>
            </ol>
            <Transition name="copy" mode="out-in"
              ><p :key="progress.caption" class="preview-caption" role="status">
                {{ progress.caption }}
              </p></Transition
            >
          </div>
          <div class="wizard-body">
            <Transition name="fade" mode="out-in">
              <div
                :key="view"
                class="view"
                :class="{ 'manual-view': view === 'manual' }"
              >
                <div class="view-head">
                  <Transition name="copy" mode="out-in"
                    ><h3 :key="phaseTitle" class="phase-title">
                      {{ phaseTitle }}
                    </h3></Transition
                  >
                  <p v-if="viewHint" class="view-hint">{{ viewHint }}</p>
                </div>
                <!-- ════ 视图 1：方式选择 ════ -->
                <div v-if="view === 'choose'" class="view-body">
                  <div class="mode-list">
                    <button
                      type="button"
                      class="mode-card"
                      @click="view = 'manual'"
                    >
                      <div class="mode-title">手动填写</div>
                      <div class="mode-desc">
                        手动输入服务器地址、REST 端口和 API 密钥
                      </div></button
                    ><button
                      type="button"
                      class="mode-card"
                      @click="view = 'local'"
                    >
                      <div class="mode-title">自动 · 本机</div>
                      <div class="mode-desc">
                        扫描本机 TShock 进程，一键修改配置并接入
                      </div>
                      <span class="mode-tag">推荐</span></button
                    ><button
                      type="button"
                      class="mode-card"
                      @click="view = 'remote'"
                    >
                      <div class="mode-title">自动 · 远程</div>
                      <div class="mode-desc">
                        粘贴远程 config.json，自动生成配置并验证
                      </div>
                    </button>
                  </div>
                </div>

                <!-- ════ 视图 2：手动 ════ -->
                <div v-else-if="view === 'manual'" class="view-body">
                  <div class="form-row">
                    <label :for="formId + '-field-1'"
                      >名称（留空则使用地址）</label
                    >
                    <input
                      :id="formId + '-field-1'"
                      v-model="addForm.name"
                      placeholder="如：主服"
                    />
                  </div>
                  <div class="form-row">
                    <label :for="formId + '-field-2'"
                      >地址 <span class="req">*</span></label
                    >
                    <input
                      :id="formId + '-field-2'"
                      v-model="addForm.host"
                      placeholder="127.0.0.1"
                    />
                  </div>
                  <div class="form-row">
                    <label :for="formId + '-field-3'"
                      >REST 端口 <span class="req">*</span></label
                    >
                    <input
                      :id="formId + '-field-3'"
                      v-model.number="addForm.port"
                      type="number"
                      min="1"
                      max="65535"
                      placeholder="7878"
                    />
                  </div>
                  <div class="form-row">
                    <label :for="formId + '-field-4'"
                      >API Key <span class="req">*</span></label
                    >
                    <input
                      :id="formId + '-field-4'"
                      v-model="addForm.apiKey"
                      type="password"
                      autocomplete="new-password"
                      placeholder="TShock REST API 密钥"
                    />
                  </div>
                  <div class="form-row">
                    <label :for="formId + '-field-5'">备注</label>
                    <input
                      :id="formId + '-field-5'"
                      v-model="addForm.note"
                      placeholder="可选"
                    />
                  </div>
                  <div
                    v-if="msg"
                    role="status"
                    class="result"
                    :class="msg.type === 'ok' ? 'ok' : 'fail'"
                  >
                    {{ msg.text }}
                  </div>
                </div>

                <!-- ════ 视图 2：自动 · 本机 ════ -->
                <div v-else-if="view === 'local'" class="view-body">
                  <!-- 步骤 1：检测进程 -->
                  <div class="step">
                    <div class="step-head">
                      <span
                        class="step-dot"
                        :class="{
                          done:
                            localPhase === 'found' ||
                            localPhase === 'reading' ||
                            localPhase === 'verifying',
                          active: localPhase === 'probing',
                        }"
                        >1</span
                      >
                      <span class="step-title">检测进程</span>
                    </div>

                    <!-- 扫描方式：按程序名（默认）/ 按端口（可选） -->
                    <div class="scan-tabs">
                      <button
                        class="scan-tab"
                        :class="{ active: scanMode === 'name' }"
                        @click="changeScanMode('name')"
                        :disabled="active"
                      >
                        按程序名
                      </button>
                      <button
                        class="scan-tab"
                        :class="{ active: scanMode === 'port' }"
                        @click="changeScanMode('port')"
                        :disabled="active"
                      >
                        按端口
                      </button>
                    </div>

                    <!-- 输入区：程序名 -->
                    <div v-if="scanMode === 'name'" class="probe-bar">
                      <input
                        v-model="probeName"
                        aria-label="程序名"
                        class="form-input"
                        placeholder="TShock.Server.exe"
                      />
                      <button
                        class="btn primary"
                        :disabled="active"
                        @click="startLocalScan"
                      >
                        {{ scanning ? "扫描中..." : "扫描" }}
                      </button>
                    </div>
                    <!-- 输入区：端口 -->
                    <div v-else class="probe-bar">
                      <input
                        v-model="probePort"
                        aria-label="游戏端口"
                        class="form-input"
                        placeholder="游戏端口"
                      />
                      <button
                        class="btn primary"
                        :disabled="active"
                        @click="startLocalScan"
                      >
                        {{ scanning ? "扫描中..." : "扫描" }}
                      </button>
                    </div>
                    <div v-if="localPhase === 'probing'" class="step-status">
                      {{
                        scanMode === "name"
                          ? `正在扫描进程 ${probeName || "TShock.Server.exe"} ...`
                          : `正在扫描端口 ${probePort} ...`
                      }}
                    </div>

                    <!-- 程序名模式：实例列表（点击选择要接入的服务器） -->
                    <div
                      v-if="
                        scanMode === 'name' &&
                        probeResult?.instances?.length &&
                        (localPhase === 'found' ||
                          localPhase === 'reading' ||
                          localPhase === 'verifying' ||
                          localPhase === 'error')
                      "
                      class="inst-list"
                    >
                      <div
                        v-for="inst in probeResult.instances"
                        :key="inst.pid"
                        class="inst-card"
                        role="button"
                        :tabindex="active ? -1 : 0"
                        :aria-pressed="selectedInstance?.pid === inst.pid"
                        @keydown.enter="selectLocalInstance(inst)"
                        @keydown.space.prevent="selectLocalInstance(inst)"
                        :class="{
                          selected: selectedInstance?.pid === inst.pid,
                        }"
                        @click="selectLocalInstance(inst)"
                      >
                        <div class="inst-row">
                          <span class="inst-pid">PID {{ inst.pid }}</span>
                          <span class="inst-ports"
                            >监听
                            {{
                              inst.ports?.length ? inst.ports.join(" / ") : "无"
                            }}</span
                          >
                        </div>
                        <div class="inst-path">{{ inst.path }}</div>
                        <div class="inst-row">
                          <span v-if="inst.restPort" class="inst-ports">
                            REST {{ inst.restPort
                            }}{{
                              inst.restConflict
                                ? "（被占用）"
                                : inst.restListening
                                  ? "（已监听，复用）"
                                  : "（按配置开启）"
                            }}
                          </span>
                          <span v-if="inst.receiver?.copies > 1" class="inst-ports"
                            >接收端多份</span
                          >
                          <span
                            v-else-if="inst.receiver && inst.receiver.matches === false"
                            class="inst-ports"
                            >接收端版本不一致</span
                          >
                          <span
                            v-else-if="inst.receiver && !inst.receiver.copies"
                            class="inst-ports"
                            >接收端未安装</span
                          >
                        </div>
                      </div>
                      <div class="proc-note">
                        点击选择要接入的服务器实例（路径可在下一步修改）
                      </div>
                    </div>

                    <!-- 名称模式：已选实例的路径可编辑 -->
                    <div
                      v-if="scanMode === 'name' && selectedInstance"
                      class="proc-card selected-path"
                    >
                      <div class="proc-row">
                        <span class="proc-label">已选路径</span>
                        <input
                          v-model="editablePath"
                          aria-label="进程路径"
                          class="path-input"
                          :disabled="localPhase !== 'found'"
                        />
                      </div>
                      <div class="proc-note">路径可修改</div>
                    </div>

                    <!-- 端口模式：进程卡片 -->
                    <div
                      v-if="
                        scanMode === 'port' &&
                        probeResult?.processes?.length &&
                        (localPhase === 'found' ||
                          localPhase === 'reading' ||
                          localPhase === 'verifying' ||
                          localPhase === 'error')
                      "
                      class="proc-card"
                    >
                      <div class="proc-row">
                        <span class="proc-label">PID</span>
                        <code class="proc-pid">{{
                          probeResult.processes[0].pid
                        }}</code>
                        <span class="proc-label">路径</span>
                        <input
                          v-model="editablePath"
                          aria-label="进程路径"
                          class="path-input"
                          :disabled="localPhase !== 'found'"
                        />
                      </div>
                      <div class="proc-actions">
                        <span class="proc-note">进程路径可修改</span>
                        <button
                          v-if="localPhase === 'found'"
                          class="btn ghost mini"
                          :disabled="active"
                          @click="startLocalScan"
                        >
                          重新扫描
                        </button>
                      </div>
                    </div>
                  </div>

                  <!-- 步骤 2：一键配置 -->
                  <div v-if="localPhase === 'found'" class="step">
                    <div class="step-head">
                      <span class="step-dot">2</span>
                      <span class="step-title">一键配置</span>
                    </div>
                    <div class="form-row">
                      <label :for="formId + '-field-6'"
                        >服务器名称（留空自动生成）</label
                      >
                      <input
                        :id="formId + '-field-6'"
                        v-model="localName"
                        placeholder="如：本机主服"
                      />
                    </div>
                    <div class="form-row">
                      <label :for="formId + '-field-rest-port'">REST 端口</label>
                      <div class="port-input-with-action">
                        <input :id="formId + '-field-rest-port'" v-model="localRestPort" inputmode="numeric" placeholder="7878" />
                      </div>
                      <small class="field-help">{{ localPortNote }}</small>
                      <small v-if="localReceiverNote" class="field-help">{{
                        localReceiverNote
                      }}</small>
                    </div>
                  </div>

                  <!-- 步骤 3：等待重启验证 -->
                  <div
                    v-if="
                      localPhase === 'reading' || localPhase === 'verifying' || localPhase === 'restarting' || localPhase === 'mismatch'
                    "
                    class="step"
                  >
                    <div class="step-head">
                      <span
                        class="step-dot"
                        :class="{ active: localPhase === 'verifying' }"
                        >3</span
                      >
                      <span class="step-title">验证运行状态</span>
                    </div>
                    <div class="proc-list">
                      <div v-if="autoReadResult?.receiverMismatch" class="proc-line" role="status">
                        {{ autoReadResult.warning }}
                      </div>
                      <div v-else-if="autoReadResult" class="proc-line done">
                        {{ autoReadResult.hotload ? autoReadResult.hotload.message : autoReadResult.needsRestart ? (autoReadResult.restart?.available ? "配置或接收端已更新，请点击下方按钮保存世界并重启；随后自动下发 Base，无需再次重启" : "配置或接收端已更新，请在原游戏服窗口保存世界并重启，随后面板会继续验证") : "配置与接收端文件一致，正在验证运行版本并热加载 Base" }}
                      </div>
                      <div v-if="autoReadResult?.copyNote?.backup" class="proc-line done">
                        旧接收端已移出扫描目录，备份：{{ autoReadResult.copyNote.backup }}
                      </div>
                      <div v-if="autoReadResult?.replaced" class="proc-line done" role="status">
                        {{ autoReadResult.replaceNote }}
                      </div>
                      <!-- 端口说明：自动复用运行中监听端口、或运行端口不等于配置端口时，要讲清楚用的哪个、改没改配置 -->
                      <div v-if="autoReadResult?.note" class="proc-line done" role="status">
                        {{ autoReadResult.note }}
                      </div>
                      <div v-if="localError" class="proc-line" role="status">{{ localError }}</div>
                      <div
                        v-if="autoReadResult?.warning && !autoReadResult.receiverMismatch"
                        class="result fail"
                        role="alert"
                      >
                        {{ autoReadResult.warning }}
                      </div>
                      <!-- 端口兜底：只在"自动复用也没成"时才出现（文案里已是人话，这里两种说法都要认） -->
                      <div v-if="autoReadResult?.hotload?.phase === 'activation-failed' && /端口 .*占用|现有 REST 已监听端口|已在监听端口/.test(autoReadResult.hotload.message || '')" class="port-recovery">
                        <label :for="formId + '-retry-rest-port'">换一个 REST 端口</label>
                        <div class="port-input-with-action">
                          <input :id="formId + '-retry-rest-port'" v-model="localRestPort" inputmode="numeric" />
                        </div>
                        <button type="button" class="btn primary" :disabled="active" @click="startLocalOneClick">使用此端口重试</button>
                      </div>
                      <div
                        v-if="localPhase !== 'mismatch'"
                        class="proc-line"
                        :class="{ active: localPhase === 'verifying' }"
                      >
                        {{
                          localPhase === "restarting"
                            ? "正在重启所选实例；运行中的世界会先保存，最多等待 120 秒…"
                            : localPhase === "verifying"
                            ? `验证接收端与基础插件（第 ${verifyAttempt}/${verifyMax} 次）...`
                            : "正在核验所选进程、同步授权并热接入 Host；不会重启游戏服..."
                        }}
                      </div>
                    </div>
                  </div>

                  <div
                    v-if="autoReadResult && (autoReadResult.receiverMismatch || !autoReadResult.warning)"
                    class="local-restart-panel"
                  >
                    <p v-if="localRestartMessage" class="tip" role="status">{{ localRestartMessage }}</p>
                    <template v-if="autoReadResult.restart?.available && (autoReadResult.needsRestart || localRestarting)">
                      <p class="tip">仅在确需重启时使用：向独立控制台发送保存退出命令，按原参数与原工作目录启动。共享控制台或选世界界面请使用原启动器，面板不会强制结束进程。</p>
                      <button type="button" class="btn primary local-restart-button" :disabled="localRestarting" @click="restartLocal">{{ localRestarting ? '正在保存并重启…' : '一键重启游戏服' }}</button>
                    </template>
                    <p v-else-if="autoReadResult.needsRestart" class="tip">{{ autoReadResult.restart?.reason || '请在游戏服原窗口保存世界并重启，随后面板会继续验证。' }}</p>
                    <div v-if="autoReadResult.needsRestart" class="btn-row">
                      <button
                        v-if="autoReadResult.receiverMismatch"
                        type="button"
                        class="btn ghost"
                        :disabled="active"
                        @click="retryLocal"
                      >
                        我已重启，继续验证
                      </button>
                      <button
                        type="button"
                        class="btn ghost"
                        :disabled="active"
                        @click="startLocalScan"
                      >
                        重新扫描
                      </button>
                    </div>
                  </div>

                  <div v-if="localPhase === 'error'" class="result fail">
                    {{ localError }}
                  </div>
                  <div v-if="localPhase === 'error'" class="btn-row">
                    <button class="btn primary" @click="retryLocal">
                      重试
                    </button>
                  </div>
                </div>

                <!-- ════ 视图 2：自动 · 远程 ════ -->
                <div v-else-if="view === 'remote'" class="view-body">
                  <!-- 步骤 1：粘贴配置 -->
                  <div class="step">
                    <div class="step-head">
                      <span
                        class="step-dot"
                        :class="{ done: remoteResult?.success }"
                        >1</span
                      >
                      <span class="step-title">粘贴远程配置文件</span>
                    </div>
                    <textarea
                      v-model="remoteConfigRaw"
                      aria-label="远程配置文件"
                      class="form-textarea"
                      rows="6"
                      placeholder="将远程 tshock/config.json 的完整内容粘贴到这里..."
                    ></textarea>
                    <button
                      class="btn primary"
                      :disabled="active"
                      @click="submitRemoteConfig"
                    >
                      {{ remoteLoading ? "解析中..." : "解析并修改" }}
                    </button>
                  </div>

                  <!-- 步骤 2：配置信息 + 验证（解析成功后展开） -->
                  <Transition name="slide">
                    <div v-if="remoteResult?.success" class="step">
                      <div class="step-head">
                        <span class="step-dot">2</span>
                        <span class="step-title">验证连接</span>
                      </div>
                      <div class="info-card">
                        <div class="info-item">
                          <span class="info-label">REST 端口</span>
                          <span class="info-value mono">{{
                            remoteResult.restPort
                          }}</span>
                        </div>
                        <div class="info-item">
                          <span class="info-label">API Key</span>
                          <span class="info-value mono">{{
                            remoteResult.tokenKey
                          }}</span>
                        </div>
                      </div>
                      <div class="btn-row">
                        <button class="btn ghost" @click="copyRemoteConfig">
                          {{ remoteCopied ? "已复制" : "复制到剪贴板" }}
                        </button>
                        <button class="btn ghost" @click="downloadRemoteConfig">
                          下载 config.json
                        </button>
                      </div>
                      <div class="tip">
                        将配置覆盖到远程服务器，使用宿主 resources/TsWebHost.dll 替换接收端，移出 ServerPlugins 中旧的重命名副本，然后保存世界并重启一次 TShock
                        后再验证
                      </div>
                      <label class="remote-replaced"
                        ><input
                          v-model="remoteReplaced"
                          type="checkbox"
                          :disabled="active"
                        />我已替换远程配置，并重启 TShock</label
                      >
                      <div class="form-row">
                        <label :for="formId + '-field-7'"
                          >服务器名称（留空自动生成）</label
                        >
                        <input
                          :id="formId + '-field-7'"
                          v-model="remoteName"
                          type="text"
                          placeholder="如：远程主服"
                        />
                      </div>
                      <div class="form-row">
                        <label :for="formId + '-field-8'"
                          >远程 IP / 域名 <span class="req">*</span></label
                        >
                        <input
                          :id="formId + '-field-8'"
                          v-model="remoteHost"
                          type="text"
                          placeholder="192.168.1.100"
                        />
                      </div>
                      <div class="form-row">
                        <label :for="formId + '-field-9'">REST 端口</label>
                        <input
                          :id="formId + '-field-9'"
                          v-model="remotePort"
                          type="text"
                          :placeholder="String(remoteResult.restPort)"
                        />
                      </div>
                    </div>
                  </Transition>

                  <div v-if="remoteError" role="alert" class="result fail">
                    {{ remoteError }}
                  </div>
                </div>

                <!-- ════ 视图 3：完成 ════ -->
                <div v-else-if="view === 'done'" class="view-body done-body">
                  <div class="done-icon">
                    <svg
                      width="48"
                      height="48"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                    >
                      <circle cx="12" cy="12" r="10" />
                      <path d="m7 12 3 3 7-7" />
                    </svg>
                  </div>
                  <p class="done-text">
                    服务器「{{ addedServer?.name }}」已添加成功
                  </p>
                  <p class="done-sub">
                    {{
                        addedServer?.baseReady === false
                          ? addedServer.deploymentMessage
                          : host.state.serverId === addedServer?.id
                        ? "已自动切换为当前服务器"
                        : "可在服务器管理页选择该服务器"
                    }}
                  </p>
                  <p
                    v-if="autoReadResult?.warning"
                    class="result fail"
                    role="alert"
                  >
                    {{ autoReadResult.warning }}
                  </p>
                </div>
              </div>
            </Transition>
          </div>
        </div>
        <footer class="wizard-footer">
          <Transition name="copy" mode="out-in"
            ><span :key="progress.caption" class="wizard-footer-status">{{
              progress.caption
            }}</span></Transition
          >
          <div class="wizard-actions">
            <button
              v-if="view !== 'choose' && view !== 'done'"
              class="btn ghost back-btn"
              :disabled="localRestarting"
              @click="back"
            >
              ← 返回
            </button>
            <button
              v-if="view !== 'done'"
              class="btn ghost"
              :disabled="localRestarting"
              @click="close"
            >
              取消
            </button>
            <button
              v-if="view === 'manual'"
              class="btn ghost"
              :disabled="active"
              @click="runTestOnly"
            >
              {{ testing ? "测试中..." : "仅测试连接" }}
            </button>
            <button
              v-if="view === 'manual'"
              class="btn primary"
              :disabled="!testOk || active"
              @click="runAdd"
            >
              {{ adding ? "添加中..." : "添加服务器" }}
            </button>
            <button
              v-else-if="view === 'local'"
              class="btn primary"
              :disabled="
                !editablePath.trim() ||
                (scanMode === 'name' && !selectedInstance) ||
                active
              "
              @click="startLocalOneClick"
            >
              热接入并添加
            </button>
            <button
              v-else-if="view === 'remote'"
              class="btn primary"
              :disabled="active || !remoteHost.trim() || !remoteReplaced"
              @click="verifyRemoteConnection"
            >
              {{ remoteVerifying ? "验证中..." : "验证并添加" }}
            </button>
            <button v-else-if="view === 'done'" class="btn primary" @click="close">
              完成
            </button>
          </div>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.modal-mask {
  position: fixed;
  inset: 0;
  z-index: 200;
  background: rgba(0, 0, 0, 0.55);
  display: flex;
  align-items: center;
  justify-content: center;
  backdrop-filter: blur(3px);
}
.modal {
  background: var(--bg-card);
  border-radius: 16px;
  width: 500px;
  max-width: 92vw;
  max-height: 88vh;
  overflow: auto;
  box-shadow: var(--shadow-lg);
}
.view {
  padding: 18px 24px 22px;
}

/* 头部 */
.view-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 6px;
}
.view-head h3 {
  margin: 0;
  flex: 1;
  text-align: center;
  color: var(--text-primary);
  font-size: 1.02rem;
}
.back-btn {
  border: none;
  background: none;
  color: var(--text-muted);
  font-size: 0.85rem;
  cursor: pointer;
  padding: 4px 2px;
  flex-shrink: 0;
}
.back-btn:hover {
  color: var(--accent-primary);
}
.icon-btn {
  border: none;
  background: none;
  color: var(--text-muted);
  font-size: 1.05rem;
  cursor: pointer;
  padding: 4px 6px;
  flex-shrink: 0;
}
.icon-btn:hover {
  color: var(--text-primary);
}
.text-btn {
  border: none;
  background: none;
  color: var(--text-muted);
  font-size: 0.85rem;
  cursor: pointer;
  padding: 6px 14px;
}
.text-btn:hover {
  color: var(--accent-primary);
}

.hint {
  margin: 2px 0 14px;
  font-size: 0.82rem;
  color: var(--text-muted);
}
.req {
  color: #ef4444;
}

/* 方式选择 */
.mode-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.mode-card {
  text-align: left;
  width: 100%;
  position: relative;
  background: var(--bg-tertiary);
  border: 1.5px solid var(--border-color);
  border-radius: 12px;
  padding: 14px 16px;
  cursor: pointer;
  transition: all 0.2s ease;
}
.mode-card:hover {
  border-color: var(--accent-primary);
  background: var(--bg-hover);
  transform: translateY(-1px);
  box-shadow: 0 4px 14px rgba(99, 102, 241, 0.12);
}
.mode-title {
  font-size: 0.95rem;
  font-weight: 700;
  color: var(--text-primary);
  margin-bottom: 4px;
}
.mode-desc {
  font-size: 0.8rem;
  color: var(--text-muted);
  line-height: 1.5;
}
.mode-tag {
  position: absolute;
  top: -8px;
  right: 14px;
  background: linear-gradient(135deg, #6366f1, #4f46e5);
  color: #fff;
  font-size: 0.68rem;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 8px;
}
.view-foot {
  display: flex;
  justify-content: flex-end;
  margin-top: 14px;
}

/* 步骤 */
.step {
  margin-top: 14px;
}
.step-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.step-dot {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 0.72rem;
  font-weight: 700;
  background: var(--bg-tertiary);
  color: var(--text-muted);
  border: 1.5px solid var(--border-color);
}
.step-dot.active {
  background: var(--accent-primary);
  border-color: var(--accent-primary);
  color: #fff;
  box-shadow: 0 0 0 4px rgba(99, 102, 241, 0.15);
}
.step-dot.done {
  background: #22c55e;
  border-color: #22c55e;
  color: #fff;
}
.step-title {
  font-size: 0.88rem;
  font-weight: 600;
  color: var(--text-primary);
}
.step-status {
  font-size: 0.82rem;
  color: var(--text-muted);
}

/* 表单 */
.scan-tabs {
  display: flex;
  gap: 4px;
  margin-bottom: 10px;
  background: var(--bg-tertiary);
  border-radius: 8px;
  padding: 3px;
}
.scan-tab {
  flex: 1;
  border: none;
  background: transparent;
  color: var(--text-muted);
  padding: 5px 0;
  border-radius: 6px;
  font-size: 0.8rem;
  cursor: pointer;
  transition: all 0.18s ease;
}
.scan-tab.active {
  background: var(--accent-primary);
  color: #fff;
}

/* 名称模式：实例列表 */
.inst-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 10px;
}
.inst-card {
  border: 1.5px solid var(--border-color);
  border-radius: 10px;
  padding: 10px 12px;
  background: var(--bg-tertiary);
  cursor: pointer;
  transition: all 0.18s ease;
}
.inst-card:hover {
  border-color: var(--accent-primary);
}
.inst-card.selected {
  border-color: var(--accent-primary);
  background: rgba(99, 102, 241, 0.08);
  box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.15);
}
.inst-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 5px;
}
.inst-pid {
  font-size: 0.8rem;
  font-weight: 700;
  color: var(--accent-primary);
  background: rgba(99, 102, 241, 0.12);
  padding: 1px 8px;
  border-radius: 6px;
}
.inst-ports {
  font-size: 0.76rem;
  color: #22c55e;
}
.inst-path {
  font-size: 0.78rem;
  color: var(--text-muted);
  font-family: monospace;
  word-break: break-all;
}
.selected-path {
  margin-top: 8px;
}

.form-row {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-bottom: 11px;
}
.form-row label {
  display: block;
  font-size: 0.82rem;
  color: var(--text-muted);
}
.form-row input,
.form-row select,
.form-input {
  background: var(--bg-tertiary);
  border: 1px solid var(--border-color);
  color: var(--text-primary);
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 0.9rem;
}
.form-row input:focus,
.form-row select:focus,
.form-input:focus {
  outline: none;
  border-color: var(--accent-primary);
}
.form-input {
  flex: 1;
}
.port-input-with-action {
  display: flex;
  gap: 8px;
  align-items: center;
}
.port-input-with-action input { flex: 1; min-width: 0; }
.field-help { color: var(--text-muted); font-size: 0.78rem; }
.port-recovery {
  display: grid;
  gap: 8px;
  margin: 10px 0;
  padding: 12px;
  border: 1px solid color-mix(in srgb, var(--accent-primary) 35%, var(--border-color));
  border-radius: 10px;
  background: color-mix(in srgb, var(--accent-primary) 8%, transparent);
}
.form-textarea {
  width: 100%;
  box-sizing: border-box;
  background: var(--bg-tertiary);
  border: 1px solid var(--border-color);
  color: var(--text-primary);
  padding: 10px;
  border-radius: 8px;
  font-size: 0.84rem;
  font-family: monospace;
  resize: vertical;
  margin-bottom: 10px;
}
.form-textarea:focus {
  outline: none;
  border-color: var(--accent-primary);
}

/* 按钮 */
.btn-row {
  display: flex;
  gap: 10px;
  margin-top: 14px;
}
.btn {
  border: none;
  border-radius: 8px;
  cursor: pointer;
  padding: 8px 16px;
  font-size: 0.88rem;
  font-weight: 600;
  transition: all 0.2s ease;
}
.btn.primary {
  background: linear-gradient(135deg, var(--accent-primary), #4f46e5);
  color: #fff;
  box-shadow: 0 2px 8px rgba(99, 102, 241, 0.25);
}
.btn.primary:hover {
  opacity: 0.92;
}
.btn.primary:disabled {
  opacity: 0.45;
  cursor: not-allowed;
  box-shadow: none;
}
.btn.ghost {
  background: transparent;
  border: 1px solid var(--accent-primary);
  color: var(--accent-primary);
}
.btn.ghost:hover {
  background: rgba(99, 102, 241, 0.1);
}
.btn.ghost:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.btn.mini {
  padding: 5px 10px;
  font-size: 0.78rem;
}
.btn.wide {
  width: 100%;
  padding: 10px;
}

/* 提示条 */
.result {
  padding: 10px 12px;
  border-radius: 8px;
  font-size: 0.86rem;
  margin-top: 12px;
}
.result.ok {
  background: rgba(34, 197, 94, 0.12);
  color: #22c55e;
}
.result.fail {
  background: rgba(239, 68, 68, 0.12);
  color: #ef4444;
}
.tip {
  margin: 10px 0;
  padding: 8px 12px;
  border-radius: 8px;
  font-size: 0.8rem;
  background: rgba(99, 102, 241, 0.1);
  color: var(--accent-primary);
  line-height: 1.5;
}

/* 本机：进程卡片 */
.probe-bar {
  display: flex;
  gap: 8px;
}
.proc-card {
  border: 1px solid var(--border-color);
  border-radius: 10px;
  padding: 10px 12px;
  background: var(--bg-tertiary);
  margin-top: 8px;
}
.proc-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.proc-label {
  font-size: 0.76rem;
  color: var(--text-muted);
}
.proc-pid {
  font-size: 0.86rem;
  color: var(--accent-primary);
  background: rgba(99, 102, 241, 0.12);
  padding: 1px 7px;
  border-radius: 6px;
}
.path-input {
  flex: 1;
  min-width: 160px;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  color: var(--text-primary);
  padding: 6px 8px;
  border-radius: 6px;
  font-size: 0.82rem;
  font-family: monospace;
}
.path-input:focus {
  outline: none;
  border-color: var(--accent-primary);
}
.path-input:disabled {
  opacity: 0.75;
}
.proc-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 8px;
}
.proc-note {
  font-size: 0.74rem;
  color: var(--text-muted);
}
.proc-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.proc-line {
  font-size: 0.82rem;
  color: var(--text-muted);
  padding-left: 4px;
}
.proc-line.done {
  color: #22c55e;
}
.proc-line.active {
  color: var(--accent-primary);
}

/* 远程：信息卡 */
.info-card {
  display: flex;
  gap: 24px;
  flex-wrap: wrap;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  padding: 10px 14px;
  background: var(--bg-tertiary);
  margin-bottom: 10px;
}
.info-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.info-label {
  font-size: 0.74rem;
  color: var(--text-muted);
}
.info-value {
  font-size: 0.9rem;
  color: var(--text-primary);
  font-weight: 600;
  word-break: break-all;
}
.info-value.mono {
  font-family: monospace;
}

/* 完成页 */
.done-body {
  text-align: center;
  padding: 26px 24px 22px;
}
.done-icon {
  font-size: 2.4rem;
  color: #22c55e;
  margin: 6px 0 10px;
}
.done-text {
  font-size: 1.02rem;
  color: var(--text-primary);
  font-weight: 600;
  margin: 0 0 6px;
}
.done-sub {
  font-size: 0.8rem;
  color: var(--text-muted);
  margin: 0 0 20px;
}

/* 过渡 */
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.15s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
.slide-enter-active {
  transition: all 0.25s ease;
}
.slide-enter-from {
  opacity: 0;
  transform: translateY(-6px);
}
.modal-mask {
  padding: 16px;
  background: color-mix(in srgb, var(--bg) 60%, transparent);
}
.modal {
  display: flex;
  flex-direction: column;
  position: relative;
  width: 840px;
  max-width: 100%;
  height: min(740px, calc(100dvh - 32px));
  max-height: none;
  overflow: hidden;
  border: 1px solid var(--border);
  background: var(--surface-solid);
  border-radius: 20px;
}
.wizard-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 86px;
  padding: 19px 25px;
  border-bottom: 1px solid var(--border);
  flex: none;
}
.wizard-header h2 {
  font-size: 18px;
  font-weight: 600;
  margin: 0;
}
.wizard-headline-sub {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 5px 0 0;
  font-size: 12px;
  color: var(--muted);
}
.wizard-step-chip {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 7px;
  border-radius: 9px;
  background: color-mix(in srgb, var(--accent) 14%, transparent);
  color: var(--accent);
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.02em;
}
.wizard-close {
  display: grid;
  place-items: center;
  flex: none;
  width: 34px;
  height: 34px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 9px;
  background: transparent;
  color: var(--muted);
}
.wizard-close svg {
  width: 17px;
  height: 17px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
}
.wizard-close:hover:not(:disabled) {
  border-color: var(--border);
  color: var(--text);
}
.wizard-header p {
  font-size: 12px;
  color: var(--muted);
  margin: 3px 0 0;
}
.wizard-layout {
  display: flex;
  flex: 1;
  min-height: 0;
}
.wizard-preview {
  position: relative;
  flex: 0 0 208px;
  min-width: 0;
  background: var(--surface-raised);
  border-right: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  padding: 20px 20px 22px;
  overflow: hidden;
}
.preview-title {
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.08em;
  color: var(--muted);
  text-transform: uppercase;
}
.wizard-preview-dock {
  position: absolute;
  left: 50%;
  bottom: -18px;
  width: 111px;
  height: 171px;
  margin-left: -55px;
  transform-origin: 50% 100%;
  transform: rotate(-3deg) scale(0.95);
  opacity: 0.35;
  pointer-events: none;
}
.wizard-steps {
  list-style: none;
  padding: 0;
  margin: 16px 0 0;
  display: grid;
  gap: 12px;
  position: relative;
  z-index: 1;
}
.wizard-steps li {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 22px;
  color: var(--muted);
  font-size: 12px;
  transition: color 0.3s;
}
.wizard-step-number {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  flex: none;
  border-radius: 50%;
  background: var(--surface-solid);
  font-size: 11px;
  transition:
    background 0.3s,
    color 0.3s;
}
.wizard-steps .current {
  color: var(--accent);
}
.wizard-steps .current .wizard-step-number {
  background: color-mix(in srgb, var(--accent) 15%, var(--surface-solid));
}
.wizard-steps .complete .wizard-step-number {
  color: var(--ok);
}
.preview-caption {
  margin: 16px 0 0;
  padding-top: 14px;
  border-top: 1px solid var(--border);
  color: var(--muted);
  font-size: 12px;
  line-height: 1.75;
  position: relative;
  z-index: 1;
}
.wizard-body {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
}
.view {
  padding: 0 26px 26px;
}
/* 小标题区：吸在滚动容器顶部，滚动长表单时不至于看不到"这一屏在做什么" */
.view-head {
  position: sticky;
  top: 0;
  z-index: 2;
  padding: 20px 0 14px;
  margin-bottom: 4px;
  background: var(--surface-solid);
}
.phase-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--text);
}
.view-hint {
  margin: 5px 0 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--muted);
}
.view-body {
  min-width: 0;
}
.manual-view > .view-body {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}
.manual-view .form-row {
  margin: 0;
  min-width: 0;
}
.manual-view .form-row:nth-child(5),
.manual-view .btn-row,
.manual-view .result {
  grid-column: 1 / -1;
}
.mode-list {
  gap: 12px;
}
.mode-card {
  padding: 18px;
  min-height: 96px;
  background: var(--surface-raised);
  border-color: transparent;
}
.mode-card:hover {
  transform: none;
  box-shadow: none;
  background: color-mix(in srgb, var(--accent) 10%, var(--surface-raised));
}
.mode-title {
  font-size: 14px;
  font-weight: 500;
}
.mode-desc {
  font-size: 12px;
}
.mode-tag {
  top: 12px;
  right: 12px;
  background: color-mix(in srgb, var(--ok) 14%, var(--surface-raised));
  color: var(--ok);
  font-weight: 500;
}
.view-foot {
  display: none;
}
.wizard-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex: none;
  min-height: 66px;
  padding: 13px 25px;
  border-top: 1px solid var(--border);
  background: var(--surface-solid);
}
.wizard-footer-status {
  font-size: 12px;
  color: var(--muted);
  min-width: 0;
  line-height: 1.6;
}
/* 动作区固定在底栏右侧：主操作永远在同一个位置，不再随视图散落 */
.wizard-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.wizard-actions .btn,
.wizard-actions .back-btn {
  min-height: 38px;
  padding: 0 16px;
}
.back-btn {
  border: 1px solid var(--border);
  background: transparent;
  color: var(--muted);
  border-radius: 8px;
  font-size: 13px;
}
.back-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}
.remote-replaced {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 12px 0 18px;
  color: var(--text);
  font-size: 12px;
}
.remote-replaced input {
  accent-color: var(--accent);
  flex: none;
  margin-top: 4px;
}
.done-body {
  text-align: left;
  padding: 30px 0;
}
.done-icon {
  margin-bottom: 20px;
}
.done-sub {
  margin-top: 10px;
}
.fade-enter-active,
.fade-leave-active {
  transition:
    opacity 0.2s ease,
    transform 0.26s cubic-bezier(0.22, 1, 0.36, 1);
}
.fade-enter-from {
  opacity: 0;
  transform: translateY(5px);
}
.fade-leave-to {
  opacity: 0;
  transform: translateY(-3px);
}
.copy-enter-active,
.copy-leave-active {
  transition:
    opacity 0.15s ease,
    transform 0.2s cubic-bezier(0.22, 1, 0.36, 1);
}
.copy-enter-from {
  opacity: 0;
  transform: translateY(4px);
}
.copy-leave-to {
  opacity: 0;
  transform: translateY(-3px);
}
@media (max-width: 600px) {
  .modal-mask {
    padding: 10px;
  }
  .modal {
    height: calc(100dvh - 20px);
    border-radius: 15px;
  }
  .wizard-header {
    min-height: 76px;
    padding: 15px 17px;
  }
  .wizard-layout {
    flex-direction: column;
  }
  .wizard-preview {
    flex: 0 0 auto;
    padding: 13px 17px 14px;
    border-right: 0;
    border-bottom: 1px solid var(--border);
  }
  .preview-title,
  .preview-caption {
    display: none;
  }
  .wizard-preview-dock {
    display: none;
  }
  .wizard-steps {
    position: static;
    margin: 0;
    grid-template-columns: 1fr 1fr;
    gap: 8px 10px;
  }
  .wizard-steps li {
    font-size: 11px;
    gap: 6px;
  }
  .wizard-step-number {
    width: 18px;
    height: 18px;
  }
  .view {
    padding: 0 17px 20px;
  }
  .view-head {
    padding: 15px 0 11px;
  }
  .manual-view > .view-body {
    grid-template-columns: 1fr;
    gap: 13px;
  }
  .phase-title {
    font-size: 15px;
  }
  .wizard-footer {
    flex-direction: column;
    align-items: stretch;
    gap: 9px;
    padding: 12px 17px;
  }
  .wizard-footer-status {
    font-size: 11px;
  }
  .wizard-actions {
    justify-content: stretch;
    gap: 8px;
  }
  .wizard-actions .btn,
  .wizard-actions .back-btn {
    flex: 1 1 auto;
    justify-content: center;
  }
  .form-row input,
  .form-textarea {
    font-size: 16px;
  }
  .btn-row {
    flex-wrap: wrap;
  }
}
@media (prefers-reduced-motion: reduce) {
  .fade-enter-active,
  .fade-leave-active,
  .slide-enter-active,
  .copy-enter-active,
  .copy-leave-active,
  .wizard-steps li,
  .wizard-step-number {
    transition: none;
  }
  .fade-enter-from,
  .fade-leave-to,
  .slide-enter-from,
  .copy-enter-from,
  .copy-leave-to {
    transform: none;
  }
}
</style>
