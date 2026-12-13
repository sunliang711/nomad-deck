/** Fill colors of time slots, shared by the timeline and the rule group headers. */
const SLOT_COLORS = [
  'bg-indigo-500 text-white',
  'bg-sky-500 text-white',
  'bg-emerald-500 text-white',
  'bg-violet-500 text-white',
  'bg-teal-500 text-white',
  'bg-blue-500 text-white',
];

/** Background and text classes of the slot at index (in the chain's slot order). */
export function slotColorClass(index: number): string {
  return SLOT_COLORS[((index % SLOT_COLORS.length) + SLOT_COLORS.length) % SLOT_COLORS.length];
}

/** Background class only, for small color dots. */
export function slotDotClass(index: number): string {
  return slotColorClass(index).split(' ')[0];
}
