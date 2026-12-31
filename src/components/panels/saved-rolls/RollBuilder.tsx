import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Bookmark, ChevronRight, Dices, Minus, Plus } from 'lucide-react'
import { nanoid } from 'nanoid'
import { BottomSheet } from '../BottomSheet'
import { DiceIcon } from '../../icons/DiceIcon'
import { RollDicePicker } from './RollDicePicker'
import { RollNameForm } from './RollNameForm'
import { Expression, RollKeys, type PadPage } from './RollKeys'
import { useInventoryStore } from '../../../store/useInventoryStore'
import { calculateSavedRollRange, formatDiceEntry, isSuccessCountingRoll } from '../../../lib/diceHelpers'
import { ROLL_DICE_CAPACITY_MESSAGE, ROOM_DICE_CAPACITY } from '../../../config/roomCapacity'
import { createAnonymousRollSource, getEntrySlotSummary, getRollDiceCount, getSpecificDieIds, withRollSources } from '../../../lib/rollSources'
import { diceIssue, diceLabel, diceThumbnail } from '../../../lib/rollDiceLabels'
import { copiesAt, formulaError, MAX_FORMULA_TOKENS } from '../../../lib/rollFormula'
import { setRule } from '../../../lib/diceRules'
import { createEntriesFromTableDice, tableRoll } from '../../../lib/tableRoll'
import {
  draftFor, isDie, padFor, pick, pressBackspace, pressClose, pressDie, pressOpen, pressOperator, putDie, putDigits,
  rollFields, setCount, typedOver, type Draft, type Pad,
} from '../../../lib/rollDraft'
import type { DiceEntry, SavedRoll } from '../../../types/savedRolls'
import type { DiceShape } from '../../../types/diceShape'
import type { TableDieSummary } from '../../../types/tableDice'

export type RollChanges = Omit<SavedRoll, 'id' | 'createdAt'>
interface RollBuilderProps {
  initialRoll?: SavedRoll
  tableDice?: TableDieSummary[]
  onSave: (roll: RollChanges, copy?: boolean) => void
  onCancel: () => void
  onClose?: () => void
  returnFocus?: () => HTMLElement | null
  onRoll?: (roll: SavedRoll) => void
  updating?: boolean
  disabled?: boolean
  error?: string | null
  guest?: boolean
}

type Step = 'calculator' | 'name' | 'copy'

/** Keys a keyboard can press, whichever page the keypad is on. */
const OPERATOR_KEYS = { '+': '+', '-': '-', '*': '*', x: '*' } as const

function newDie(type: DiceShape, quantity = 1, percentile = false): DiceEntry {
  return withRollSources({ id: nanoid(), type, quantity, perDieBonus: 0, ...(percentile && { percentile: true }) },
    [createAnonymousRollSource(quantity)])
}

export function RollBuilder({
  initialRoll, tableDice = [], onSave, onCancel, onRoll, onClose = onCancel,
  updating = !!initialRoll?.id, disabled, error, guest = true, returnFocus,
}: RollBuilderProps) {
  const [original] = useState(() => initialRoll ?? tableRoll([]))
  const [initial] = useState(() => draftFor(original))
  const [pad, setPad] = useState<Pad>(() => padFor(initial))
  const { draft, caret, picked } = pad
  /** The number being typed, and the formula as it was before its first digit. */
  const [typing, setTyping] = useState<{ from: Pad; digits: string } | null>(null)
  const [page, setPage] = useState<PadPage>('dice')
  const [undo, setUndo] = useState<Draft[]>([])
  const [step, setStep] = useState<Step>('calculator')
  const [picker, setPicker] = useState<DiceEntry | null>(null)
  const [discard, setDiscard] = useState<'close' | 'back' | null>(null)
  const [name, setName] = useState(original.name)
  const [description, setDescription] = useState(original.description ?? '')
  const [hint, setHint] = useState(() => formulaError(original) ? 'The original formula is unreadable. Rebuild it here or go back to keep it unchanged.' : '')
  const owned = useInventoryStore(state => state.dice)
  const problemId = useId()
  const view = useRef<HTMLDivElement>(null)
  const chooser = useRef<HTMLButtonElement>(null)
  const picking = useRef(false)
  const sourceId = useId()
  const fields = rollFields(draft)
  const preview = { ...original, ...fields }
  const { dice } = fields
  const active = draft.slice(0, caret).filter(isDie).at(-1) ?? draft.filter(isDie).at(-1)
  const copies = active ? copiesAt(draft, draft.indexOf(active)) : 1
  const total = getRollDiceCount(dice)
  const over = total > ROOM_DICE_CAPACITY
  const mixed = isSuccessCountingRoll(preview) && dice.some(die => !die.countSuccesses)
  const issue = over ? `${ROLL_DICE_CAPACITY_MESSAGE}. This roll uses ${total}.`
    : mixed ? 'This roll has no single total. Count successes on every entry, or on none of them.'
    : !dice.length ? 'Add at least one die.'
    : formulaError(preview) ?? diceIssue(dice, owned)
  const editing = updating && step !== 'copy'
  const saveText = editing ? 'Update roll' : 'Save roll'
  const title = discard ? 'Discard changes?' : step !== 'calculator' ? saveText : original.dice.length || updating ? 'Edit roll' : 'New roll'
  const dirty = draft !== initial || name !== original.name || description !== (original.description ?? '')
  const problem = error || hint || (draft.length > 0 && issue)
  const modal = picker ? 'picker' : discard ? 'discard' : step
  const calculating = modal === 'calculator'
  const range = !formulaError(preview) && dice.length > 0 ? calculateSavedRollRange(preview) : null

  useLayoutEffect(() => {
    const returning = picking.current
    picking.current = modal === 'picker'
    if (!view.current) return
    const sheet = view.current.closest<HTMLElement>('[role="dialog"]')
    const scroll = view.current.closest<HTMLElement>('[data-sheet-content]')
    if (scroll) scroll.scrollTop = 0
    if (returning) chooser.current?.focus()
    else sheet?.focus({ preventScroll: true })
  }, [modal])

  function remember() {
    setUndo(history => [...history.slice(-39), draft])
  }

  /** Name chosen dice an edit gave up, since a smaller count can only hold so many. */
  function show(next: Pad, before = draft) {
    const kept = new Set(next.draft.filter(isDie).flatMap(getSpecificDieIds))
    const terms = new Set(next.draft.filter(isDie).map(die => die.id))
    const lost = before.filter(isDie).filter(die => terms.has(die.id)).flatMap(getSpecificDieIds).filter(id => !kept.has(id))
    setHint(lost.length ? `Removed from this roll: ${lost.map(id => owned.find(die => die.id === id)?.name ?? 'an owned die').join(', ')}` : '')
    setPad(next)
  }

  function change(next: Pad) {
    if (next.draft.length > MAX_FORMULA_TOKENS) { setHint('Remove a term to make room.'); return }
    if (next.draft !== draft) remember()
    show(next)
    setTyping(null)
  }

  function typeDigit(digit: string) {
    const from = typing?.from ?? pad
    const digits = `${typing?.digits ?? typedOver(pad)}${digit}`.replace(/^0+(?=\d)/, '').slice(0, 7)
    const next = putDigits(from, digits)
    if (next.draft.length > MAX_FORMULA_TOKENS) { setHint('Remove a term to make room.'); return }
    if (!typing) remember()
    show(next, from.draft)
    setTyping({ from, digits })
  }

  function backspace() {
    if (typing && typing.digits.length > 1) {
      const digits = typing.digits.slice(0, -1)
      show(putDigits(typing.from, digits), typing.from.draft)
      setTyping({ ...typing, digits })
    } else change(typing && !typedOver(typing.from) ? typing.from : pressBackspace(pad))
  }

  const typed = typing !== null
  const openBracket = () => change(pressOpen(pad, typed))
  const closeBracket = () => change(pressClose(pad))

  function updateDie(entry: DiceEntry) {
    const next = putDie(draft, entry)
    const at = next.findIndex(term => isDie(term) && term.id === entry.id)
    change(picked !== null ? { draft: next, picked: at, caret: at + 1 } : next.length === draft.length ? { ...pad, draft: next } : padFor(next))
  }

  const press = useRef<(event: KeyboardEvent) => void>(() => {})
  press.current = event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const { key } = event
    if (/^\d$/.test(key)) typeDigit(key)
    else if (key in OPERATOR_KEYS) change(pressOperator(pad, OPERATOR_KEYS[key as keyof typeof OPERATOR_KEYS]))
    else if (key === '(') openBracket()
    else if (key === ')') closeBracket()
    else if (key === 'Backspace') backspace()
    else return
    event.preventDefault()
  }
  useEffect(() => {
    if (!calculating) return
    const listen = (event: KeyboardEvent) => press.current(event)
    window.addEventListener('keydown', listen)
    return () => window.removeEventListener('keydown', listen)
  }, [calculating])

  function requestClose(intent: 'close' | 'back') {
    if (discard) { setDiscard(null); return }
    if (step === 'copy') { setStep('name'); return }
    if (step !== 'calculator') { setStep('calculator'); return }
    if (dirty) setDiscard(intent)
    else if (intent === 'back') onCancel()
    else onClose()
  }

  function pickTerm(index: number) {
    setTyping(null)
    setHint('')
    setPad(pick(pad, index))
    if (typeof draft[index] === 'number') setPage('numbers')
  }

  function addTable() {
    change(padFor(draftFor({ ...original, formula: undefined, flatBonus: 0, dice: createEntriesFromTableDice(tableDice).map(entry => ({ ...entry, id: nanoid() })) })))
  }

  function save() {
    if (issue || !name.trim()) return
    const changes: RollChanges = {
      ...fields, name: name.trim(), description: description.trim() || undefined,
      isFavorite: original.isFavorite, tags: original.tags, damageType: original.damageType,
    }
    if (step === 'copy') onSave(changes, true)
    else onSave(changes)
  }

  if (picker) {
    return (
      <RollDicePicker entry={picker} entryLabel={formatDiceEntry(picker, false)} ownedDice={owned}
        pinnedElsewhere={new Set(dice.filter(die => die.id !== picker.id).flatMap(getSpecificDieIds))}
        onChange={setPicker}
        onClose={commit => {
          if (commit && !draft.includes(picker)) updateDie(picker)
          setPicker(null)
        }} />
    )
  }

  const explain = (
    <>
      <span className="sr-only" aria-live="polite">{over ? ROLL_DICE_CAPACITY_MESSAGE : ''}</span>
      {problem && <p id={problemId} role={over ? undefined : 'alert'} data-testid={over ? 'roll-capacity-error' : mixed ? 'roll-success-mode-error' : undefined}
        className="ds-inset p-3 text-sm font-bold">{problem}</p>}
    </>
  )
  const slots = active && getEntrySlotSummary(active)
  const thumbnail = active && diceThumbnail(active, owned)
  const hasBack = step !== 'calculator' || !initialRoll || updating
  const each = slots ? slots.total / copies : 0
  const urgent = error || hint || (mixed && issue)
  const status = (
    <p id={problemId} role={urgent ? 'alert' : undefined} data-testid={over ? 'roll-capacity-error' : mixed ? 'roll-success-mode-error' : undefined}
      data-problem={Boolean(urgent || over) || undefined}>
      {urgent || (draft.length > 0 && issue) || (range && (range.open && preview.formula
        ? 'Exploding dice can extend this range.' : `Range: ${range.min} - ${range.max}${range.open ? '+' : ''}`))}
    </p>
  )
  return (
    <BottomSheet isOpen title={title} height={calculating ? 'min(760px, 95dvh)' : 'auto'} desktopClassName="ds-compact-sheet calculator-sheet" handleOnlyDrag constrainToViewport
      returnFocus={returnFocus}
      onClose={() => requestClose('close')} onBack={!discard && hasBack ? () => requestClose('back') : undefined}>
      <div className={calculating ? 'roll-editor roll-calculator' : 'roll-editor'} ref={view}>
        {discard ? (
          <>
            <button type="button" className="ds-button ds-primary" onClick={() => setDiscard(null)}>Keep editing</button>
            <button type="button" className="ds-button ds-quiet" onClick={discard === 'back' ? onCancel : onClose}>Discard changes</button>
          </>
        ) : step === 'name' || step === 'copy' ? (
          <RollNameForm preview={preview} owned={owned} editing={editing} invalid={!!issue} guest={guest}
            name={name} onName={setName} description={description} onDescription={setDescription}
            onCopy={() => setStep('copy')} onSave={save}>{explain}</RollNameForm>
        ) : (
          <>
            <Expression pad={pad} currentDie={active?.id} status={status} onPick={pickTerm}
              onUndo={undo.length ? () => { setPad(padFor(undo[undo.length - 1])); setUndo(undo.slice(0, -1)); setTyping(null); setHint('') } : undefined}
              onAddTable={tableDice.length && !initialRoll ? addTable : undefined} />
            <span className="sr-only" aria-live="polite">{over ? ROLL_DICE_CAPACITY_MESSAGE : ''}</span>
            <div className="roll-source">
              <button type="button" ref={chooser} className="ds-button ds-light choose-source" data-testid="dice-entry-picker-trigger" disabled={!active}
                aria-haspopup="dialog" aria-describedby={sourceId} aria-label={active ? `Choose dice for ${formatDiceEntry(active, false)}` : 'Choose dice'}
                onClick={() => active && setPicker(active)}>
                {thumbnail ? <img src={thumbnail} alt="" className="size-8 shrink-0 rounded-full object-contain" />
                  : <DiceIcon type={active?.type ?? 'd20'} size={26} tone="currentColor" />}
                <span className="min-w-0 text-left">
                  <span className="block">{slots?.total === 1 ? 'Choose die' : 'Choose dice'}</span>
                  <span id={sourceId} className="block truncate text-xs font-bold">{active ? diceLabel(active, owned) || `Any ${active.percentile ? 'd100' : active.type}` : 'Nothing to roll yet'}</span>
                </span>
                <ChevronRight size={17} />
              </button>
              <button type="button" className="ds-button ds-quiet" disabled={!active || each <= 1 || slots!.auto < copies}
                aria-label="One fewer die" onClick={() => active && updateDie(setCount(active, slots!.total - copies))}><Minus size={18} /></button>
              <span className="font-extrabold">{each}</span>
              <button type="button" className="ds-button ds-quiet" aria-label="One more die" disabled={!active}
                onClick={() => active && updateDie(setCount(active, slots!.total + copies))}><Plus size={18} /></button>
            </div>
            <RollKeys pad={pad} page={page} die={active} onPage={setPage}
              onDie={(shape, percentile) => change(pressDie(pad, newDie(shape, 1, percentile), typed))}
              onDigit={typeDigit} onOperator={op => change(pressOperator(pad, op))} onOpen={openBracket} onClose={closeBracket}
              onRule={(id, value) => active && updateDie(setRule(active, id, value))}
              onBackspace={backspace} onClear={() => change(padFor([]))} />
            <div className="roll-commit">
              <button type="button" className="ds-button ds-outline" onClick={() => setStep('name')} disabled={!!issue} aria-describedby={problem ? problemId : undefined}>
                <Bookmark size={18} />{saveText}
              </button>
              {onRoll && <button type="button" className="ds-button ds-primary" disabled={!!issue || disabled}
                onClick={() => onRoll({ ...preview, name: original.name || '', id: original.id || nanoid() })}>
                <Dices size={21} />Roll now
              </button>}
            </div>
          </>
        )}
      </div>
    </BottomSheet>
  )
}
