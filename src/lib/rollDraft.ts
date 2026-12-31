import type { DiceEntry, RollToken, SavedRoll } from '../types/savedRolls'
import { copiesAt, formulaError, formulaFields, isGroup, MAX_FORMULA_TOKENS, tokensForRoll } from './rollFormula'
import { getEntrySlotSummary, normalizeRollSources, resizeRollSources, withRollSources } from './rollSources'

export type Operator = '+' | '-' | '*'
export type Term = DiceEntry | Exclude<RollToken, { entryId: string }>
export type Draft = Term[]

/** The formula, and where the next key lands. Tapping a term picks it, and leaves the caret after it. */
export interface Pad {
  draft: Draft
  caret: number
  picked: number | null
}

/** Widest number the keypad types. */
const MAX_DIGITS = 7

export function isDie(term: Term | undefined): term is DiceEntry {
  return typeof term === 'object'
}

export function isOperator(term: Term | undefined): term is Operator {
  return term === '+' || term === '-' || term === '*'
}

function endsValue(term: Term | undefined) {
  return isDie(term) || typeof term === 'number' || term === ')'
}

function startsValue(term: Term | undefined) {
  return isDie(term) || typeof term === 'number' || term === '('
}

const rolled = (die: DiceEntry) => getEntrySlotSummary(die).total

export function setCount(die: DiceEntry, count: number): DiceEntry {
  const target = Math.min(999, Math.max(1, count))
  return target === rolled(die) ? die : withRollSources(die, resizeRollSources(normalizeRollSources(die), target).sources)
}

/** `2(d20+1)` is stored as two d20s with +1 on each. True where those six terms start. */
function isBonusPerDie(draft: Draft, at: number) {
  if (at < 0) return false
  const [count, open, die, sign, bonus, close] = draft.slice(at, at + 6)
  return typeof count === 'number' && open === '(' && isDie(die) && (sign === '+' || sign === '-')
    && typeof bonus === 'number' && close === ')' && rolled(die) === count && die.perDieBonus === 0 && copiesAt(draft, at) === 1
}

function foldBonus(draft: Draft, at: number): Draft {
  const [die, sign, bonus] = [draft[at + 2], draft[at + 3], draft[at + 4]]
  if (!isDie(die) || typeof bonus !== 'number') return draft
  return [...draft.slice(0, at), { ...die, perDieBonus: sign === '-' ? -bonus : bonus }, ...draft.slice(at + 6)]
}

function unfoldBonus(die: DiceEntry): Draft {
  // Keep best counts the bonus before it chooses, so those dice stay in one piece.
  if (!die.perDieBonus || keepsSome(die)) return [die]
  return [rolled(die), '(', { ...die, perDieBonus: 0 }, die.perDieBonus < 0 ? '-' : '+', Math.abs(die.perDieBonus), ')']
}

function keepsSome(die: DiceEntry) {
  return die.rollCount !== undefined && die.rollCount > die.quantity
}

export function draftFor(roll: SavedRoll): Draft {
  if (formulaError(roll)) return []
  const byId = new Map(roll.dice.map(die => [die.id, die]))
  const draft = tokensForRoll(roll).map((token): Term => isGroup(token) ? byId.get(token.entryId)! : token)
  const open = draft.flatMap((term, at) => isDie(term) && copiesAt(draft, at) === 1 ? unfoldBonus(term) : [term])
  return open.length > MAX_FORMULA_TOKENS ? draft : open
}

export function rollFields(draft: Draft): Pick<SavedRoll, 'dice' | 'formula' | 'flatBonus'> {
  let folded = draft
  for (let at = 0; at < folded.length; at++) if (isBonusPerDie(folded, at)) folded = foldBonus(folded, at)
  const dice = folded.filter(isDie)
  return { dice, ...formulaFields(dice, folded.map(term => isDie(term) ? { entryId: term.id } : term)) }
}

export function padFor(draft: Draft): Pad {
  return { draft, caret: draft.length, picked: null }
}

export function pick(pad: Pad, at: number): Pad {
  return at === pad.picked ? padFor(pad.draft) : { ...pad, picked: at, caret: at + 1 }
}

/** Entries hold the dice for every repeat, so moving or changing a repeated bracket has to bring its dice along. */
function fit(before: Draft, after: Draft): Draft {
  const each = new Map(before.flatMap((term, at) => isDie(term) ? [[term.id, rolled(term) / copiesAt(before, at)] as const] : []))
  return after.map((term, at) => isDie(term) ? setCount(term, (each.get(term.id) ?? rolled(term)) * copiesAt(after, at)) : term)
}

/** Put terms at the caret, with a + wherever two values would otherwise touch. */
function insert({ draft, caret }: Pad, ...terms: Term[]): Pad {
  const head = draft.slice(0, caret)
  const tail = draft.slice(caret)
  const repeats = typeof terms.at(-1) === 'number' && tail[0] === '('
  const added: Draft = [
    ...(endsValue(head.at(-1)) && startsValue(terms[0]) ? ['+' as const] : []),
    ...terms,
    ...(endsValue(terms.at(-1)) && startsValue(tail[0]) && !repeats ? ['+' as const] : []),
  ]
  const next = [...head, ...added, ...tail]
  return { draft: fit(draft, next), caret: head.length + added.length - (added.at(-1) === '+' && terms.at(-1) !== '+' ? 1 : 0), picked: null }
}

/**
 * Tap a die. After a number that was just typed it means that many, as in `4` `d6`.
 * A second tap on the same die adds one more.
 */
export function pressDie(pad: Pad, entry: DiceEntry, typed: boolean): Pad {
  const { draft, caret } = pad
  const last = draft[caret - 1]
  if (typed && pad.picked === null && typeof last === 'number') {
    const rest = fit(draft, [...draft.slice(0, caret - 1), ...draft.slice(caret)])
    return insert({ draft: rest, caret: caret - 1, picked: null }, setCount(entry, last))
  }
  if (isDie(last) && last.type === entry.type && last.percentile === entry.percentile) {
    const more = setCount(last, rolled(last) + copiesAt(draft, caret - 1))
    return { ...pad, draft: draft.map((term, at) => at === caret - 1 ? more : term) }
  }
  return insert(pad, entry)
}

export function pressOperator(pad: Pad, op: Operator): Pad {
  const { draft, caret } = pad
  if (isOperator(draft[caret - 1])) return { draft: draft.map((term, at) => at === caret - 1 ? op : term), caret, picked: null }
  return endsValue(draft[caret - 1]) ? insert(pad, op) : pad
}

/** With a term picked, the bracket opens before it. After a number that was just typed, it repeats. */
export function pressOpen(pad: Pad, typed: boolean): Pad {
  const { draft, caret, picked } = pad
  if (picked !== null && startsValue(draft[picked])) {
    const next: Draft = [...draft.slice(0, picked), '(', ...draft.slice(picked)]
    return padFor(fit(draft, next))
  }
  if (typed && typeof draft[caret - 1] === 'number') {
    return { draft: [...draft.slice(0, caret), '(', ...draft.slice(caret)], caret: caret + 1, picked: null }
  }
  return insert(pad, '(')
}

const depth = (draft: Draft) => draft.reduce<number>((level, term) => level + (term === '(' ? 1 : term === ')' ? -1 : 0), 0)

export function canClose({ draft, caret }: Pad) {
  return endsValue(draft[caret - 1]) && depth(draft.slice(0, caret)) > 0 && depth(draft) > 0
}

export function pressClose(pad: Pad): Pad {
  if (!canClose(pad)) return pad
  const next: Draft = [...pad.draft.slice(0, pad.caret), ')', ...pad.draft.slice(pad.caret)]
  return { draft: fit(pad.draft, next), caret: pad.caret + 1, picked: null }
}

/** What typing would change: the picked number or die, or the number the caret is on. */
export function typedOver({ draft, caret, picked }: Pad): string {
  const last = draft[caret - 1]
  return picked === null && typeof last === 'number' ? String(last) : ''
}

/**
 * Replace the number being typed. Every digit starts again from `pad`, so passing through
 * `1` on the way to `12` never gives up dice the player chose.
 */
export function putDigits(pad: Pad, digits: string): Pad {
  const { draft, caret, picked } = pad
  const value = Number(digits.slice(0, MAX_DIGITS))
  const at = caret - 1
  const last = draft[at]
  if (typeof last === 'number') return { ...pad, draft: fit(draft, draft.map((term, i) => i === at ? value : term)) }
  if (picked !== null && isDie(last)) {
    const die = setCount(last, value * copiesAt(draft, at))
    return { ...pad, draft: draft.map((term, i) => i === at ? die : term) }
  }
  return insert(pad, value)
}

function partner(draft: Draft, at: number) {
  const step = draft[at] === '(' ? 1 : -1
  let level = 0
  for (let i = at; i >= 0 && i < draft.length; i += step) {
    if (draft[i] === '(') level++
    if (draft[i] === ')') level--
    if (level === 0) return i
  }
  return -1
}

/** Take a picked term out whole, along with the operator or repeat that only made sense with it. */
export function removeToken(draft: Draft, at: number): Draft {
  const term = draft[at]
  if (term === '(' || term === ')') {
    const other = partner(draft, at)
    const open = term === '(' ? at : other
    const repeat = typeof draft[open - 1] === 'number' ? open - 1 : -1
    return fit(draft, draft.filter((_, index) => index !== at && index !== other && index !== repeat))
  }
  if (isOperator(term) || (typeof term === 'number' && draft[at + 1] === '(')) return fit(draft, draft.filter((_, index) => index !== at))
  let from = at
  let to = at + 1
  while (draft[from - 1] === '(' && draft[to] === ')') {
    from--
    to++
    if (typeof draft[from - 1] === 'number') from--
  }
  if (isOperator(draft[from - 1])) from--
  else if (isOperator(draft[to])) to++
  return [...draft.slice(0, from), ...draft.slice(to)]
}

/** One step back: a digit, or the term before the caret. A picked term goes whole. */
export function pressBackspace(pad: Pad): Pad {
  const { draft, caret, picked } = pad
  if (picked !== null) return padFor(removeToken(draft, picked))
  const last = draft[caret - 1]
  if (last === undefined) return pad
  if (typeof last === 'number' && last > 9) return putDigits(pad, String(Math.floor(last / 10)))
  if (last === '(' && partner(draft, caret - 1) > 0) return padFor(removeToken(draft, caret - 1))
  const next = draft.filter((_, index) => index !== caret - 1)
  return { draft: fit(draft, next), caret: caret - 1, picked: null }
}

/** Swap in an edited die. Choosing which dice to keep pulls a bonus per die into the die itself. */
export function putDie(draft: Draft, entry: DiceEntry): Draft {
  const at = draft.findIndex(term => isDie(term) && term.id === entry.id)
  if (at < 0) return draft
  const next = draft.map((term, index) => index === at ? entry : term)
  // Compare with the die as it was: turning on Keep best can add the second die itself.
  if (!keepsSome(entry) || !isBonusPerDie(draft, at - 2)) return next
  return foldBonus(next, at - 2)
}
