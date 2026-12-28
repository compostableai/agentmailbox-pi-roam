/**
 * Characters that don't show: controls, direction marks, joiners, the tags and selectors that can carry a hidden text.
 * Kept are those that change what shows: a line's end, a tab, the inside of an emoji.
 */
const HIDDEN = /(?<kept>[\n\t]|\p{RGI_Emoji})|[\p{C}\p{Default_Ignorable_Code_Point}]/gv;

/** `text` without what a reader can't see: whoever read it has seen all of it. */
export function visible(text: string): string {
	return text.replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(HIDDEN, "$<kept>");
}
