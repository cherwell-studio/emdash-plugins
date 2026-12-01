import { describe, expect, it } from "vitest";

import { blocks, cursorOf, elements, failure, success, validateBlockResponse, type View } from "../src/blocks";

describe("cursorOf", () => {
	it("reads a table's Load more cursor wherever the host put it", () => {
		expect(cursorOf({ type: "block_action", action_id: "x:page", value: "c1" })).toBe("c1");
		expect(cursorOf({ type: "block_action", action_id: "x:page", value: { cursor: "c2" } })).toBe("c2");
		expect(cursorOf({ type: "block_action", action_id: "x:page" })).toBeUndefined();
		expect(cursorOf({ type: "block_action", action_id: "x:page", value: {} })).toBeUndefined();
		expect(cursorOf({ type: "page_load", page: "/x" })).toBeUndefined();
		expect(cursorOf({ type: "form_submit", action_id: "x", values: { cursor: "c" } })).toBeUndefined();
	});
});

describe("toasts", () => {
	it("add a success or error toast to a view without touching its blocks", () => {
		const view: View = { blocks: [blocks.header("Hi"), blocks.actions([elements.button("a", "A")])] };
		const ok = success(view, "Saved");
		expect(ok).toEqual({ blocks: view.blocks, toast: { type: "success", message: "Saved" } });
		expect(failure(view, "Nope").toast).toEqual({ type: "error", message: "Nope" });
		expect(view).not.toHaveProperty("toast");
		expect(validateBlockResponse(ok, {}).valid).toBe(true);
	});
});
