/**
 * Admin screens use EmDash's own Block Kit builders (`@emdash-cms/blocks`,
 * server entry: no React, safe in a sandbox). This file only re-exports
 * them and adds the two things the package doesn't have: the response shape
 * with a toast, and reading a table's "Load more" cursor.
 */
import type { Block, BlockInteraction, BlockResponse } from "@emdash-cms/blocks/server";

export { blocks, elements, validateBlockResponse } from "@emdash-cms/blocks/server";
export type { Block, BlockInteraction as Interaction } from "@emdash-cms/blocks/server";

export type View = BlockResponse & { blocks: Block[] };

/** The cursor from a table's "Load more", wherever the host put it. */
export function cursorOf(i: BlockInteraction): string | undefined {
	if (i.type !== "block_action") return undefined;
	const v = i.value as { cursor?: string } | string | undefined;
	return typeof v === "string" ? v : v?.cursor;
}

export const success = (view: View, message: string): View => ({ ...view, toast: { type: "success", message } });
export const failure = (view: View, message: string): View => ({ ...view, toast: { type: "error", message } });
