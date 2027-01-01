// Generic orchestration only. Plugins own configuration, validation and API calls.
export function checked(data) {
  if (!data || data.error || data.ok === false || data.success === false || Number(data.status) >= 400)
    throw new Error(data?.error || data?.message || '服务器未返回有效结果')
  return data
}

export function availableSteps(definitions, actions = {}) {
  return definitions.filter(step => step.requires?.length && step.requires.every(id => actions[id] === true))
    .slice().sort((a, b) => (a.order || 0) - (b.order || 0) || a.key.localeCompare(b.key))
}

export function createInitSession(api, serverId, signal, definitions, { isActive = () => true } = {}) {
  if (!serverId) throw new Error('请先选择目标服务器')
  const steps = [...definitions], loaded = new Map(), completed = new Map()
  const assertActive = () => {
    signal?.throwIfAborted()
    if (!isActive()) throw new Error('初始化流程已变化，请重新检查')
  }
  const request = async (url, json) => {
    assertActive()
    const data = await api(url, { headers: { 'x-server-id': serverId }, signal,
      ...(json === undefined ? {} : { method: 'POST', json }) })
    assertActive()
    return checked(data)
  }
  const environment = (step, context, draft) => ({ request, context, draft, data: loaded.get(step.key), signal })
  return {
    async load(context) {
      const results = await Promise.allSettled(steps.map(async step => {
        const data = step.load ? await step.load(environment(step, context)) : {}
        assertActive(); loaded.set(step.key, data)
        return { key: step.key, data, draft: step.initial ? step.initial(data, context) : null }
      }))
      assertActive()
      const errors = results.flatMap((result, i) => result.status === 'rejected' ? [`${steps[i].title}：${result.reason.message}`] : [])
      if (errors.length) throw new Error(errors.join('\n'))
      return Object.fromEntries(results.map(result => [result.value.key, result.value]))
    },
    async run(key, operation, context) {
      assertActive()
      const step = steps.find(item => item.key === key)
      if (!step) throw new Error('初始化步骤不存在')
      const result = await operation(environment(step, context))
      assertActive()
      return result
    },
    async reload(key, context) {
      assertActive()
      const step = steps.find(item => item.key === key)
      if (!step?.load || !step.save || completed.has(key)) throw new Error('该步骤无需重新读取')
      const data = await step.load(environment(step, context))
      const draft = step.initial ? step.initial(data, context) : null
      assertActive()
      loaded.set(key, data)
      return { key, data, draft }
    },
    async save(drafts, context, onResult = () => {}) {
      assertActive()
      for (const step of steps) {
        if (step.validate && !step.validate(drafts[step.key], loaded.get(step.key)))
          throw new Error(`请完成「${step.title}」的选择`)
      }
      const results = []
      for (const step of steps.filter(item => item.save)) {
        assertActive()
        let result = completed.get(step.key)
        if (!result) {
          try {
            const saved = await step.save(environment(step, context, drafts[step.key]))
            if (saved) checked(saved)
            assertActive()
            result = { key: step.key, label: step.title, needsRestart: saved?.needsRestart === true, ok: true }
            completed.set(step.key, result)
          } catch (error) { assertActive(); result = { key: step.key, label: step.title, ok: false, error: error.message } }
        }
        results.push(result); onResult([...results])
      }
      return { serverId, success: results.every(result => result.ok), needsRestart: results.some(result => result.needsRestart), results }
    },
  }
}
