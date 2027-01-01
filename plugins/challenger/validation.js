export function issue(f, value) {
  const valid = v => Number.isFinite(v) && (f.kind === 'float' || Number.isInteger(v)) && v >= f.min && v <= f.max
  if (f.kind === 'switch') return typeof value === 'boolean' ? '' : '开关值无效'
  if (f.kind === 'list') {
    if (!Array.isArray(value) || value.length > 256 || !value.every(valid)) return '最多 256 项，ID 范围 ' + f.min + '–' + f.max
    return new Set(value).size === value.length ? '' : '列表包含重复 ID'
  }
  return valid(value) ? '' : '请输入 ' + f.min + '–' + f.max + (f.kind === 'int' ? ' 之间的整数' : ' 之间的数值')
}

export function validate(fields, data) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length !== fields.length) return '配置字段不完整'
  for (const f of fields) {
    const msg = issue(f, data[f.id])
    if (msg) return f.group + ' · ' + f.label + ' ' + msg
  }
  if (data.EyeWays > data.EyeRageWays) return '克苏鲁之眼 · 狂暴扫环数量不能低于常规数量'
  return data.JungleArmorEffect_3 > data.JungleArmorEffect_4 ? '丛林套弹幕 ID 下界不能大于上界' : ''
}
