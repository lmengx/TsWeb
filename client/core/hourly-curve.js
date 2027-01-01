// The 24 hourly samples sit at the centers of equal columns in a 240-unit SVG.
export function hourlyCurve(values, heightAt) {
  if (!values.length) return ''
  const y = values.map(heightAt)
  const slopes = y.map((value, i) => {
    if (i === 0) return (y[1] ?? value) - value
    if (i === y.length - 1) return value - y[i - 1]
    const before = value - y[i - 1]
    const after = y[i + 1] - value
    // Monotone cubic interpolation: flatten at extrema, blend slopes elsewhere.
    return before * after <= 0 ? 0 : 2 * before * after / (before + after)
  })
  let path = `M5 ${y[0]}`
  for (let i = 1; i < y.length; i++) {
    const x = i * 10 + 5
    const start = y[i - 1] + slopes[i - 1] / 3
    const end = y[i] - slopes[i] / 3
    path += ` C${x - 20 / 3} ${start} ${x - 10 / 3} ${end} ${x} ${y[i]}`
  }
  return path
}

// An absent sample breaks both the line and its fill. Keep real zeros on the baseline.
export function hourlySegments(values, heightAt) {
  const segments = []
  for (let i = 0; i < values.length;) {
    if (values[i] == null) { i++; continue }
    const first = i
    while (i < values.length && values[i] != null) i++
    const path = hourlyCurve(values.slice(first, i), heightAt)
    segments.push({ first, path, area: path + ` V100 H5 Z`, single: i - first === 1 })
  }
  return segments
}
