// Builds the 5e part of the Monster Manual from one pinned SRD 5.1 file.
// Run: node scripts/monster-manual/import-srd.mjs [path to a downloaded 5e-SRD-Monsters.json]
//
// The stat block text is the authority for dice, because the structured fields leave
// some out. The two are compared, and every disagreement must be listed in
// srd-differences.json, so a changed source or parser cannot slip a wrong roll through.
import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

const REVISION = 'a6212beb4b278917c2cff41c2b04c4ef4f3e0d6f'
const SHA256 = 'cbf1b6d0a94f6e13afd1480d647d288c61ba0ddc3d3a7842d1501852dc954237'
const SOURCE = `https://raw.githubusercontent.com/5e-bits/5e-database/${REVISION}/src/2014/en/5e-SRD-Monsters.json`
// Creatures the publisher keeps out of the SRD.
const RESERVED = /beholder|mind flayer|illithid|githyanki|githzerai|displacer beast|yuan-ti|carrion crawler|umber hulk|slaad|kuo-toa/i
const ABILITIES = { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' }

const DICE = String.raw`\d+d(?:4|6|8|10|12|20)(?:\s*[+-]\s*\d+)?`
const TYPES = 'acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder'
const DAMAGE = String.raw`(?:\d+\s*\((?<dice>${DICE})\)|\b(?<flat>\d+))\s+(?<type>(?:${TYPES})(?: or (?:${TYPES}))?\s+)?damage`
const HEALING = String.raw`regains?[^.]*?\d+\s*\((?<healing>${DICE})\)\s+hit points`
const LOSS = String.raw`loses?\s+\d+\s*\((?<loss>${DICE})\)\s+hit points`
const REDUCTION = String.raw`hit point maximum (?:decreases |is reduced )?by\s+\d+\s*\((?<reduction>${DICE})\)`
const AMOUNT = new RegExp([DAMAGE, HEALING, LOSS, REDUCTION].join('|'), 'gi')
const ABILITY = Object.values(ABILITIES).join('|')
const SAVE = new RegExp(String.raw`DC (?<dc>\d+) (?<ability>(?:${ABILITY})(?: or (?:${ABILITY}))?) saving throw`, 'g')

function recipe(dice) {
  const [, count, sides, sign, bonus] = /^(\d+)d(\d+)(?:([+-])(\d+))?$/.exec(dice.replace(/\s/g, ''))
  const value = { count: Number(count), sides: Number(sides), bonus: Number(bonus ?? 0) * (sign === '-' ? -1 : 1) }
  if (value.count < 1 || value.count > 30 || Math.abs(value.bonus) > 100) throw new Error(`More than the table can hold: ${dice}`)
  return value
}
const show = r => r.count ? `${r.count}d${r.sides}${r.bonus > 0 ? '+' : ''}${r.bonus || ''}` : String(r.bonus)

/** Saves a target makes. Leaves out the monster's own saves, and those of a bystander the target is thrown at. */
function readSaves(text) {
  return [...text.matchAll(SAVE)]
    .filter(m => !/^[^.]*\bor regurgitate\b/.test(text.slice(m.index)))
    .filter(m => !/(?:\bcan, with a successful|thrown at another creature, that creature must succeed on a) $/.test(text.slice(0, m.index)))
    .map(m => ({ index: m.index, dc: m.groups.dc, ability: m.groups.ability }))
}

/** When an amount applies, or undefined for what the action always deals. */
function readTiming(text, start, end, save, first) {
  const opening = Math.max(...[...text.slice(0, start).matchAll(/\.\s+(?=[A-Z])|\n|Hit:/g)].map(m => m.index + m[0].length), 0)
  const lead = text.slice(opening, start)
  const rest = /^.*?(?:;|\.(?=\s+[A-Z]|\s*$)|\n|$)/.exec(text.slice(end))[0]
  if (/at the (?:start|end) of each\b/i.test(rest)) return 'each turn'
  if (/every 24 hours/i.test(lead) && /saving throw/i.test(lead)) return 'failed daily save'
  if (/saving throw|failed save|on a failure/i.test(lead)) return save && !save.ability.includes(' or ') ? `failed ${save.ability.slice(0, 3)} save` : 'failed save'
  if (/at the (?:start|end) of each\b/i.test(lead)) return 'each turn'
  if (/every 24 hours/i.test(rest)) return 'each day'
  if (/for every 10 feet/i.test(rest)) return 'per 10 ft. thrown'
  const hit = text.indexOf('Hit:')
  if (hit < 0) return first ? undefined : 'if it applies'
  const sinceHit = text.slice(hit, start).replace(/if used with two hands[^,.]*/gi, '')
  return hit > start || /\b(?:if|when|whenever|each|until|while)\b/i.test(sinceHit) ? 'if it applies' : undefined
}

function scan(text) {
  const found = []
  const saves = readSaves(text)
  for (const m of text.matchAll(AMOUNT)) {
    const { dice, flat, type, healing, loss, reduction } = m.groups
    const before = text.slice(0, m.index)
    const end = m.index + m[0].length
    const after = text.slice(end)
    // A bare number is an amount only right after "Hit:". Elsewhere it is a threshold.
    if (flat && !/Hit:\s*$/.test(before)) continue
    // Already part of the attacks above it, so a second button would count it twice.
    if (/^[^.]*\(included in the attacks?\)/.test(after)) continue
    const previous = found.at(-1)
    const alternative = (dice || flat) && previous && /(?:\bor|damage[^.]*,)\s+$/.test(before)
    // What this amount is for: "if used with two hands", "in melee", "with shillelagh".
    const clause = /^\s*,?\s*((?:if (?:used|wielded|the swarm)|in|while enlarged|with|at range)\b.*?)(?=,|\.| or \d)/i.exec(after)?.[1]
      .replace(/^if (?:used|wielded) with two hands.*/, 'two hands').replace(/^if the swarm has half of its hit points or fewer/, 'at half its hit points')
    const save = saves.findLast(entry => entry.index < m.index)
    const together = previous && (alternative || /\bplus\s+$/.test(before))
    const when = together ? previous.when : healing ? undefined : readTiming(text, m.index, end, save, !previous)
    found.push({
      type: healing ? 'healing' : loss ? 'hit point loss' : reduction ? 'hit point maximum loss'
        : type?.trim().toLowerCase() ?? (alternative ? previous.type : 'extra'),
      timing: when ? 'conditional' : 'immediate', ...(when ? { when } : {}),
      recipe: flat ? { count: 0, sides: 6, bonus: Number(flat) } : recipe(dice ?? healing ?? loss ?? reduction),
      ...(alternative ? { choice: clause ?? 'otherwise' } : {}), end, save,
    })
    if (alternative) previous.choice ??= /^(.*?)(?= or \d|,|\.)/.exec(text.slice(previous.end))?.[1].trim() || (clause === 'two hands' ? 'one hand' : 'normally')
  }
  return found
}

/** Every amount of damage, healing or lost hit points in one stat block entry, in reading order. */
export function readDamage(text) {
  return scan(text).map(({ end, save, ...amount }) => amount)
}

/** The save or check a target makes against the entry. */
export function readTarget(text) {
  // With several saves, the ones that decide damage matter most.
  const deciding = scan(text).filter(amount => amount.when?.startsWith('failed') && amount.save).map(amount => amount.save)
  const saves = deciding.length ? deciding : readSaves(text).slice(0, 1)
  const save = saves.length > 0
  const check = !save && new RegExp(String.raw`DC (\d+) (${ABILITY})(?: \([^)]*\))? check`).exec(text)
  return [
    ...new Set(saves.map(({ ability, dc }) => `${ability} save DC ${dc}`)), save && /half as much|half the (?:\w+ )?damage/.test(text) && 'half on success',
    check && `${check[2]} check DC ${check[1]}`, /escape DC \d+/.exec(text)?.[0],
  ].filter(Boolean).join(' · ')
}

function readUsage(usage) {
  if (usage.type === 'recharge on roll') return `Recharge ${usage.min_value === 6 ? '6' : `${usage.min_value}–6`}`
  if (usage.type === 'per day') return `${usage.times}/day`
  if (usage.type === 'recharge after rest') return `Recharges after a ${usage.rest_types.join(' or ')} rest`
  throw new Error(`Unknown usage ${JSON.stringify(usage)}`)
}

function readArmor(a) {
  if (a.type === 'natural') return `${a.value} (natural armor)`
  if (a.type === 'armor' && a.armor?.length) return `${a.value} (${a.armor.map(x => x.name.toLowerCase()).join(', ')})`
  if (a.type === 'spell') return `${a.value} with ${a.spell.name.toLowerCase()}`
  if (a.type === 'condition') return `${a.value} while ${a.condition.name.toLowerCase()}`
  return String(a.value)
}

/** Lists the same total once: "17 (natural armor, shield)". */
function readArmors(list) {
  const texts = list.map(readArmor)
  const same = texts.length > 1 && list.every(a => a.value === list[0].value)
  return same ? `${list[0].value} (${texts.map(text => text.replace(/^\d+ \((.*)\)$/, '$1')).join(', ')})` : texts.join(', ')
}

export function convert(raw, differences) {
  if (RESERVED.test(raw.name)) throw new Error(`Not open content: ${raw.name}`)
  const actions = []
  const groups = { action: raw.actions, ability: raw.special_abilities, legendary: raw.legendary_actions, reaction: raw.reactions }
  for (const [group, list] of Object.entries(groups)) for (const [i, a] of (list ?? []).entries()) {
    const text = (a.desc ?? '').replace(/[\u2212\u2013](?=\s*\d)/g, '-').replace(/\r/g, '').trim()
    const damage = readDamage(text)
    const data = (a.damage ?? []).flatMap(d => d.from?.options ?? [d]).map(d => String(d.damage_dice).replace(/\s/g, ''))
    const written = damage.filter(d => d.type !== 'healing' && !d.type.startsWith('hit point')).map(d => show(d.recipe))
    if ([...data].sort().join() !== [...written].sort().join()) differences[`${raw.index}/${a.name}`] = { data: data.join(' '), text: written.join(' ') }
    const attack = /([+-]\d+) to hit/.exec(text)?.[1]
    // The data gives a bonus of 0 to a dozen entries that are not attacks, such as a vampire's Move.
    if (a.attack_bonus && Number(attack) !== a.attack_bonus) throw new Error(`Attack bonus differs: ${raw.name} ${a.name}`)
    const target = readTarget(text)
    const entry = {
      id: `${group}-${i}`, name: a.name, group, text, damage: damage.map((d, n) => ({ id: String(n), ...d })),
      ...(attack ? { attackBonus: Number(attack) } : {}),
      ...(target ? { target } : {}),
      ...(a.usage ? { usage: readUsage(a.usage) } : {}),
    }
    // A shillelagh changes the attack bonus as well as the damage, so it gets its own entry.
    const cast = /\(([+-]\d+) to hit with shillelagh\)/.exec(text)?.[1]
    if (!cast) { actions.push(entry); continue }
    const plain = entry.damage.filter(d => d.choice !== 'with shillelagh')
    actions.push({ ...entry, damage: plain.length > 1 ? plain : plain.map(({ choice, ...d }) => d) }, {
      ...entry, id: `${entry.id}-shillelagh`, name: `${a.name} with shillelagh`, attackBonus: Number(cast),
      damage: entry.damage.filter(d => d.choice === 'with shillelagh').map(({ choice, ...d }) => d),
    })
  }
  const scores = Object.fromEntries(Object.entries(ABILITIES).map(([id, name]) => [id, raw[name.toLowerCase()]]))
  const proficient = prefix => raw.proficiencies.filter(p => p.proficiency.index.startsWith(prefix))
  return {
    index: raw.index, name: raw.name, size: raw.size, type: raw.type.startsWith('swarm') ? 'swarm' : raw.type,
    ...(raw.subtype ? { subtype: raw.subtype } : {}), alignment: raw.alignment, cr: raw.challenge_rating, xp: raw.xp,
    ac: readArmors(raw.armor_class), hp: `${raw.hit_points} (${raw.hit_points_roll})`,
    speed: Object.entries(raw.speed).map(([k, v]) => v === true ? k : k === 'walk' ? v : `${k} ${v}`).join(', '), scores,
    saves: Object.fromEntries(Object.keys(ABILITIES).map(id => [id, proficient(`saving-throw-${id}`)[0]?.value ?? Math.floor((scores[id] - 10) / 2)])),
    skills: proficient('skill-').map(p => `${p.proficiency.name.replace('Skill: ', '')} ${p.value < 0 ? '−' : '+'}${Math.abs(p.value)}`).join(', '),
    vulnerable: raw.damage_vulnerabilities.join(', '), resistant: raw.damage_resistances.join(', '),
    immune: [...raw.damage_immunities, ...raw.condition_immunities.map(c => c.name.toLowerCase())].join(', '),
    senses: Object.entries(raw.senses).map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}`).join(', '), languages: raw.languages, actions,
  }
}

if (process.argv[1]?.endsWith('import-srd.mjs')) {
  const file = process.argv.slice(2).find(arg => !arg.startsWith('--'))
  const bytes = file ? await readFile(file) : Buffer.from(await (await fetch(SOURCE)).arrayBuffer())
  if (createHash('sha256').update(bytes).digest('hex') !== SHA256) throw new Error('The source file is not the reviewed one')
  const differences = {}
  const creatures = JSON.parse(bytes).map(raw => convert(raw, differences)).sort((a, b) => a.name.localeCompare(b.name, 'en'))
  if (creatures.length !== 334 || new Set(creatures.map(c => c.index)).size !== 334) throw new Error('Expected all 334 creatures')
  const reviewed = new URL('./srd-differences.json', import.meta.url)
  const text = `${JSON.stringify(differences, null, 1)}\n`
  if (process.argv.includes('--review')) await writeFile(reviewed, text)
  else if (await readFile(reviewed, 'utf8') !== text) throw new Error('Dice in the text and data disagree in a new place. Check them, then run with --review.')
  const head = `{"url":${JSON.stringify(SOURCE)},"revision":"${REVISION}","sha256":"${SHA256}","creatures":[\n`
  await writeFile(new URL('../../src/generated/monsterManual5e.json', import.meta.url), `${head}${creatures.map(c => JSON.stringify(c)).join(',\n')}\n]}\n`)
  console.log(`${creatures.length} creatures, ${creatures.reduce((n, c) => n + c.actions.length, 0)} entries, ${Object.keys(differences).length} reviewed differences`)
}
