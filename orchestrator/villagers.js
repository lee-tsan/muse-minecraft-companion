// MCA Reborn villagers. Things that change a life (marrying, divorcing, children, killing) need a yes from the player in
// the game. The body refuses them without `confirmed`, a plan cannot contain that word, and only that yes adds it.
const LIFE_GIFT = /(_ring|bouquet|cake)$/
// The question of the open dialogue; its answer "confirm" is the big one
const LIFE_QUESTION = { procreate: '生小孩', divorce: '離婚', adopt: '收養小孩' }
/** Work that a villager gives up within seconds without the right tool */
export const WORK = new Set(['harvesting', 'chopping', 'hunting', 'fishing'])

/** What a step would change for good, in words for the player, or null. */
export function lifeChange({ cmd, args = {} }, { names = new Map(), dialogue = null } = {}) {
  const who = names.get(args.villager) ?? (/^[0-9a-f-]{36}$/i.test(args.villager) ? '一位村民' : args.villager)
  if (cmd === 'villager_gift' && LIFE_GIFT.test(args.item)) return `把 ${args.item.replace(/^\w+:/, '')} 送給 ${who}（可能是求婚、結婚或生小孩）`
  if (cmd === 'attack' && names.has(args.target)) return `打死 ${names.get(args.target)}`
  if (cmd === 'villager_command' && args.command === 'execute') return `處決 ${who}`
  if (cmd === 'villager_answer' && args.answer === 'confirm' && Object.hasOwn(LIFE_QUESTION, dialogue?.question ?? '')) return `跟 ${dialogue.name} ${LIFE_QUESTION[dialogue.question]}`
  return null
}
