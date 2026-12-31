import { ROOM_DICE_CAPACITY } from '../config/roomCapacity'
import type { DiceEntry, RollToken, SavedRoll } from '../types/savedRolls'

type Calculation = Pick<SavedRoll, 'dice' | 'flatBonus' | 'formula'>
type Bounds = { min: number; max: number }

// Room capacity in separate groups, each with parentheses, plus operators and a bonus.
export const MAX_FORMULA_TOKENS = ROOM_DICE_CAPACITY * 4 + 8

export function isGroup(token: RollToken | undefined): token is { entryId: string } {
  return typeof token === 'object' && token !== null && typeof token.entryId === 'string'
}

export function tokensForRoll({ dice, formula, flatBonus }: Calculation): RollToken[] {
  const tokens: RollToken[] = []
  if (formula === undefined) {
    for (const entry of dice) {
      if (tokens.length) tokens.push('+')
      tokens.push({ entryId: entry.id })
    }
  } else {
    tokens.push(...formula)
  }
  if (flatBonus) {
    if (tokens.length || flatBonus < 0) tokens.push(flatBonus < 0 ? '-' : '+')
    tokens.push(Math.abs(flatBonus))
  }
  return tokens
}

export function formatTokens(tokens: RollToken[], group: (id: string) => string | undefined): string {
  return tokens.map(token => {
    if (isGroup(token)) return group(token.entryId)
    if (token === '*') return ' × '
    if (token === '+' || token === '-') return ` ${token} `
    return token
  }).join('').trim() || '0'
}

/** Keep ordinary sums in the original storage format, including when editing a grouped roll back to a sum. */
export function formulaFields(dice: DiceEntry[], tokens: RollToken[]): Pick<SavedRoll, 'formula' | 'flatBonus'> {
  const sign = tokens[tokens.length - 2]
  const tail = tokens[tokens.length - 1]
  const hasBonus = tokens.length >= 3 && (sign === '+' || sign === '-') && typeof tail === 'number'
  const body = hasBonus ? tokens.slice(0, -2) : tokens
  const sum = body.length === dice.length * 2 - 1 && body.every((token, index) =>
    index % 2 === 1 ? token === '+' : isGroup(token) && token.entryId === dice[index / 2].id,
  )
  return {
    formula: sum ? undefined : body,
    flatBonus: hasBonus ? (sign === '-' ? -tail : tail) : 0,
  }
}

/**
 * How many times the brackets around a position are rolled. A number touching an
 * opening bracket, as in `2(d20+1)`, repeats everything inside it with fresh dice.
 * An entry in there holds the dice for every repeat.
 */
export function copiesAt(tokens: readonly unknown[], at: number): number {
  const open: number[] = []
  for (let i = 0; i < at; i++) {
    const before = tokens[i - 1]
    if (tokens[i] === '(') open.push(typeof before === 'number' ? Math.max(1, before) : 1)
    else if (tokens[i] === ')') open.pop()
  }
  return open.reduce((product, count) => product * count, 1)
}

/** Dice and plain numbers stay apart until the end, because a repeat has already rolled its dice but not added its numbers. */
interface Part extends Bounds {
  constant: number
  hasDice: boolean
  /** Dice were multiplied by dice, so the sum of two throws can no longer be split back into them. */
  crossed: boolean
}

function part(min: number, max: number, constant: number, hasDice: boolean, crossed = false): Part {
  if (![min, max, constant, min + constant, max + constant].every(Number.isSafeInteger)) throw new Error('Use smaller numbers.')
  return { min, max, constant, hasDice, crossed }
}

function scale(value: Part, by: number): Part {
  const [a, b] = [value.min * by, value.max * by]
  return part(Math.min(a, b), Math.max(a, b), value.constant * by, value.hasDice, value.crossed)
}

/** Parse the same grammar for previews and results. A settled group has min === max. */
export function evaluateFormula(tokens: RollToken[], entries: ReadonlyMap<string, Bounds>, flatBonus = 0): Bounds {
  if (!Array.isArray(tokens) || tokens.length > MAX_FORMULA_TOKENS) throw new Error('Check the formula length.')
  const used = new Set<string>()
  let cursor = 0

  function atom(): Part {
    const token = tokens[cursor++]
    if (token === '(') {
      const value = sum()
      if (tokens[cursor++] !== ')') throw new Error('Close the bracket.')
      return value
    }
    if (isGroup(token)) {
      const value = entries.get(token.entryId)
      if (!value || used.has(token.entryId)) throw new Error('Check the dice in this roll.')
      used.add(token.entryId)
      return part(value.min, value.max, 0, true)
    }
    if (typeof token === 'number' && token >= 0) {
      if (tokens[cursor] !== '(') return part(0, 0, token, false)
      if (token < 1) throw new Error('Repeat a bracket at least once.')
      const { min, max, constant, hasDice, crossed } = atom()
      if (crossed && token > 1) throw new Error('A repeated bracket can’t multiply dice by dice.')
      return part(min, max, constant * token, hasDice, crossed)
    }
    throw new Error('Add a die or a number.')
  }

  function product(): Part {
    let value = atom()
    while (tokens[cursor] === '*') {
      cursor++
      const next = atom()
      if (!value.hasDice) value = scale(next, value.constant)
      else if (!next.hasDice) value = scale(value, next.constant)
      else {
        const [a, b, c, d] = [value.min + value.constant, value.max + value.constant, next.min + next.constant, next.max + next.constant]
        const products = [a * c, a * d, b * c, b * d]
        value = part(Math.min(...products), Math.max(...products), 0, true, true)
      }
    }
    return value
  }

  function sum(): Part {
    let value = product()
    while (tokens[cursor] === '+' || tokens[cursor] === '-') {
      const op = tokens[cursor++]
      const next = op === '+' ? product() : scale(product(), -1)
      value = part(value.min + next.min, value.max + next.max, value.constant + next.constant,
        value.hasDice || next.hasDice, value.crossed || next.crossed)
    }
    return value
  }

  const result = sum()
  if (cursor !== tokens.length) throw new Error(tokens[cursor] === ')' ? 'Remove the extra bracket.' : 'Choose an operator.')
  if (used.size !== entries.size) throw new Error('Include every dice group in the formula.')
  const { min, max } = part(result.min, result.max, result.constant + flatBonus, true)
  return { min: min + result.constant + flatBonus, max: max + result.constant + flatBonus }
}

export function formulaError({ formula, dice, flatBonus }: Calculation): string | null {
  if (!Number.isSafeInteger(flatBonus)) return 'Use a whole number for the bonus.'
  if (formula === undefined) return null
  if (dice.some(entry => entry.countSuccesses)) return 'Use only + between dice when counting successes.'
  if (!dice.length) return 'Add at least one die.'
  // Check the full physical range before replacing the table, including partial
  // totals and any explosion chain that could fit in the room.
  const entries = new Map<string, Bounds>()
  for (const entry of dice) {
    const faces = entry.exploding ? ROOM_DICE_CAPACITY : entry.quantity
    const limit = Math.max(faces * 100, Math.abs(entry.minimum ?? 0) * entry.quantity, Math.abs(entry.maximum ?? 0) * entry.quantity)
      + Math.abs(entry.perDieBonus) * entry.quantity
    entries.set(entry.id, { min: -limit, max: limit })
  }
  if (entries.size !== dice.length) return 'Check the dice in this roll.'
  try {
    if (Array.isArray(formula) && formula.length <= MAX_FORMULA_TOKENS) {
      for (const [at, token] of formula.entries()) {
        const copies = isGroup(token) ? copiesAt(formula, at) : 1
        const entry = copies > 1 && dice.find(die => isGroup(token) && die.id === token.entryId)
        if (!entry) continue
        if (entry.rollCount !== undefined && entry.rollCount > entry.quantity) return 'Take the dice you keep out of the repeated bracket.'
        if (entry.quantity % copies) return 'Check the dice in this roll.'
      }
    }
    evaluateFormula(formula, entries, flatBonus)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : 'Check the formula.'
  }
}
