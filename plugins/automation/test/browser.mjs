// Drives the real panel in an isolated Chrome profile through DevTools pipes.
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { once } from "node:events";
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const cfg = JSON.parse(Buffer.concat(chunks));
const chrome = spawn(
  process.env.TSWEB_CHROME ||
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-proxy-server",
    "--disable-background-networking",
    "--remote-debugging-pipe",
    "--user-data-dir=" + cfg.profile,
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: true },
);
let id = 0,
  buf = Buffer.alloc(0),
  session;
const pending = new Map(),
  errors = [];
chrome.stdio[4].on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  let n;
  while ((n = buf.indexOf(0)) >= 0) {
    const m = JSON.parse(buf.subarray(0, n));
    buf = buf.subarray(n + 1);
    if (m.method === "Runtime.exceptionThrown")
      errors.push(
        m.params.exceptionDetails.exception?.description ||
          m.params.exceptionDetails.text,
      );
    const entry = pending.get(m.id);
    if (entry) {
      pending.delete(m.id);
      m.error ? entry.reject(Error(m.error.message)) : entry.resolve(m.result);
    }
  }
});
function command(method, params = {}, browser = false) {
  return new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject });
    chrome.stdio[3].write(
      JSON.stringify({
        id,
        method,
        params,
        sessionId: browser ? undefined : session,
      }) + "\0",
    );
  });
}
async function js(expression) {
  const result = await command("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) throw Error(result.exceptionDetails.text);
  return result.result.value;
}
async function wait(expr, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await js(expr)) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw Error(
    "页面等待超时 " +
      expr +
      " " +
      (await js("document.body.innerText.slice(-1200)")),
  );
}
function click(text) {
  return js(
    '[...document.querySelectorAll("button")].find(b=>b.textContent.trim()===' +
      JSON.stringify(text) +
      ")?.click()",
  );
}
async function shot(file) {
  const { data } = await command("Page.captureScreenshot", { format: "png" });
  await fs.writeFile(path.join(cfg.output, file), Buffer.from(data, "base64"));
}
try {
  const { targetId } = await command(
    "Target.createTarget",
    { url: "about:blank" },
    true,
  );
  session = (
    await command("Target.attachToTarget", { targetId, flatten: true }, true)
  ).sessionId;
  await command("Page.enable");
  await command("Runtime.enable");
  await command("Page.addScriptToEvaluateOnNewDocument", {
    source:
      'localStorage.setItem("tsweb_token",' +
      JSON.stringify(cfg.token) +
      ');localStorage.setItem("tsweb_server","A")',
  });
  await command("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 940,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await command("Page.navigate", { url: cfg.url + "/#/b/automation" });
  await wait('document.querySelector(".workbench .indicator.ready")', 65000);
  await js('document.querySelector(".storage-trigger").click()');
  await wait('document.querySelector(".disk-meter, .storage-form .err")');
  assert.ok(await js('!!document.querySelector(".disk-meter")'), await js('document.querySelector(".storage-form")?.innerText'));
  await js("new Promise(resolve=>setTimeout(resolve,400))");
  await shot("storage.png");
  await click("浏览磁盘");
  await wait('document.querySelector(".drive-row button")');
  await wait('document.querySelector(".storage-form .date input")');
  await js('const directory=document.querySelector(".storage-form .date input"); directory.value='+JSON.stringify(path.basename(cfg.folder))+';directory.dispatchEvent(new Event("input",{bubbles:true}))');
  await shot("folders.png");
  await click("选择此目录");
  await wait('document.querySelector(".backup-path")?.value === '+JSON.stringify(cfg.folder));
  await click("检查");
  await wait('document.querySelector(".storage-form button.primary:enabled")');
  await click("保存本地设置");
  await wait('!document.querySelector(".storage-form")');
  await js('document.querySelectorAll(".tabs button")[1].click()');
  await wait('document.querySelector(".backup-note")');
  await click("下一步");
  await wait('document.querySelector(".segment")');
  await click("单次预约");
  await wait('document.querySelector(".date input[type=datetime-local]")');
  await click("确认后开始");
  await click("上一步");
  await wait('document.querySelector(".tabs")');
  await js('document.querySelectorAll(".tabs button")[0].click()');
  await wait('document.querySelector(".drop input[type=file]")');
  await command("DOM.enable");
  const { root } = await command("DOM.getDocument");
  const { nodeId } = await command("DOM.querySelector", {
    nodeId: root.nodeId,
    selector: ".workbench input[type=file]",
  });
  await command("DOM.setFileInputFiles", { nodeId, files: [cfg.world] });
  await wait('document.querySelector(".next:enabled")');
  await click("下一步");
  await wait('document.querySelector(".presets")');
  await js('document.querySelectorAll(".presets button")[1].click()');
  await wait('!document.querySelector(".checks input:checked") && document.querySelector(".timing input").value === "30"');
  await js(
    '(async()=>{for(const el of document.querySelectorAll(".checks input:not(:checked)")){el.click();await Promise.resolve()}})()',
  );
  await wait('document.querySelector(".checks input:checked") && !document.querySelector(".checks input:not(:checked)")');
  await js(
    'document.querySelector(".peers summary").click();document.querySelector(".peers input").click();const input=document.querySelector(".timing input");input.value="0";input.dispatchEvent(new Event("input",{bubbles:true}))',
  );
  await wait('document.querySelector(".preview:enabled")');
  await js('document.querySelector(".peers summary").click()');
  await js('new Promise(resolve=>setTimeout(resolve,4000))');
  await shot("ready.png");
  const theme = await js('document.documentElement.dataset.theme || "dark"');
  await js('document.documentElement.dataset.theme="light"');
  await js('new Promise(resolve=>setTimeout(resolve,400))');
  await shot("light.png");
  await js('document.documentElement.dataset.theme='+JSON.stringify(theme));
  await click("上传并预检");
  await wait('document.querySelector(".review article:nth-of-type(2)")', 90000);
  assert.equal(await js(
    '[...document.querySelectorAll(".review article")].filter(el=>el.innerText.includes("同步清理维度本地角色校验记录 · 3 条")).length',
  ), 2);
  assert.ok(
    await js(
      'document.querySelector(".review").innerText.includes("清空旧世界违规日志")',
    ),
  );
  await js("new Promise(resolve=>setTimeout(resolve,450))");
  await shot("preflight.png");
  await click("确认开档");
  await wait('document.querySelector(".job-progress")');
  await js('document.querySelector(".job-progress .progress-history").click()');
  await wait('!document.querySelector(".job-progress")');
  await wait('document.querySelector(".job summary")');
  await js('document.querySelector(".job summary").click()');
  await wait('document.querySelector(".job .badge.completed, .job .badge.held, .job .badge.failed")', 300000);
  assert.ok(await js('document.querySelector(".job .badge.completed") !== null'), await js('document.querySelector(".job")?.innerText'));
  if (process.env.TSWEB_TEST_RECEIVER) {
    await wait('document.querySelector(".connection-label .status-dot.online")', 65000);
  }
  await shot("desktop.png");
  await command("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await wait('document.querySelector(".workbench").clientWidth < 500');
  await js(
    "Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{})))",
  );
  assert.ok(
    await js(
      'document.querySelector(".workbench").scrollWidth <= document.querySelector(".workbench").clientWidth+2',
    ),
  );
  await shot("mobile.png");
  for (const width of [320, 768, 1024]) {
    await command("Emulation.setDeviceMetricsOverride", { width, height: 920, deviceScaleFactor: 1, mobile: width < 800 });
    await js("new Promise(resolve=>setTimeout(resolve,350))");
    assert.ok(await js('document.querySelector(".workbench").scrollWidth <= document.querySelector(".workbench").clientWidth + 2'), String(width));
    await shot("width-" + width + ".png");
  }
  await js('document.querySelector(".library-link").click()');
  await wait('document.querySelector(".backup-row .verify:enabled")');
  assert.ok(await js('!document.querySelector(".backup-row .remove")'));
  await click("校验");
  await wait('document.querySelector(".backup-row .completed") && document.querySelector(".protect:enabled")',90000);
  await click("保护");
  await wait('document.querySelector(".backup-row .pin") && document.querySelector(".protect:enabled")');
  for (const width of [1440,390,320]) {
    await command("Emulation.setDeviceMetricsOverride",{width,height:940,deviceScaleFactor:1,mobile:width<800});
    await js("new Promise(resolve=>setTimeout(resolve,350))");
    assert.ok(await js('document.querySelector(".library").scrollWidth <= document.querySelector(".library").clientWidth + 2'),String(width));
    await shot("backups-" + width + ".png");
  }
  await click("取消保护");
  await wait('!document.querySelector(".backup-row .pin") && document.querySelector(".restore:enabled")');
  await click("恢复");
  await wait('document.querySelector(".library-dialog article:nth-of-type(2)")',90000);
  await click("取消");
  await wait('!document.querySelector(".library-dialog")');
  console.log("备份管理窄屏、校验、保护、双服恢复预检通过");
  assert.deepEqual(errors, []);
  console.log("桌面与窄屏通过，两服从网页完成重开档");
} finally {
  const closed = once(chrome, "exit");
  await command("Browser.close", {}, true).catch(() => {});
  await closed;
}
