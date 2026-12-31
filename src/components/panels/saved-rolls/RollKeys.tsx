import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { Delete, Minus, Plus, Undo2 } from 'lucide-react'
import { DiceIcon } from '../../icons/DiceIcon'
import { eachCopy, formatDiceEntry } from '../../../lib/diceHelpers'
import { diceRules, type RuleId } from '../../../lib/diceRules'
import { canClose, isDie, isOperator, type Operator, type Pad } from '../../../lib/rollDraft'
import { copiesAt } from '../../../lib/rollFormula'
import { INVENTORY_DICE_SHAPES, type DiceShape } from '../../../types/diceShape'
import type { DiceEntry } from '../../../types/savedRolls'

const glyph = (op: Operator) => op === '*' ? '×' : op === '-' ? '−' : '+'

export type PadPage = 'dice' | 'numbers' | 'rules'
const PAGES: ReadonlyArray<[PadPage, string, string]> = [['dice', 'Dice', 'Dice'], ['numbers', '123', 'Numbers'], ['rules', 'Rules', 'Rules']]

interface KeysProps {
  pad: Pad
  page: PadPage
  die?: DiceEntry
  onPage: (page: PadPage) => void
  onDie: (shape: DiceShape, percentile?: boolean) => void
  onDigit: (digit: string) => void
  onOpen: () => void
  onClose: () => void
  onOperator: (op: Operator) => void
  onRule: (id: RuleId, value: number | null) => void
  onBackspace: () => void
  onClear: () => void
}

/** Every page shares one grid, so switching between them moves nothing. Brackets and operators keep their places. */
export function RollKeys({ pad, page, die, onPage, onDie, onDigit, onOpen, onClose, onOperator, onRule, onBackspace, onClear }: KeysProps) {
  const only = (...pages: PadPage[]) => pages.includes(page) ? {} : { inert: true, 'aria-hidden': true }
  const empty = !pad.draft.length
  const math = only('dice', 'numbers')
  const operator = (op: Operator, label: string, area: string) => (
    <button type="button" className={`ds-button pad-key pad-op ${area}`} aria-label={label} disabled={empty} onClick={() => onOperator(op)} {...math}>{glyph(op)}</button>
  )
  return (
    <div className="roll-pad">
      <div className="pad-pages" role="group" aria-label="Keypad">
        {PAGES.map(([id, text, name]) => (
          <button key={id} type="button" className="ds-button" aria-label={name} aria-pressed={page === id} onClick={() => onPage(id)}>{text}</button>
        ))}
      </div>
      <button type="button" className="ds-button pad-key pad-clear" aria-label="Clear" disabled={empty} onClick={onClear}>C</button>

      <div className="pad-page" {...only('dice')}>
        <div className="pad-dice">
          {INVENTORY_DICE_SHAPES.map(type => (
            <button key={type} type="button" className="ds-button pad-key die-key" aria-label={`Add 1 ${type.toUpperCase()} die`} onClick={() => onDie(type)}>
              <DiceIcon size={30} type={type} tone="currentColor" />{type}
            </button>
          ))}
        </div>
        <button type="button" className="ds-button pad-key pad-center die-key" aria-label="Add 1 D100 roll" onClick={() => onDie('d10', true)}>
          <DiceIcon size={20} type="d10tens" tone="currentColor" />d100
        </button>
      </div>
      <div className="pad-page" {...only('numbers')}>
        {['7', '8', '9', '4', '5', '6', '1', '2', '3'].map(digit => (
          <button key={digit} type="button" className="ds-button pad-key" onClick={() => onDigit(digit)}>{digit}</button>
        ))}
        <button type="button" className="ds-button pad-key pad-center" onClick={() => onDigit('0')}>0</button>
      </div>

      <button type="button" className="ds-button pad-key pad-op pad-open" aria-label="Open bracket" onClick={onOpen} {...math}>(</button>
      <button type="button" className="ds-button pad-key pad-op pad-close" aria-label="Close bracket" disabled={!canClose(pad)} onClick={onClose} {...math}>)</button>
      <button type="button" className="ds-button pad-key pad-op pad-back" aria-label="Backspace" disabled={empty} onClick={onBackspace} {...math}><Delete size={24} /></button>
      {operator('*', 'Multiply', 'pad-multiply')}
      {operator('-', 'Subtract', 'pad-subtract')}
      {operator('+', 'Add', 'pad-add')}

      <div className="pad-page pad-rules" {...only('rules')}>
        {(die ? diceRules(die) : []).map(({ id, label, value, min, max, start, blocked }) => (
          <div key={id} className="ds-button rule-key" data-on={value !== null || undefined}>
            <button type="button" aria-pressed={value !== null} disabled={blocked} aria-label={value === null ? label : `${label} ${value}`}
              onClick={() => onRule(id, value === null ? start : null)}>
              <span>{label}</span>{value !== null && <strong>{value}</strong>}
            </button>
            {value !== null && <>
              <button type="button" aria-label={`Lower ${label}`} disabled={value <= min} onClick={() => onRule(id, value - 1)}><Minus size={18} /></button>
              <button type="button" aria-label={`Raise ${label}`} disabled={value >= max} onClick={() => onRule(id, value + 1)}><Plus size={18} /></button>
            </>}
          </div>
        ))}
        {!die && <p className="pad-empty">Add a die first.</p>}
      </div>
    </div>
  )
}

interface ExpressionProps {
  pad: Pad
  currentDie?: string
  status: ReactNode
  onPick: (index: number) => void
  onUndo?: () => void
  onAddTable?: () => void
}

export function Expression({ pad: { draft, caret, picked }, currentDie, status, onPick, onUndo, onAddTable }: ExpressionProps) {
  const strip = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    strip.current?.querySelector('.term-caret, [aria-pressed="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [draft, caret, picked])
  const cursor = picked === null && <span key="caret" className="term-caret" aria-hidden="true" />

  return (
    <div className="ds-inset expression">
      <div className="term-strip" ref={strip} data-long={draft.length > 9 || undefined} role="group" aria-label="Roll formula">
        {!draft.length && <span className="term-empty">Choose a die</span>}
        {draft.map((term, index) => {
          const die = isDie(term)
          const label = die ? formatDiceEntry(eachCopy(term, copiesAt(draft, index)), false) : isOperator(term) ? glyph(term) : term
          const name = die ? `Select ${label}` : typeof term === 'number' ? `Edit number ${term}`
            : isOperator(term) ? `Change operator ${label}` : `Select bracket ${label}`
          return [
            index === caret && cursor,
            <button type="button" key={die ? term.id : index} className="roll-term" aria-pressed={picked === index}
              aria-current={die && term.id === currentDie || undefined}
              data-kind={die ? 'die' : typeof term} aria-label={name} onClick={() => onPick(index)}>
              {die && <DiceIcon type={term.percentile ? 'd10tens' : term.type} tone="currentColor" size={20} />}
              {label}
            </button>,
          ]
        })}
        {caret === draft.length && cursor}
      </div>
      <div className="expression-status">
        {status}
        {onAddTable && !draft.length && <button type="button" className="ds-button ds-quiet" onClick={onAddTable}>Add table</button>}
        <button type="button" className="ds-button ds-quiet" aria-label="Undo" disabled={!onUndo} onClick={onUndo}><Undo2 size={20} /></button>
      </div>
    </div>
  )
}
