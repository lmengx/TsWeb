export function attachMapChunks(data, request, signal) {
  if (!data.snapshot?.lazy) return data;
  const cached = new Map(), pending = new Map(), queue = [];
  let active = 0;
  function abortable(operation, jobSignal) {
    jobSignal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const abort = () => reject(jobSignal.reason);
      jobSignal.addEventListener("abort", abort, { once: true });
      Promise.resolve().then(() => {
        jobSignal.throwIfAborted();
        return operation();
      }).then(resolve, reject).finally(() => jobSignal.removeEventListener("abort", abort));
    });
  }
  async function run(job) {
    const call = path => abortable(() => request(path, { signal: job.signal }), job.signal);
    const ticket = await call(`map-${job.lod ? "tile" : "chunk"}?mapId=${encodeURIComponent(data.mapId)}&cx=${job.cx}&cy=${job.cy}${job.lod ? `&lod=${job.lod}` : ""}`);
    for (;;) {
      const result = await call(`map-task?taskId=${encodeURIComponent(ticket.taskId)}`);
      if (result.state === "completed") {
        const value = result.result;
        if (value?.mapId !== data.mapId || value.world !== data.world || value.cx !== job.cx || value.cy !== job.cy || typeof value.base64 !== "string")
          throw Error("区块不属于当前地图，请刷新地图");
        if (job.lod && value.lod !== job.lod) throw Error("地图精度不匹配");
        const payload = job.lod ? value : value.base64;
        if (!data.snapshot.live) cached.set(job.key, payload);
        while (cached.size > 64) cached.delete(cached.keys().next().value);
        return payload;
      }
      if (!["queued", "running"].includes(result.state)) throw Error(result.error || "区块读取失败");
      await abortable(() => new Promise(resolve => setTimeout(resolve, 100)), job.signal);
    }
  }
  function finish(job, value, error) {
    if (pending.get(job.key) === job) pending.delete(job.key);
    for (const consumer of job.consumers.values()) {
      consumer.signal.removeEventListener("abort", consumer.abort);
      if (error) consumer.reject(error); else consumer.resolve(value);
    }
    job.consumers.clear();
  }
  function drain() {
    while (active < 4 && queue.length) {
      const job = queue.shift();
      if (job.signal.aborted) { finish(job, undefined, job.signal.reason); continue; }
      job.started = true; active++;
      Promise.resolve().then(() => run(job))
        .then(value => finish(job, value), error => finish(job, undefined, error))
        .finally(() => { active--; drain(); });
    }
  }
  const load = (cx, cy, lod = 0, viewSignal) => {
    if (signal.aborted || viewSignal?.aborted) return Promise.reject(signal.aborted ? signal.reason : viewSignal.reason);
    const key = `${lod}:${cx}-${cy}`;
    if (cached.has(key)) { const value = cached.get(key); cached.delete(key); cached.set(key, value); return Promise.resolve(value); }
    let job = pending.get(key);
    if (!job) {
      const controller = new AbortController();
      job = { key, cx, cy, lod, controller, signal: AbortSignal.any([signal, controller.signal]), consumers: new Map(), started: false };
      pending.set(key, job); queue.push(job);
    }
    const consumerSignal = viewSignal ? AbortSignal.any([signal, viewSignal]) : signal;
    const consumerKey = viewSignal || signal;
    if (job.consumers.has(consumerKey)) return job.consumers.get(consumerKey).promise;
    let consumer;
    const promise = new Promise((resolve, reject) => {
      consumer = { resolve, reject, signal: consumerSignal, abort: () => {
        consumerSignal.removeEventListener("abort", consumer.abort);
        job.consumers.delete(consumerKey); reject(consumerSignal.reason);
        if (!job.consumers.size) {
          job.controller.abort();
          if (pending.get(key) === job) pending.delete(key);
          if (!job.started) { const index = queue.indexOf(job); if (index >= 0) queue.splice(index, 1); }
        }
      } };
    });
    consumer.promise = promise;
    job.consumers.set(consumerKey, consumer);
    consumerSignal.addEventListener("abort", consumer.abort, { once: true });
    drain(); return promise;
  };
  return { ...data, map: { ...data.map, ...(data.map?.tiled ? { loadTile: (cx, cy, lod, viewSignal) => load(cx, cy, lod, viewSignal) } : {}) }, snapshot: { ...data.snapshot, loadChunk: (cx, cy, viewSignal) => load(cx, cy, 0, viewSignal) } };
}
