const digit = '[0-9零〇一二两三四五六七八九十百]'
const episodes = new RegExp(
  `(?<!${digit})(从)?(第)?(${digit}+)(?:集?[-~—–至到]第?(${digit}+))?集(开始|起)?`,
  'g',
)
const listPrefix = new RegExp(`${digit}[、,和或及]$`)

function episodeNumber(value: string) {
  if (/^\d+$/.test(value)) return Number(value)
  if (value === '一百') return 100
  const digits = '零一二三四五六七八九'
  const text = value.replace('两', '二')
  if (/^[一二三四五六七八九]?十[一二三四五六七八九]?$/.test(text)) {
    const [tens, ones] = text.split('十')
    return (tens ? digits.indexOf(tens) : 1) * 10 + (ones ? digits.indexOf(ones) : 0)
  }
  return text.length === 1 ? digits.indexOf(text) : -1
}

// This only preselects the range in the review dialog. An unqualified “12 集” can be a total.
export function suggestedRange(text: string, count: number): { start: number; end: number } {
  const all = { start: 1, end: count }
  const source = text.normalize('NFKC').replace(/\s+/g, '')
  const matches = [...source.matchAll(episodes)]
  if (matches.length !== 1 || /全剧|全部集|整部|所有集/.test(source)) return all
  const [match] = matches
  const [raw, from, ordinal, first, last, open] = match
  const before = source.slice(0, match.index)
  const after = source.slice(match.index + raw.length)
  if (
    listPrefix.test(before) ||
    /跳过$|除(了)?$|不(要|用)?(改|动|修改)?$|[-~—–至到]$/.test(before) ||
    /^(以外|之外|[-~—–至到])/.test(after)
  )
    return all
  if (!last && !open && (!ordinal || from)) return all
  if (open && (last || (!from && open === '开始'))) return all
  const start = episodeNumber(first)
  const end = last ? episodeNumber(last) : open ? count : start
  return start >= 1 && start <= end && end <= count ? { start, end } : all
}
